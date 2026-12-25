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
  for (const [start, end] of [['function escapeHtml(', 'function passwordToggleHtml('],
    ['function fmtTime(', 'function fmtDate('], ['function trainingLibraryHtml(', 'function validPairedReport('],
    ['async function loadTrainingLibrary(', 'async function refresh(']]) {
    vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), context);
  }
  return context;
}

test('training panel separates archive totals, new advice, repeated work, queue and rejection reasons', () => {
  const c = dashboard();
  const text = () => c.trainingLibraryHtml().replace(/<[^>]*>/g, '');
  for (const label of ['11500/38000', 'Уникальных советов за всё время · 24', 'Новых советов модели · 2',
    'Разобрано впервые · 31', 'Повторно · 99', 'Возобновлено разборов · 12', 'Позиций проверено без полной истории за всё время · 13',
    'Отложено разборов · 18', 'Незавершённых доигрываний · 23', 'Один вариант хода · 11',
    'Недостаточный выигрыш в оценке · 15', 'Равный результат доигрывания · 3', 'Риск для позиции · 5',
    'Совет уже учтён · 1', 'Совет не изменил ход · 4']) assert.ok(text().includes(label), label);
  assert.ok(text().indexOf('Позиций проверено без полной истории') < text().indexOf('С момента обновления'));
  c.state.lang = 'en';
  for (const label of ['Unique advice to date · 24', 'Positions checked without complete history to date · 13', 'New model advice · 2', 'Repeat reviews · 99',
    'Unfinished paired games · 23', 'Equal result in paired play · 3']) assert.ok(text().includes(label), label);
  assert.doesNotMatch(text(), /Worse result|[а-яА-Я]/);
  c.state.adminTab = 'players';
  assert.equal(c.trainingLibraryHtml(), '');
});

test('new API separates actor counts and remaining work from completed reviews in both languages', () => {
  const c = dashboard(), p = c.state.trainingLibrary.progress;
  p.actors = {
    bot: { first_reviews: 10, repeat_reviews: 20, resumed_reviews: 2, new_lessons: 1 },
    opponent: { first_reviews: 21, repeat_reviews: 79, resumed_reviews: 10, new_lessons: 1 },
    unknown: { first_reviews: 0, repeat_reviews: 0, resumed_reviews: 0, new_lessons: 0 },
  };
  Object.assign(p, { fresh_remaining: 19021, repeat_remaining: 110, limited_reviews: 7 });
  const text = () => c.trainingLibraryHtml().replace(/<[^>]*>/g, ' ').replace(/\s+/g,' ');
  assert.match(text(), /Бот 10 20 2 1 Соперник 21 79 10 1/);
  assert.doesNotMatch(text(), /Сторона неизвестна/);
  assert.match(text(), /Ещё не изучены · 19021/);
  assert.match(text(), /На повторный разбор · 110/);
  assert.match(text(), /Достигнут лимит в 6 вариантов · 7/);
  c.state.lang = 'en';
  assert.match(text(), /Bot 10 20 2 1 Opponent 21 79 10 1/);
  assert.doesNotMatch(text(), /[а-яА-Я]/);
});

test('recent archive entries show ordered comparison outcomes and delay rendering large move lists', () => {
  const c = dashboard();
  const entry = { room_code: 'TEST-1234', created_at: '2026-12-25T05:23:00Z', source_turn: '16',
    actor: 'bot', total: 4, promising: 3, eligible: 2, screened: 1, reason: 'panel-rejected',
    candidates: [
      { move: '16>13@3,18>12@6', reason: 'panel-rejected', comparisons: [1,0,-1] },
      { move: '1>0@2', reason: 'head-escape' },
      { move: '13>7@6', reason: 'tail-risk' },
    ] };
  c.state.trainingLibrary.recentReviews = [entry, { ...entry, source_turn: '20', actor: 'opponent', reason: 'terminal-budget' }];
  const initial = c.trainingLibraryHtml();
  assert.match(initial, /Ход 17 · Бот/);
  assert.match(initial, /Ход 21 · Соперник/);
  assert.doesNotMatch(initial, /16→13/);
  const holder = {};
  c.populateTrainingReview({ dataset: { reviewIndex: '0' }, querySelector: () => holder });
  assert.match(holder.innerHTML, /16→13 \(3\), 18→12 \(6\)/);
  assert.match(holder.innerHTML, /1→снятие \(2\)/);
  assert.match(holder.innerHTML, /1\. Лучше · 2\. Равно · 3\. Хуже/);
  assert.match(holder.innerHTML, /Затрудняет выход с головы/);
  assert.match(holder.innerHTML, /Риск при худших ответах/);
  c.state.lang = 'en';
  const details = c.trainingReviewDetailsHtml(entry);
  assert.match(details, /1\. Better · 2\. Equal · 3\. Worse/);
  assert.doesNotMatch(details+c.trainingLibraryHtml(), /[а-яА-Я]/);
  assert.match(c.trainingReviewDetailsHtml({ reason:'duplicate', candidates:[{ reason:'accepted' }] }), /Advice already counted/);
});

test('review log bounds rows and candidates, escapes labels and never renders arbitrary HTML from an RPC', () => {
  const c = dashboard();
  const bad = '"><img src=x onerror=alert(1)>';
  const entry = { room_code: bad, created_at: bad, source_turn: bad, actor: bad,
    reason: bad, total: bad, candidates: Array(500).fill({move:bad, reason:bad, comparisons:[bad, 0, 1, -1]}) };
  const html = c.trainingLogHtml(Array(30).fill(entry));
  assert.equal((html.match(/data-training-review=/g) || []).length, 20);
  const details = c.trainingReviewDetailsHtml(entry);
  assert.equal((details.match(/<tr>/g) || []).length, 257);
  assert.doesNotMatch(html+details, /<img|4\. Хуже/);
  assert.match(html, /&lt;img/);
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
