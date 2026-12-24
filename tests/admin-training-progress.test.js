'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../homegate.js'), 'utf8');

function dashboard() {
  const state = { admin: {}, adminTab: 'rooms', lang: 'ru', trainingLibrary: {
    summary: { reviewed_positions: 11500, positions: 38000, current_reviewed_positions: 2350 },
    modelAdvice: { lessons: 24, sources: 16, current_lessons: 7 },
    progress: { first_reviews: 31, repeat_reviews: 99, resumed_reviews: 12, history_only: 13,
      deferred_analysis: 18, unfinished_screens: 23, new_lessons: 2,
      rejections: { 'forced-board': 11, 'score-threshold': 15, 'screen-tie': 3,
        'not-applied': 4, 'safety': 5, duplicate: 1, 'screen-loss': 0 } },
  } };
  const context = vm.createContext({ state, setTimeout, clearTimeout });
  for (const [start, end] of [['function trainingLibraryHtml(', 'function validPairedReport('],
    ['async function loadTrainingLibrary(', 'async function refresh(']]) {
    vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), context);
  }
  return context;
}

test('training panel separates archive totals, new advice, repeated work, queue and rejection reasons', () => {
  const c = dashboard();
  const text = () => c.trainingLibraryHtml().replace(/<[^>]*>/g, '');
  for (const label of ['11500/38000', 'Уникальных советов за всё время · 24', 'Новых советов модели · 2',
    'Разобрано впервые · 31', 'Повторно · 99', 'Возобновлено разборов · 12', 'Проверено без полной истории · 13',
    'Отложено разборов · 18', 'Незавершённых доигрываний · 23', 'Один вариант хода · 11',
    'Недостаточный выигрыш в оценке · 15', 'Равный результат доигрывания · 3', 'Риск для позиции · 5',
    'Совет уже учтён · 1', 'Совет не изменил ход · 4']) assert.ok(text().includes(label), label);
  c.state.lang = 'en';
  for (const label of ['Unique advice to date · 24', 'New model advice · 2', 'Repeat reviews · 99',
    'Unfinished paired games · 23', 'Equal result in paired play · 3']) assert.ok(text().includes(label), label);
  assert.doesNotMatch(text(), /Worse result|[а-яА-Я]/);
  c.state.adminTab = 'players';
  assert.equal(c.trainingLibraryHtml(), '');
});

test('legacy totals stay visible without invented zeroes, and all metric values are strictly numeric', () => {
  const c = dashboard();
  const data = c.state.trainingLibrary;
  data.progress = { new_lessons: 0, first_reviews: '<img>', rejections: { safety: '<script>' } };
  assert.doesNotMatch(c.trainingLibraryHtml(), /<img>|<script>/);
  assert.match(c.trainingLibraryHtml(), /Новых советов модели · <strong>0/);
  delete data.progress;
  assert.match(c.trainingLibraryHtml(), /11500\/38000/);
  assert.doesNotMatch(c.trainingLibraryHtml(), /Новых советов модели|data-training-progress|undefined/);
});

test('archive refresh reuses one result for one minute and keeps good data through errors', async () => {
  const c = dashboard();
  const data = c.state.trainingLibrary;
  let calls = 0;
  const client = { rpc: async () => ++calls === 1 ? { data } : { error: true } };
  await c.loadTrainingLibrary(client);
  await c.loadTrainingLibrary(client);
  assert.equal(calls, 1);
  c.state.trainingLibraryRequest.at -= 60001;
  await c.loadTrainingLibrary(client);
  assert.equal(calls, 2);
  assert.equal(c.state.trainingLibrary, data);
});

test('a late response from a previous login cannot overwrite a new archive', async () => {
  const c = dashboard();
  let resolve;
  const pending = c.loadTrainingLibrary({ rpc: () => new Promise(done => { resolve = done; }) });
  c.state.admin = {};
  const data = { summary: { total: 32 } };
  await c.loadTrainingLibrary({ rpc: async () => ({ data }) });
  resolve({ data: { summary: { total: 5 } } });
  await pending;
  assert.equal(c.state.trainingLibrary, data);
});
