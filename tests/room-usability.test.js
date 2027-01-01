const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const room = fs.readFileSync(path.join(ROOT, 'room.html'), 'utf8');
const controller = fs.readFileSync(path.join(ROOT, 'game-controller.js'), 'utf8');
const styles = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

function extractFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `${signature} should exist`);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`Could not extract ${signature}`);
}

test('confirmation belongs to the board, with undo highlighted in the tray only during review', () => {
  const board = room.slice(room.indexOf('id="board"'), room.indexOf('id="board-dice-layer"'));
  const roomStyles = fs.readFileSync(path.join(ROOT, 'room.css'), 'utf8');
  for (const id of ['confirm-turn-btn', 'practice-confirm']) {
    assert.equal(room.split('id="' + id + '"').length, 2);
    assert.match(board, new RegExp('<button[^>]+id="' + id + '"[^>]+hidden disabled'));
  }
  assert.ok(room.indexOf('id="undo-btn"') > room.indexOf('id="board-dice-layer"'));
  assert.ok(roomStyles.includes('.board > .action-confirm[data-side="left"]'));
  assert.ok(roomStyles.includes(':has(.action-confirm:not([hidden])) .action-undo:enabled'));
});

test('the game screen exposes an assertive visual status backed by engine state', () => {
  assert.match(room, /class="game-turn-status"[^>]*data-turn-status[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(controller, /function currentTurnStatus\(\)/);
  assert.match(controller, /state\.phase === 'waiting'/);
  assert.match(controller, /state\.phase === 'opening'/);
  assert.match(controller, /state\.phase === 'opening-result'/);
  assert.match(controller, /state\.phase === 'roll' \|\| isRolling/);
  assert.match(controller, /state\.phase === 'move' && !hasCurrentMoves\(\)/);
  assert.match(controller, /state\.phase === 'over' \|\| state\.winner/);
  assert.match(controller, /paintTurnStatus\(status\.text, status\.tone\)/);
});

test('full-screen entry stays in the room header and exit stays by the game controls', () => {
  const statusIndex = room.indexOf('class="game-turn-status"');
  const entryIndex = room.indexOf('class="ghostbtn mobile-board-toggle"');
  const boardIndex = room.indexOf('class="board-wrap"');

  assert.ok(entryIndex > room.indexOf('<header') && entryIndex < room.indexOf('</header>'));
  assert.ok(statusIndex > entryIndex && statusIndex < boardIndex);
  assert.match(room, /class="action-controls">[\s\S]*?class="action-exit-focus"/);
  assert.equal((room.match(/class="ghostbtn mobile-board-toggle"/g) || []).length, 1);
  assert.equal((room.match(/class="action-exit-focus"/g) || []).length, 1);
  assert.match(styles, /body\.board-focus \.mobile-board-toggle \{\s*display: none;/);
  assert.match(styles, /\.game-turn-row \.mobile-board-toggle \{\s*flex:[^}]*min-width: 44px;\s*min-height: 44px;/);
  assert.match(styles, /body\.board-focus \.action-exit-focus \{\s*order: 1;\s*width: 44px;\s*height: 44px;/);
  assert.match(room, /enterBoardFocus\(\)[\s\S]*?\.action-exit-focus[^\n]*focus/);
  assert.match(room, /exitBoardFocus\(\)[\s\S]*?\.mobile-board-toggle[^\n]*focus/);
});

test('a spectator sees the actual winner instead of the spectator identity', () => {
  const sources = [
    extractFunction(controller, 'function turnName'),
    extractFunction(controller, 'function cubeRollChoiceRequired'),
    extractFunction(controller, 'function currentTurnStatus'),
  ].join('\n');
  const evaluate = new Function(
    'state', 'spectatorMode', 'mode', 'playerColor', 'window', 'localizedName',
    'opponentName', 'tr', 'sideName', 'NarduGame', 'isRolling',
    'botAnalysisRestorePending', 'fairDiceError', 'fairDiceInFlight', 'remoteResignation', 'remoteResignationFailed',
    `${sources}\nreturn currentTurnStatus();`,
  );
  const status = evaluate(
    {
      phase: 'over',
      winner: 'white',
      turn: 'white',
      openingRoll: {
        host: { color: 'white', name: 'tester1' },
        guest: { color: 'dark', name: 'warlord' },
      },
    },
    true,
    'remote',
    'white',
    { NarduApp: { getUser: () => ({ name: 'Наблюдатель' }) } },
    value => value,
    'tester1 против warlord',
    (key, values = {}) => key === 'turn_finished' ? `Победитель: ${values.winner}` : key,
    color => color === 'white' ? 'Белые' : 'Тёмные',
    { hasAnyMoves: () => true },
    false,
    false,
    '',
    false,
  );

  assert.equal(status.text, 'Победитель: tester1');
  assert.doesNotMatch(status.text, /Наблюдатель/);
});

function evaluateTurnStatus(state, flags = {}, language = 'ru') {
  const sources = [
    extractFunction(controller, 'function turnName'),
    extractFunction(controller, 'function isMyTurn'),
    extractFunction(controller, 'function turnCompletion'),
    extractFunction(controller, 'function canConfirmTurn'),
    extractFunction(controller, 'function manualRollMode'),
    extractFunction(controller, 'function cubeRollChoiceRequired'),
    extractFunction(controller, 'function currentTurnStatus'),
  ].join('\n');
  const evaluate = new Function('state', 'flags', 'lang', 'window', 'tr', 'sideName', 'localizedName', 'opponentName', 'NarduGame', `
    const {
      spectatorMode = false, mode = 'remote', playerColor = 'white',
      isRolling = false, isAnimating = false, isChainingMove = false, turnConfirmation = false,
      botAnalysisRestorePending = false, botAnalysisRestoreError = '',
      fairDiceError = '', fairDiceInFlight = false, remoteResignation = null, remoteResignationFailed = false,
      cubeBusy = false, botPlannerError = '', practiceMode = false, roomSettingsPending = false, roomDiceRollMode = 'auto',
    } = flags;
    const hasCurrentMoves = () => NarduGame.hasAnyMoves(state);
    ${sources}
    return { status: currentTurnStatus(), isMyTurn: isMyTurn() };
  `);
  return evaluate(state, flags, () => language,
    { NarduApp: { getUser: () => ({ name: 'Игрок' }) } },
    key => key, color => color, value => value, 'Соперник',
    { hasAnyMoves: () => true });
}

test('waiting for an independent beacon has an explicit waiting status in both languages', () => {
  const state = { phase: 'roll', turn: 'white', winner: null };
  const ru = evaluateTurnStatus(state, { fairDiceInFlight: true, isRolling: true });
  assert.equal(ru.status.tone, 'waiting');
  assert.equal(ru.status.text, 'Подготавливаем и проверяем бросок…');
  const en = evaluateTurnStatus(state, { fairDiceInFlight: true, isRolling: true }, 'en');
  assert.equal(en.status.tone, 'waiting');
  assert.equal(en.status.text, 'Preparing and verifying the dice roll…');
  const ordinary = evaluateTurnStatus(state);
  assert.equal(ordinary.status.text, 'turn_your_roll');
  assert.equal(ordinary.status.tone, 'active');
});

test('failed protected dice pause the real turn guard and take precedence over an outstanding beacon', () => {
  const state = { phase: 'move', turn: 'white', winner: null };
  const message = 'Подтверждённый бросок временно недоступен. Этот же бросок сохранён.';
  const paused = evaluateTurnStatus(state, { fairDiceError: message, fairDiceInFlight: true });
  assert.deepEqual(paused.status, { text: message, tone: 'waiting' });
  assert.equal(paused.isMyTurn, false);
  assert.equal(evaluateTurnStatus(state).isMyTurn, true);
  assert.equal(evaluateTurnStatus(state, { spectatorMode: true }).isMyTurn, false);
  assert.equal(evaluateTurnStatus(state, { botAnalysisRestorePending: true }).isMyTurn, false);
  assert.equal(evaluateTurnStatus(state, { playerColor: 'dark' }).isMyTurn, false);
  assert.equal(evaluateTurnStatus(state, { mode: 'hotseat', fairDiceError: message }).isMyTurn, false);
});

test('unavailable neural model displays its pause reason and disables live player moves', () => {
  const state = { phase: 'move', turn: 'white', winner: null };
  const reason = 'Нейробот недоступен. Игра приостановлена без замены бота.';
  const result = evaluateTurnStatus(state, { mode: 'bot', botPlannerError: reason });
  assert.deepEqual(result.status, { text: reason, tone: 'waiting' });
  assert.equal(result.isMyTurn, false);
  assert.equal(evaluateTurnStatus(state, { mode: 'bot' }).isMyTurn, true);
});

test('waiting-room invitation contains a join deep link and never puts its password in the URL', () => {
  assert.match(room, /data-copy-invite[^>]*data-i18n="copy_invite"/);
  assert.match(room, /type="url" readonly data-invite-url/);
  assert.match(room, /inviteUrl\.searchParams\.set\('join', code\)/);
  assert.doesNotMatch(room, /inviteUrl\.searchParams\.set\(['"]password['"]/);
  assert.match(room, /button\.dataset\.inviteAccess === 'closed' && password/);
  assert.match(room, /lines\.push\(`\$\{t\('password'\)\}: \$\{password\}`\)/);
  assert.match(room, /navigator\.clipboard\?\.writeText/);
  assert.match(room, /document\.execCommand\('copy'\)/);
  assert.match(room, /inviteField\?\.focus\(\)/);
  assert.match(room, /inviteField\?\.select\(\)/);
  assert.match(room, /t\('invite_copy_manual'\)/);
});

test('limited match scoring records the full mars once, including cube points above the target', () => {
  assert.match(room, /data-stat="match"/);
  assert.match(controller, /function formatMatchScore\(color\)/);
  assert.match(controller, /return score.target < 0 \? '' : `\$\{score\[color\] \|\| 0\}\/\$\{score\.target\}`/);
  const Cube = require('../doubling-cube');
  const run = new Function('state', 'window', `
    const mode = 'bot'; function syncTurnClock() {}
    ${controller.slice(controller.indexOf('function normalizedMatchScore('), controller.indexOf('function formatMatchScore('))}
    ${extractFunction(controller, 'function recordMatchGame')}
    recordMatchGame(); recordMatchGame(); return state.matchScore;
  `);
  for (const enabled of [false, true]) {
    const state = { winner:'white', resultType:'mars', history:[], matchScore:{white:0,dark:0,target:5,recordedWinner:null} };
    if (enabled) { Cube.initialize(state); state.cube.value=4; state.cube.owner='dark'; }
    assert.deepEqual(run(state,{NarduCube:Cube}),{white:enabled?8:2,dark:0,target:5,recordedWinner:'white'});
    assert.equal(Cube.matchFinished(state), enabled);
  }
});
