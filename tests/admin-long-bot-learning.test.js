'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const src = read('homegate.js');

function runtime() {
  const panel = {};
  const state = { lang: 'ru', admin: {}, backend: 'supabase' };
  const ctx = { state, app: { querySelector: () => panel } };
  vm.createContext(ctx);
  for (const [start, end] of [['escapeHtml', 'passwordToggleHtml'], ['fmtDate', 'roomKey'],
    ['validPairedReport', 'render']]) {
    vm.runInContext(src.slice(src.indexOf('function ' + start + '('), src.indexOf('function ' + end + '(')), ctx);
  }
  return ctx;
}

const summary = { games: 3, decisions: 118, available: 107, applied: 9, compared: 100, changed: 5, withoutExperience: 3 };
const report = { version: 1, engineVersion: 'long-analytic-v35', policyId: '4'.repeat(64), experienceSize: 23,
  fingerprint: 'lbe8-4bedc624', opponent: 'hard-cold', budget: 'reduced', seed: 1, pairs: 8,
  withExperience: { wins: 3, points: 6 }, withoutExperience: { wins: 2, points: 4 },
  decisions: 240, changedDecisions: 6, winsOnlyWith: 2, winsOnlyWithout: 1,
  changedPairs: 4, generatedAt: '2026-12-22T13:00:00Z' };

test('paired score includes opponent points and validates both margins', () => {
  const c = runtime();
  const data = { ...report, withExperience:{...report.withExperience, opponentPoints:7},
    withoutExperience:{...report.withoutExperience, opponentPoints:8} };
  c.state.pairedReport = data;
  assert.match(c.learningHtml(), /очки 6:7 · разница -1/);
  c.state.lang = 'en';
  assert.match(c.learningHtml(), /points 4:8 · margin -4/);
  assert.equal(c.validPairedReport({...data, withoutExperience:report.withoutExperience}), false);
  assert.equal(c.validPairedReport({...data, withExperience:{...data.withExperience, opponentPoints:4}}), false);
});

test('live counts distinguish exposure, lessons, executed changes and missing comparisons', () => {
  const c = runtime();
  c.state.learningEffects = summary;
  const html = c.learningHtml();
  for (const piece of ['5 из 100', 'Применено советов модели · 9', 'Опыт доступен · 107',
    'Без опыта · 3', 'Без достоверного сравнения · 15']) assert.ok(html.includes(piece), piece);
  c.state.learningEffects = { ...summary, compared: 0, changed: 0 };
  assert.match(c.learningHtml(), /Пока нет подтверждённых сравнений/);
  c.state.learningEffects = { ...summary, changed: 101 };
  assert.match(c.learningHtml(), /Данные журнала недоступны/);
});

test('paired games report labels reduced search, displays exact policy and rejects inconsistent outcomes', () => {
  const c = runtime();
  c.state.pairedReport = report;
  const html = c.learningHtml();
  for (const piece of ['побед 3 из 8', 'побед 2 из 8', '4/8', '6/240', 'Сокращённая глубина поиска', report.policyId]) {
    assert.ok(html.includes(piece), piece);
  }
  c.state.lang = 'en';
  c.state.pairedReport = { ...report, budget: 'production', fingerprint: '<img>' };
  assert.match(c.learningHtml(), /Production search depth/);
  assert.doesNotMatch(c.learningHtml(), /<img>/);
  for (const patch of [{ pairs: 0 }, { winsOnlyWith: 1 }, { changedPairs: 2 },
    { policyId: 'bad' }, { changedDecisions: 300 }, { withoutExperience: { wins: 2, points: 7 } }]) {
    c.state.pairedReport = { ...report, ...patch };
    assert.match(c.learningHtml(), /No validated report available/);
  }
});

test('monitoring timer reuses the result and a new archive invalidates the live counts', async () => {
  const c = runtime();
  let requests = 0, files = 0;
  c.supabaseClient = async () => ({ rpc: name => {
    assert.equal(name, 'admin_long_bot_learning_effects');
    requests++;
    return { data: summary };
  } });
  c.fetch = async url => {
    assert.equal(url, 'long-bot-paired-results.json');
    files++;
    return { ok: true, json: () => report };
  };
  c.loadLearningEffects();
  await new Promise(setImmediate);
  c.loadLearningEffects();
  assert.equal(requests, 1);
  assert.equal(c.state.pairedReport, report);
  assert.equal(c.state.learningEffects, summary);
  c.state.trainingLibrary = { games: [{ completed_at: 'new' }] };
  c.loadLearningEffects();
  await new Promise(setImmediate);
  assert.equal(requests, 2);
  assert.equal(files, 1);
});

test('older servers and missing local results do not turn missing data into zero wins', async () => {
  const c = runtime();
  c.supabaseClient = async () => ({ rpc: () => Promise.reject(new Error('missing RPC')) });
  c.fetch = async () => ({ ok: false });
  c.loadLearningEffects();
  await new Promise(setImmediate);
  assert.match(c.learningHtml(), /Нет проверенного отчёта/);
  assert.match(c.learningHtml(), /Данные журнала недоступны/);
});

test('admin counters have a deployable migration and the paired report is bundled by Pages', () => {
  assert.ok(read('supabase/schema.sql').includes(read('supabase/admin-long-bot-learning-effects-v1.sql').trim()));
  assert.match(read('scripts/build-github-pages.js'), /"long-bot-paired-results\.json"/);
});

test('Pages excludes raw input and does not publish an experiment for another policy', () => {
  const build = read('scripts/build-github-pages.js');
  const code = build.slice(build.indexOf('function copyFile('), build.indexOf('function versionStaticAssets('));
  const r = { ...report, patterns: [{ secret: 1 }], games: [{ room: 'private' }] };
  const ctx = { path, ROOT: '.', DIST: './dist', verifiedPolicy: { policyImplementationId: r.policyId },
    fs: { existsSync: () => true, mkdirSync() {}, readFileSync: () => JSON.stringify(r),
      writeFileSync: (_, value) => { ctx.output = JSON.parse(value); } } };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  ctx.copyFile('long-bot-paired-results.json');
  assert.deepEqual(ctx.output, report);
  ctx.output = null;
  r.policyId = 'a'.repeat(64);
  ctx.copyFile('long-bot-paired-results.json');
  assert.equal(ctx.output, null);
});
