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
    + section('app.js', '  function t(key,', '  function translateServerMessage(')
    + section('app.js', '  function compactStoredScore(', '  function compactStoredUser('), shared);
  const NarduApp = window.NarduApp = { t: shared.t, botDisplayName: shared.botDisplayName, gameResultSummary: shared.gameResultSummary };

  const table = {};
  const account = vm.createContext({ window, NarduApp, accountState: {}, formatDate: String, document: { getElementById: () => table } });
  vm.runInContext(section('settings.html', 'function escapeHtml(', 'function formatDate(')
    + section('settings.html', 'function resultText(', 'async function loadSupabaseGames(')
    + section('settings.html', 'function localGames(', 'let invalidLocalRemoteResults')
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
    compact: shared.compactStoredHistoryEntry,
    cached(entry) {
      account.currentUser = () => ({ history: [entry] });
      return account.localGames()[0];
    },
    exportText: account.gameExportText,
    render(game) { account.renderGames([game]); return table.innerHTML; },
    finish(state, options = {}) {
      Object.assign(controller, options, { state });
      controller.renderGameOverModal();
      return modal.innerHTML;
    },
  };
}

test('KKJ8-Z87G shows the full 4–1 match and the two points for the last game separately', () => {
  const ui = fixture();
  const state = { phase: 'over', variant: 'short', mode: 'bot', matchScore: { white: 0, dark: 0, target: 3 } };
  for (const [winner, resultType] of [['dark', null], ['dark', null], ['white', null], ['dark', 'mars']]) {
    state.matchScore.recordedWinner = null;
    Object.assign(state, { winner, resultType, history: [{ color: winner, to: 'снято' }] });
    cube.initialize(state, state);
    cube.recordScore(state);
    cube.recordScore(state);
  }
  assert.deepEqual(state.matchScore, { white: 1, dark: 4, target: 3, recordedWinner: 'dark' });
  assert.equal(cube.betweenGames(state), false);
  const html = ui.finish(state, { mode: 'bot', opponentName: 'Бот' });
  assert.match(html, /Итог матча[\s\S]*Бот<\/span>\s*<strong>4–1<\/strong>\s*<span>Вы/);
  assert.match(html, /Марс/);
  assert.match(html, /За последнюю партию — 2 очка/);
  assert.equal(ui.finish(state), html);
  const win = fixture('en').finish(state, { playerColor: 'dark' });
  assert.match(win, /You<\/span>\s*<strong>4–1<\/strong>\s*<span>Opponent/);
  assert.match(win, /Last game — 2 points/);
});

test('the final score distinguishes game stakes from forfeiting the whole match', () => {
  const ui = fixture();
  const state = { phase: 'over', variant: 'long', winner: 'white', resultType: 'mars',
    history: [{ color: 'white', to: 'снято' }], matchScore: { white: 3, dark: 2, target: 5 } };
  cube.initialize(state);
  state.cube.value = 2;
  cube.recordScore(state);
  const twice = ui.finish(state);
  assert.match(twice, /7–2/);
  assert.match(twice, /Ставка ×2/);
  assert.match(twice, /За последнюю партию — 4 очка/);
  for (const event of ['matchTimeout', 'matchResign', 'matchForfeit']) {
    state.matchScore = { white: 3, dark: 2, target: 5 };
    state.history = [{ color: 'dark', [event]: true }];
    cube.recordScore(state);
    const html = ui.finish(state);
    assert.match(html, /5–2/);
    assert.doesNotMatch(html, /За последнюю партию|Ставка/);
  }
});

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

test('compact history before the first profile response never labels a resignation as a normal game', () => {
  const ui = fixture();
  const game = { ...loss, resultKey: '123:dark:normal', resultType: '', score: { white: 0, dark: 9 } };
  const entry = ui.compact(game);
  assert.equal(entry.history, undefined);
  assert.equal(entry.historyCount, 2);
  assert.equal(entry.endReason, 'resign');
  const legacy = ui.cached({ ...entry, endReason: undefined });
  assert.match(ui.render(legacy), /class="game-type">—</);
  assert.doesNotMatch(ui.exportText(legacy), /Обычная/);
  assert.match(ui.render(game), /class="game-type">Сдача</);
  // A second cache write or an offline fallback retains the terminal fact in either language.
  const cached = ui.cached(ui.compact(entry));
  assert.match(ui.render(cached), /class="game-type">Сдача</);
  assert.match(ui.exportText(cached), /Тип: Сдача/);
  const en = fixture('en');
  assert.match(en.render(cached), /class="game-type">Resignation</);
  assert.match(en.exportText(cached), /Type: Resignation/);
});

test('fresh journals take precedence over a cached reason and unverified labels stay out of HTML', () => {
  const ui = fixture();
  const cached = ui.cached(ui.compact(loss));
  const finished = { ...cached, history: [{ color: 'dark', to: 'снято' }] };
  assert.match(ui.render(finished), /class="game-type">Обычная</);
  assert.match(ui.exportText(finished), /Тип: Обычная/);
  assert.equal(ui.compact(finished).endReason, undefined);
  const regular = { history: [], score: { off: { white: 15, dark: 4 } } };
  assert.match(ui.render(regular), /class="game-type">Обычная</);
  for (const endReason of ['<script>', 'constructor', 'normal_result']) {
    const partial = { ...cached, resultType: 'normal', endReason };
    assert.match(ui.render(partial), /class="game-type">—</);
    assert.doesNotMatch(ui.exportText(partial), /Обычная|<script>/);
  }
  assert.match(ui.render({ resultType: 'mars' }), /class="game-type">Марс</);
  assert.match(ui.render({ resultType: 'koks' }), /class="game-type">Кокс</);
});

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

test('legacy bot names are localized in history and copy without rewriting the same player nicknames', () => {
  for (const [lang, label, neural] of [['ru', 'Бот', 'Бот-нейро'], ['en', 'Bot', 'Neural bot']]) {
    const ui = fixture(lang);
    for (const opponent of ['Бот сложный', 'Сложный бот', 'Hard bot', 'Bot hard', 'Bot', 'Бот', 'Сложный бот-нейро', 'Hard neural bot']) {
      const expected = /нейро|neural/i.test(opponent) ? neural : label;
      const game = Object.freeze({ ...loss, mode: 'bot', opponent });
      const online = { ...game, mode: 'remote' };
      assert.ok(ui.render(game).includes('class="game-opponent">' + expected + '\n'));
      assert.ok(ui.exportText(game).includes(': ' + expected + '\n'));
      assert.ok(ui.render(online).includes('class="game-opponent">' + opponent + '\n'));
      assert.ok(ui.exportText(online).includes(': ' + opponent + '\n'));
    }
  }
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
  assert.match(ui.render({ ...game, mode: 'bot', opponent: 'Бот сложный' }), /class="game-opponent">Bot/);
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
