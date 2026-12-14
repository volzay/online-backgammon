const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const cube = require('../doubling-cube');

function section(file, start, end) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, file + ' ' + start);
  return source.slice(a, b);
}

function fixture(language = 'ru') {
  const window = { NarduCube: cube };
  const shared = vm.createContext({ window, currentLang: () => language });
  vm.runInContext(section('app.js', '  const dicts =', '  const serverMessageTranslations =')
    + section('app.js', '  function t(key,', '  function translateServerMessage('), shared);
  const NarduApp = window.NarduApp = { t: shared.t, gameResultSummary: shared.gameResultSummary };

  const table = {};
  const account = vm.createContext({ window, NarduApp, accountState: {}, formatDate: String, document: { getElementById: () => table } });
  vm.runInContext(section('settings.html', 'function escapeHtml(', 'function formatDate(')
    + section('settings.html', 'function resultText(', 'async function loadSupabaseGames(')
    + section('settings.html', 'function accountGameContext(', 'async function copyTextToClipboard('), account);

  const modal = {};
  const controller = vm.createContext({
    window, playerColor: 'white', opponentName: 'Player <test>', mode: 'remote',
    practiceMode: false, spectatorMode: false, lastRatingResult: null, rematchActionFailed: false,
    normalizedMatchScore: x => x || { target: -1 }, rematchMarkup: () => '',
    requestAnimationFrame: () => {}, localStorage: { getItem: () => language },
    document: { getElementById: id => id === 'game-over' ? modal : null },
  });
  const control = (start, end) => section('game-controller.js', start, end);
  vm.runInContext(control('  const UI_TEXT =', '  function setRenderer(')
    + control('  function escapeHtml(', '  async function copyHashToClipboard(')
    + control('  function gameResultKey()', '  function receiveRemoteRematch(')
    + control('  function renderGameOverModal()', '  function claimGameOverAction('), controller);
  return {
    matchLabel: shared.formatMatchTarget,
    summary: NarduApp.gameResultSummary,
    exportText: account.gameExportText,
    render(game) { account.renderGames([game]); return table.innerHTML; },
    finish(state) { controller.state = state; controller.renderGameOverModal(); return modal.innerHTML; },
  };
}

test('the points target uses the genitive after до and matches the selected language', () => {
  const ru = fixture('ru').matchLabel, en = fixture('en').matchLabel;
  for (const n of [1, '21', 51, 91]) assert.equal(ru(n), 'До ' + n + ' очка');
  for (const n of [2, 5, 11, '12', 100]) assert.equal(ru(n), 'До ' + n + ' очков');
  assert.equal(en('1'), 'To 1 point');
  assert.equal(en(21), 'To 21 points');
  for (const empty of [null, '', -1]) assert.equal(ru(empty), 'Без лимита');
});

const resignation = { resign: true, color: 'white', winnerColor: 'dark' };
const loss = { score: { white: 0, dark: 0 }, winner: 'dark', didWin: false, history: [resignation, { opening: true }] };

test('first-turn resignation displays the actual recipient and owner-relative game points', () => {
  const ui = fixture();
  const state = { ...loss, phase: 'over', cubeMode: cube.MODE, cube: { value: 1 } };
  const result = ui.finish(state);
  assert.match(result, /Соперник — 1 очко/);
  assert.match(result, /Сдача/);
  assert.match(result, /Player &lt;test&gt;/);
  assert.doesNotMatch(result, /0[-–]0|\+1 очки|<test>/);
  const row = ui.render({ ...loss, winner: undefined });
  assert.match(row, /Поражение/);
  assert.match(row, /0–1/);
  assert.match(row, /Сдача/);
  assert.doesNotMatch(row, /0[-–]0/);
  assert.match(ui.render({ ...loss, didWin: true }), /1–0/);
  const copy = ui.exportText(loss);
  assert.match(copy, /Очки за партию \(вы \/ соперник\): 0–1/);
  assert.match(copy, /Победитель: Тёмные/);
  assert.doesNotMatch(copy, /0[-–]0/);
});

test('saved bot resignation before either die is rolled has the same award as the live game', () => {
  const ui = fixture();
  const game = { ...loss, mode: 'bot', score: { white: 0, dark: 0, finalState: { finishedAt: 123 } },
    history: [resignation] };
  assert.match(ui.render(game), /0–1/);
  assert.match(ui.exportText(game), /Очки за партию .*0–1/);
  // The standalone server retains the key and distances, without a finalState.
  const standalone = { ...game, winner: undefined, score: { white: 0, dark: 0 }, resultKey: '123:dark:normal' };
  assert.match(ui.render(standalone), /0–1/);
  assert.match(ui.exportText(standalone), /Очки за партию .*0–1/);
  assert.equal(ui.summary({ ...standalone, score: null }).points, null);
  assert.equal(ui.summary({ ...standalone, resultKey: '123:white:normal' }).points, null);
  assert.equal(ui.summary({ ...game, score: { ...game.score, dark: 9 } }).points, null);
  assert.equal(ui.summary({ ...game, history: [] }).points, null);
  assert.equal(ui.summary({ ...game, history: [{ ...resignation, color: 'dark' }] }).points, null);
});

test('nine pips on the opening roll are not nine game points on resignation', () => {
  const ui = fixture();
  const game = { ...loss, score: { white: 0, dark: 9 }, history: [resignation,
    { from: 1, to: 7 }, { from: 12, to: 15 }, { opening: true, dice: [3, 6] }] };
  const modal = ui.finish({ ...game, phase: 'over', cubeMode: cube.MODE, cube: { value: 1 } });
  assert.match(modal, /Соперник — 1 очко/);
  assert.doesNotMatch(modal, /0[-–]9/);
  assert.match(ui.render(game), /0–1/);
  assert.doesNotMatch(ui.render(game), /0[-–]9/);
  const copy = ui.exportText(game);
  assert.match(copy, /Очки за партию .*0–1/);
  assert.match(copy, /Пройдено пунктов .*0–9/);
});

test('the accepted cube, not the rejected offer or moved pips, determines a drop', () => {
  const ui = fixture('en');
  const game = {
    ...loss, score: { white: 18, dark: 22 },
    history: [{ cubeAction: 'drop', value: 2, color: 'white', winnerColor: 'dark' },
      { cubeAction: 'offer', value: 4, color: 'dark' }, { cubeAction: 'take', value: 2, color: 'dark' }],
  };
  assert.match(ui.render({ ...game, opponent: 'Бот сложный' }), /Hard bot/);
  assert.match(ui.render(game), /Double declined/);
  assert.match(ui.exportText(game), /Game points \(you \/ opponent\): 0–2/);
  assert.match(ui.exportText(game), /Pips moved \(White \/ Dark\): 18–22/);
  assert.match(ui.exportText(game), /White declined the cube · ×2/);
  assert.match(ui.finish({ ...game, phase: 'over', cubeMode: cube.MODE, cube: { value: 2 } }), /Opponent — 2 points/);
});

test('mars and koks only use a confirmed multiplier, never infer cube mode from missing fields', () => {
  const ui = fixture();
  const game = { score: { white: 360, dark: 201 }, resultType: 'mars', winner: 'white', didWin: true, history: [{ opening: true }] };
  assert.equal(ui.summary(game).points, null);
  assert.doesNotMatch(ui.render(game), /360|201/);
  assert.equal(ui.summary({ ...game, score: { finalState: { phase: 'over', winner: 'white' } } }).points, 1);
  assert.equal(ui.summary({ ...game, history: [{ cubeAction: 'take', value: 4 }] }).points, 8);
  assert.equal(ui.summary({ ...game, history: [{ cubeAction: 'take', value: 7 }] }).points, null);
  assert.equal(ui.summary({ score: { white: 0, dark: 0 }, history: [] }).points, null);
  const state = { ...game, phase: 'over', cubeMode: cube.MODE, cube: { value: 1 } };
  assert.match(ui.finish(state), /Вы — 2 очка/);
  assert.match(ui.finish({ ...state, resultType: 'koks', cube: { value: 4 } }), /Вы — 12 очков/);
  assert.deepEqual(game.score, { white: 360, dark: 201 });
});
