'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const NOW = 1789732800000;
const clone = value => JSON.parse(JSON.stringify(value));
function storage() {
  const values = new Map();
  return { get length() { return values.size; }, key: index => [...values.keys()][index] || null,
    getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key) };
}

function harness({ confirmTurn = false } = {}) {
  const pending = new Map();
  let timerId = 0;
  const setTimer = (callback, ms) => { const id = ++timerId; pending.set(id, { callback, ms }); return id; };
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [NOW])); }
    static now() { return NOW; }
  }
  const math = Object.create(Math);
  math.random = () => { throw new Error('Undo must not generate any dice or random value'); };
  const undoButton = Object.assign(new EventTarget(), { disabled: true });
  const confirmButton = Object.assign(new EventTarget(), { hidden: true, dataset: {} });
  const preference = Object.assign(new EventTarget(), { checked: false });
  const notice = { hidden: true, textContent: '' };
  const controls = { 'undo-btn': undoButton, 'confirm-turn-btn': confirmButton, 'turn-confirmation': preference,
    'no-moves-notice': notice };
  const calls = { published: [], animated: [] };
  const turnLabel = { textContent: '' };
  const turnStatus = { dataset: {}, querySelector: () => turnLabel };
  const window = { addEventListener() {}, setTimeout: setTimer,
    NarduApp: { getUser: () => ({ id: 'undo-user', name: 'Tester' }), paintUser() {}, formatRating: () => '1500',
      getTurnConfirmation: () => confirmTurn, setTurnConfirmation(enabled) { confirmTurn = enabled; return true; } },
    NarduSound: { click() {}, prime() {}, move() {}, bearOff() {}, win() {} } };
  const context = { window, Date: FixedDate, Math: math, JSON, URL, Uint8Array, TextEncoder,
    console: { warn() {}, log() {} }, localStorage: storage(), sessionStorage: storage(),
    setTimeout: setTimer, clearTimeout: id => pending.delete(id), setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: callback => callback(),
    document: { hidden: false, visibilityState: 'visible', addEventListener() {},
      getElementById: id => controls[id] || null,
      querySelector: selector => selector === '[data-turn-status]' ? turnStatus : null,
      querySelectorAll: () => [], body: { classList: { remove() {}, add() {} } } },
    location: { href: 'https://example.test/room.html?mode=bot&game=QM5N-CCQG&variant=long&difficulty=easy',
      pathname: '/room.html', search: '?mode=bot&game=QM5N-CCQG&variant=long&difficulty=easy', hostname: 'example.test' },
    history: { replaceState() {} } };
  window.window = window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'opening-turn.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8'), context);
  context.NarduGame = window.NarduGame;
  context.NarduSound = window.NarduSound;
  context.NarduApp = window.NarduApp;
  context.NarduBoardEngine = { animateCheckerMove: async ({ from, to }) => { calls.animated.push([from, to]); } };
  const marker = '    preferredMoveAction,\n  };';
  const source = fs.readFileSync(path.join(ROOT, 'game-controller.js'), 'utf8');
  assert.ok(source.includes(marker));
  vm.runInContext(source.replace(marker, `    preferredMoveAction,
    __undoTest: { ensureAutoProgress, finishTurnRollAnimation, restoreCurrentTurnUndo, cloneStateForUndo, undoLastMove, applyRemoteState,
      getUndo: () => undoStack, startup: () => botAnalysisStartupPromise,
      setState(next, ownColor = next.turn, playMode = 'hotseat') { state = next; variant = next.variant; mode = playMode;
        botDifficulty = next.botDifficulty;
        playerColor = ownColor; remoteCode = ''; botAnalysisRestorePending = false; },
      setUndo(next) { undoStack = next; },
      setDrag(from) { setSelection(from); dragState = { active: true, from, pointerId: 1 }; },
      onPointerUp, diceUsageAlternative },
  };`), context);
  return { context, window, game: window.NarduGame, controller: window.NarduController,
    api: window.NarduController.__undoTest, pending, undoButton, confirmButton, preference, calls, turnLabel, notice };
}

function position(h, { variant = 'long', color = 'white', points, bar = { white: 0, dark: 0 },
  rolled = [1, 5], firstMoveDone = { white: true, dark: true }, historyLength = 1 } = {}) {
  const state = h.game.initialState(variant);
  Object.assign(state, { turn: color, phase: 'roll', points: points || state.points, bar,
    score: { white: 1000, dark: 1000 }, firstMoveDone,
    mode: 'bot', botDifficulty: 'easy', roomCode: 'QM5N-CCQG',
    startedAt: NOW - 60000, gameId: 'accepted-game-epoch', fairDiceGameId: 'accepted-game-epoch',
    fairDice: { protocol: 'system-csprng-v1', required: true, gameId: 'accepted-game-epoch', policyVersion: 1 },
    rollToken: 'roll:accepted-fixed-roll', openingRoll: { winnerColor: color, immutableMarker: 'opening-proof' },
    turnClock: { white: 1200, dark: 2300, active: color, startedAt: NOW },
    analysis: { retainedPrivateDecisions: [{ id: 'existing-analysis' }] } });
  h.game.applyRoll(state, rolled);
  const proof = { protocol: 'system-csprng-v1', request: { id: 'issued-roll', gameId: state.gameId,
    nonce: 73, roomCode: state.roomCode, color }, dice: rolled.slice(0, 2), sha256: 'a'.repeat(64),
    sha256Input: 'immutable-accepted-source' };
  state.history = [{ color, roll: rolled.slice(0, 2).join(':'), sha256: proof.sha256,
    sha256Input: proof.sha256Input, fairDiceProof: proof, at: '2026-09-18T10:00:00.000Z' },
  ...Array.from({ length: historyLength - 1 }, (_, index) => ({ previousTurn: index,
    ...(index === 0 ? { fairDiceProof: { request: { id: 'older-issued-roll', nonce: 72 } } } : {}) }))];
  return state;
}

function acceptedMoves(h, state, moves) {
  const snapshots = [];
  for (const move of moves) {
    snapshots.push(clone(h.api.cloneStateForUndo(state)));
    assert.equal(h.game.applyMove(state, move.from, move.die, { autoEnd: false }), true);
  }
  assert.equal(state.phase, 'move');
  assert.equal(state.winner, null);
  return snapshots;
}

test('QM5N-CCQG: authoritative 10→9 with 1:5 restores the first accepted checker undo, not a new roll', () => {
  const h = harness();
  const state = position(h, { points: { 24: { color: 'white', count: 14 }, 10: { color: 'white', count: 1 },
    12: { color: 'dark', count: 15 } }, historyLength: 216 });
  const expected = acceptedMoves(h, state, [{ from: 10, die: 1 }]);
  const before = clone(state);
  assert.equal(state.history.length, 217);
  assert.deepEqual(clone(state.dice), [5]);
  const actual = clone(h.api.restoreCurrentTurnUndo(state));
  assert.deepEqual(actual, expected);
  assert.deepEqual(clone(state), before, 'restoration is read-only even for proofs/private analysis');
  assert.equal(actual[0].history[0].fairDiceProof.request.nonce, 73);
  assert.equal(actual[0].fairDiceGameId, before.fairDiceGameId);
  assert.deepEqual(actual[0].firstMoveDone, { white: true, dark: true });
  assert.deepEqual(actual[0].headPlayedThisTurn, { white: false, dark: false });
});

test('JSONB-like reordering of nested counters, points, move fields and flags cannot discard valid undo', () => {
  const h = harness();
  const state = position(h, { rolled: [3, 3, 3, 3], firstMoveDone: { white: false, dark: true } });
  const expected = acceptedMoves(h, state, clone(h.game.bestMoveSequences(state)[0]));
  const reorder = value => Array.isArray(value) ? value.map(reorder)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().reverse().map(key => [key, reorder(value[key])])) : value;
  const fromJsonb = reorder(clone(state));
  for (const field of ['bar', 'off', 'score', 'firstMoveDone', 'headPlayedThisTurn']) {
    fromJsonb[field] = { dark: fromJsonb[field].dark, white: fromJsonb[field].white };
    assert.deepEqual(Object.keys(fromJsonb[field]), ['dark', 'white']);
  }
  const before = clone(fromJsonb);
  assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(fromJsonb)), expected);
  assert.deepEqual(fromJsonb, before);
});

for (const color of ['white', 'dark']) {
  test(`long ${color}: restoring an initial head move keeps the exact first-move/head allowance`, () => {
    const h = harness();
    const state = position(h, { color, rolled: [2, 4], firstMoveDone: { white: false, dark: false } });
    const head = h.game.headPoint(color, state);
    const expected = acceptedMoves(h, state, [{ from: head, die: 2 }]);
    assert.equal(state.headPlayedThisTurn[color], true);
    assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(state)), expected);
  });

  test(`long ${color}: doubles restore all four accepted snapshots and exact remaining dice`, () => {
    const h = harness();
    const state = position(h, { color, rolled: [3, 3, 3, 3], firstMoveDone: { white: false, dark: false } });
    const moves = clone(h.game.bestMoveSequences(state, color)[0]);
    assert.equal(moves.length, 4);
    const expected = acceptedMoves(h, state, moves);
    assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(state)), expected);
  });

  for (const variant of ['long', 'short']) {
    test(`${variant} ${color}: bearing off restores exact points/off/score and original issued roll`, () => {
      const h = harness();
      const near = color === 'white' ? 2 : variant === 'long' ? 14 : 23;
      const home = color === 'white' ? 1 : variant === 'long' ? 13 : 24;
      const opponent = color === 'white' ? 'dark' : 'white';
      const otherPoint = color === 'white' ? 19 : 6;
      const state = position(h, { variant, color, rolled: [2, 5], points: {
        [near]: { color, count: 2 }, [home]: { color, count: 13 }, [otherPoint]: { color: opponent, count: 15 } } });
      const expected = acceptedMoves(h, state, [{ from: near, die: 2 }]);
      assert.equal(state.off[color], 1);
      assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(state)), expected);
    });
  }

  test(`short ${color}: bar entry plus a hit restores both bars and the captured blot`, () => {
    const h = harness();
    const opponent = color === 'white' ? 'dark' : 'white';
    const hitPoint = color === 'white' ? 23 : 2;
    const ownPoint = color === 'white' ? 1 : 24;
    const otherPoint = color === 'white' ? 18 : 7;
    const state = position(h, { variant: 'short', color, rolled: [2, 4],
      bar: { white: color === 'white' ? 1 : 0, dark: color === 'dark' ? 1 : 0 }, points: {
        [ownPoint]: { color, count: 14 }, [hitPoint]: { color: opponent, count: 1 },
        [otherPoint]: { color: opponent, count: 14 } } });
    const expected = acceptedMoves(h, state, [{ from: h.game.barPoint(color), die: 2 }]);
    assert.equal(state.bar[color], 0);
    assert.equal(state.bar[opponent], 1);
    assert.equal(state.history[0].hit, true);
    assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(state)), expected);
  });

  test(`short ${color}: two normal moves after a hit recover the matching intermediate position`, () => {
    const h = harness();
    const opponent = color === 'white' ? 'dark' : 'white';
    const from = color === 'white' ? 8 : 17;
    const hitPoint = color === 'white' ? 5 : 20;
    const ownPoint = color === 'white' ? 6 : 19;
    const otherPoint = color === 'white' ? 19 : 6;
    const state = position(h, { variant: 'short', color, rolled: [3, 1], points: {
      [from]: { color, count: 1 }, [ownPoint]: { color, count: 14 },
      [hitPoint]: { color: opponent, count: 1 }, [otherPoint]: { color: opponent, count: 14 } } });
    const expected = acceptedMoves(h, state, [{ from, die: 3 }, { from: hitPoint, die: 1 }]);
    assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(state)), expected);
  });
}

test('restored undo never rolls back elapsed clocks or unrelated analysis/evidence metadata', () => {
  const h = harness();
  const state = position(h, { rolled: [2, 4] });
  const expected = acceptedMoves(h, state, [{ from: 24, die: 2 }]);
  h.api.setState(state);
  h.api.setUndo(h.api.restoreCurrentTurnUndo(state));
  state.turnClock = { white: 45678, dark: 34567, active: 'white', startedAt: NOW - 1000 };
  h.api.undoLastMove();
  const actual = clone(h.controller.getState());
  assert.deepEqual(actual, { ...expected[0], turnClock: { white: 46678, dark: 34567, active: 'white', startedAt: NOW } });
  assert.equal(h.api.getUndo().length, 0);
  assert.equal(h.undoButton.disabled, true);
});

test('long Hard undo preserves live analysis and the signed roll without cloning the decision archive', () => {
  const h = harness();
  const state = position(h, { rolled: [2, 4], historyLength: 216 });
  state.botDifficulty = 'hard';
  state.analysis = { botMemory: { decisions: [{ alternatives: { toJSON() {
    throw new Error('Undo must never serialize the decision archive');
  } } }] } };
  h.api.setState(state, 'white', 'bot');
  const [snapshot] = acceptedMoves(h, state, [{ from: 24, die: 2 }]);
  assert.equal(Object.hasOwn(snapshot, 'analysis'), false);
  const restoredSnapshots = h.api.restoreCurrentTurnUndo(state);
  assert.deepEqual(clone(restoredSnapshots), [snapshot]);

  const updatedAnalysis = { ...state.analysis, experienceLoad: 'finished' };
  state.analysis = updatedAnalysis;
  h.api.setUndo(restoredSnapshots);
  h.api.undoLastMove();
  const actual = h.controller.getState();
  assert.equal(actual.analysis, updatedAnalysis);
  assert.deepEqual(clone(actual.points), snapshot.points);
  assert.deepEqual(clone(actual.history), snapshot.history);
  assert.equal(actual.rollToken, snapshot.rollToken);
  assert.equal(actual.fairDice.gameId, snapshot.fairDice.gameId);
});

test('incomplete, illegal, mismatched or ended-turn states fail closed without partial undo snapshots', () => {
  const h = harness();
  const state = position(h, { rolled: [2, 4] });
  acceptedMoves(h, state, [{ from: 24, die: 2 }]);
  const cases = {
    'ended turn': value => { h.game.endTurn(value); },
    winner: value => { value.winner = 'white'; },
    'over phase': value => { value.phase = 'over'; },
    'too many moves': value => { value.turnMoves = Array(5).fill(value.turnMoves[0]); },
    'empty moves': value => { value.turnMoves = []; },
    'missing matching roll': value => { value.history = value.history.slice(0, 1); },
    'wrong roll': value => { value.history[1].roll = '2:5'; },
    'opponent roll': value => { value.history[1].color = 'dark'; },
    'proof dice mismatch': value => { value.history[1].fairDiceProof.dice = [3, 4]; },
    'wrong newest history move': value => { value.history[0].from = 23; },
    'wrong newest history color': value => { value.history[0].color = 'dark'; },
    'missing hit evidence': value => { delete value.history[0].hit; },
    'forged hit': value => { value.history[0].hit = true; value.history[0].hitColor = 'dark'; },
    'move bearing an issued proof': value => { value.history[0].fairDiceProof = value.history[1].fairDiceProof; },
    'remaining dice mismatch': value => { value.dice = [2]; },
    'invalid expanded doubles': value => { value.rolled = [2, 2]; },
    'missing first-move flag': value => { delete value.firstMoveDone.dark; },
    'wrong head allowance': value => { value.headPlayedThisTurn.white = false; },
    'wrong opponent head allowance': value => { value.headPlayedThisTurn.dark = true; },
    'impossible reverse score': value => { value.score.white = 1; },
    'invalid checker total': value => { value.points[12].count = 14; },
    'mismatching move destination': value => { value.turnMoves[0].to = 21; value.history[0].to = 21; },
  };
  for (const [name, corrupt] of Object.entries(cases)) {
    const invalid = clone(state); corrupt(invalid); const before = clone(invalid);
    assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(invalid)), [], name);
    assert.deepEqual(clone(invalid), before, `${name}: input must stay unchanged`);
  }
});

test('a local reload snapshot cannot enable undo until the authoritative bot-room restore confirms it', async () => {
  const h = harness();
  const state = position(h, { rolled: [2, 4] });
  acceptedMoves(h, state, [{ from: 24, die: 2 }]);
  let release;
  const confirmed = new Promise(resolve => { release = resolve; });
  h.window.NarduRooms = { getGameState: () => confirmed, ensureBotAnalysisRoom: async () => ({ ok: true }),
    putGameState: async (code, payload) => { h.calls.published.push(clone(payload)); return { version: 13 }; } };
  const signature = `${h.context.location.pathname}${h.context.location.search}`;
  h.context.localStorage.setItem(`narduh-room-state:${signature}`, JSON.stringify({
    v: 1, at: NOW, signature, mode: 'bot', playerColor: 'white', roomCode: state.roomCode, state }));
  h.controller.init({ mode: 'bot', roomCode: state.roomCode, variant: 'long', difficulty: 'easy', skipAutoStart: true });
  assert.equal(h.api.getUndo().length, 0);
  assert.equal(h.undoButton.disabled, true);
  h.api.undoLastMove();
  assert.equal(h.controller.getState().turnMoves.length, 1);
  release({ state: clone(state), version: 12 });
  await h.api.startup();
  assert.equal(h.api.getUndo().length, 1);
  assert.equal(h.undoButton.disabled, false);
  h.api.undoLastMove();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(h.controller.getState().turnMoves.length, 0);
  assert.deepEqual(clone(h.controller.getState().dice), [2, 4]);
  assert.equal(h.controller.getState().history[0].fairDiceProof.request.id, 'issued-roll');
});

test('authoritative remote state replaces stale undo; an ended turn and spectator remain non-undoable', () => {
  const h = harness();
  const state = position(h, { color: 'dark', rolled: [2, 4] });
  const expected = acceptedMoves(h, state, [{ from: 12, die: 2 }]);
  h.controller.init({ mode: 'remote', roomCode: state.roomCode, playerColor: 'dark',
    variant: 'long', skipAutoStart: true, skipRemoteSync: true });
  h.api.setUndo([{ stale: true }]);
  h.api.applyRemoteState(state, 12);
  assert.equal(h.api.getUndo().length, 1);
  assert.equal(h.undoButton.disabled, false);
  const restored = clone(h.api.getUndo()[0]);
  for (const key of ['points', 'bar', 'off', 'score', 'dice', 'turnMoves', 'firstMoveDone', 'headPlayedThisTurn', 'history', 'fairDice']) {
    assert.deepEqual(restored[key], expected[0][key], key);
  }
  const ended = clone(state); h.game.endTurn(ended);
  h.api.applyRemoteState(ended, 13);
  assert.equal(h.api.getUndo().length, 0);
  assert.equal(h.undoButton.disabled, true);
  h.controller.init({ mode: 'remote', roomCode: state.roomCode, playerColor: 'dark', spectator: true,
    variant: 'long', skipAutoStart: true, skipRemoteSync: true });
  h.api.applyRemoteState(state, 14);
  assert.equal(h.undoButton.disabled, true);
  h.api.undoLastMove();
  assert.equal(h.controller.getState().turnMoves.length, 1);
});

function maxDiceHintPosition(h) {
  const points = {};
  for (const [point, count] of [[24, 10], [22, 1], [11, 3], [8, 1]]) points[point] = { color: 'white', count };
  for (const point of [23, 20, 19, 12, 10, 9, 7, 6, 5]) points[point] = { color: 'dark', count: point === 12 ? 7 : 1 };
  return position(h, { points, rolled: [2, 3] });
}

test('attempting a move that strands a playable die shows a legal example and preserves the selected checker', () => {
  const h = harness();
  const state = maxDiceHintPosition(h);
  h.api.setState(state);
  const points = clone(state.points);
  h.controller.onPointClick(24);
  h.controller.onPointClick(21);
  assert.match(h.turnLabel.textContent, /нужно сделать 2 хода.*24→22 \(2\), 11→8 \(3\)/);
  assert.equal(state.selected, 24);
  assert.deepEqual(clone(state.hints), [22]);
  assert.deepEqual(clone(state.dice), [2, 3]);
  assert.deepEqual(clone(state.points), points);
  h.controller.onPointClick(11);
  assert.doesNotMatch(h.turnLabel.textContent, /нужно сделать/);
  assert.equal(state.selected, 11);
});

test('dropping a checker on a nonmaximal move shows the same example in the selected language', () => {
  const h = harness();
  const state = maxDiceHintPosition(h);
  h.context.localStorage.setItem('narduh-lang', 'en');
  h.api.setState(state);
  h.api.setDrag(24);
  const point = { dataset: { point: '21' }, closest(selector) { return selector === '.board' ? {} : null; } };
  h.context.document.elementFromPoint = () => ({ closest: selector => selector === '[data-point]' ? point : null });
  h.api.onPointerUp({ pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 20, preventDefault() {} });
  assert.match(h.turnLabel.textContent, /must play 2 moves.*24→22 \(2\), 11→8 \(3\)/);
  assert.deepEqual(clone(state.dice), [2, 3]);
  assert.equal(state.turnMoves.length, 0);
});

test('the maximum-dice hint excludes occupied destinations, the higher-die rule and short backgammon', () => {
  const h = harness();
  h.api.setState(maxDiceHintPosition(h));
  assert.equal(h.api.diceUsageAlternative(22, 20), null, 'a dark checker occupies 20');
  const higherDie = position(h, { points: { 24: { color: 'white', count: 15 },
    12: { color: 'dark', count: 14 }, 19: { color: 'dark', count: 1 } }, rolled: [2, 3] });
  h.api.setState(higherDie);
  assert.equal(h.game.bestMoveSequences(higherDie)[0].length, 1);
  assert.equal(h.game.bestMoveSequences(higherDie)[0][0].die, 3);
  assert.equal(h.api.diceUsageAlternative(24, 22), null);
  const short = maxDiceHintPosition(h);
  short.variant = 'short';
  h.api.setState(short);
  assert.equal(h.api.diceUsageAlternative(24, 21), null);
});

for (const variant of ['long', 'short']) for (const color of ['white', 'dark']) {
  test(`${variant} ${color} reload restores first-checker undo from the opening proof`, () => {
    const h = harness(), Opening = h.window.NarduOpeningTurn;
    const state = Opening.initialize(h.game.initialState(variant));
    const pair = color === 'white' ? [6, 1] : [2, 5];
    h.game.decideOpeningRoll(state, { color:'white', die:pair[0] }, { color:'dark', die:pair[1] });
    state.history[0].openingMove = true;
    state.history[0].fairDiceProof = { dice:pair, request:{ id:'opening-only', nonce:1 } };
    Opening.start(state, h.game);
    const sequence = h.game.bestMoveSequences(state, color)[0];
    const expected = acceptedMoves(h, state, [sequence[0]]);
    assert.deepEqual(clone(h.api.restoreCurrentTurnUndo(state)), expected);
    assert.equal(state.history.filter(e => e.fairDiceProof).length, 1);
  });
}

for (const variant of ['long', 'short']) {
  test(`${variant} delayed remote first move transfers the opening pair before checker animation`, async () => {
    const h = harness(), Opening = h.window.NarduOpeningTurn;
    const state = Opening.initialize(h.game.initialState(variant));
    h.game.decideOpeningRoll(state, { color:'white', die:2 }, { color:'dark', die:5 });
    state.history[0].openingMove = true; state.rollToken = 'opening:fixed';
    h.api.setState(state, 'white', 'remote');
    h.api.applyRemoteState(clone(state), 1);
    const moved = clone(state); Opening.start(moved, h.game); moved.rollToken = 'opening-turn:fixed';
    const move = h.game.bestMoveSequences(moved, 'dark')[0][0];
    assert(h.game.applyMove(moved, move.from, move.die, { autoEnd:false }));
    const observed = [];
    h.context.NarduBoardEngine = { animateCheckerMove:async () => {
      observed.push({ phase:h.controller.getState().phase, dice:Array.from(h.controller.getState().dice) });
    } };
    h.api.applyRemoteState(moved, 2);
    for (let i=0;i<16;i++) await Promise.resolve();
    assert.deepEqual(observed, [{ phase:'move', dice:[2,5] }]);
    assert.deepEqual(clone(h.controller.getState().points), clone(moved.points));
  });
}

function changeConfirmation(h, enabled) {
  h.preference.checked = enabled;
  h.preference.dispatchEvent(new Event('change'));
  assert.equal(h.window.NarduApp.getTurnConfirmation(), enabled);
}

function runPendingTimers(h) {
  for (const [id, timer] of [...h.pending]) {
    if (h.pending.delete(id)) timer.callback();
  }
}

function enterTurn(h, roll, mode, playerColor = roll.turn) {
  h.controller.init({ mode, variant: roll.variant, playerColor, roomCode: roll.roomCode,
    skipAutoStart: true, skipRemoteSync: true });
  if (mode === 'remote') {
    h.window.NarduRooms = { configured: () => true,
      putGameState: async (code, payload, version) => {
        h.calls.published.push(payload);
        return { version: version + 1 };
      } };
    h.controller.getState().rollToken = roll.rollToken; // already saw the roll
    h.controller.receiveRemoteState(roll, 1);
  } else {
    h.api.setState(roll, playerColor, mode);
    h.controller.render();
  }
  return h.controller.getState();
}

async function playChecker(h, move) {
  h.controller.onPointClick(move.from);
  h.controller.onPointClick(move.to);
  await new Promise(setImmediate); // let the checker animation and publication settle
}

// Advance one timer generation at a time, letting animated moves commit before
// the next step. Never execute the next player's roll or generate new dice.
async function settlePlayerTurn(h) {
  const color = h.controller.getState().turn;
  for (let i = 0; i < 10; i++) {
    await new Promise(setImmediate);
    if (!h.pending.size || h.controller.getState().turn !== color) break;
    runPendingTimers(h);
  }
}

test('long: a forced sequence animates once, waits for confirmation and stays undone', async () => {
  const h = harness({ confirmTurn: true });
  const points = { 24: { color: 'white', count: 15 }, 12: { color: 'dark', count: 14 },
    22: { color: 'dark', count: 1 } };
  const state = enterTurn(h, position(h, { points, rolled: [2, 3] }), 'bot');
  const receipt = clone(state.history[0]);
  h.api.ensureAutoProgress();
  h.api.ensureAutoProgress();
  await settlePlayerTurn(h);
  assert.deepEqual(h.calls.animated, [[24, 21], [21, 19]]);
  assert.deepEqual(clone(state.history.at(-1)), receipt);
  assert.deepEqual(clone(state.dice), []);
  assert.equal(h.confirmButton.hidden, false);
  assert.equal(h.undoButton.disabled, false);
  h.undoButton.dispatchEvent(new Event('click'));
  h.api.ensureAutoProgress();
  await settlePlayerTurn(h);
  const restored = h.controller.getState();
  assert.deepEqual(clone(restored.dice), [2]);
  assert.equal(restored.points[21].count, 1);
  assert.equal(h.confirmButton.hidden, true);
  assert.equal(h.calls.animated.length, 2);
  await playChecker(h, { from: 21, to: 19 });
  h.confirmButton.dispatchEvent(new Event('click'));
  assert.equal(restored.turn, 'dark');
});

test('long: alternative die orders reaching the same position are forced once the roll animation ends', async () => {
  const h = harness({ confirmTurn: true });
  const state = enterTurn(h, position(h, { rolled: [2, 3] }), 'bot');
  assert.equal(h.game.bestMoveSequences(state).length, 2);
  h.api.finishTurnRollAnimation('white');
  await settlePlayerTurn(h);
  assert.equal(state.points[19].count, 1);
  assert.equal(state.points[24].count, 14);
  assert.equal(h.calls.animated.length, 2);
  assert.equal(h.confirmButton.hidden, false);
});

test('selecting a checker pauses automatic play until the player clears the selection', async () => {
  const h = harness({ confirmTurn: true });
  const state = enterTurn(h, position(h, { rolled: [2, 3] }), 'bot');
  h.api.ensureAutoProgress();
  assert.equal(h.turnLabel.textContent, 'Автоход');
  h.controller.onPointClick(24);
  await settlePlayerTurn(h);
  assert.deepEqual(h.calls.animated, []);
  h.controller.onPointClick(24);
  await settlePlayerTurn(h);
  assert.equal(state.points[19].count, 1);
  assert.equal(h.confirmButton.hidden, false);
});

test('short: alternate routes to the same point remain a choice when only one hits a blot', async () => {
  const h = harness({ confirmTurn: true });
  const points = { 24: { color: 'white', count: 1 }, 22: { color: 'dark', count: 1 },
    12: { color: 'dark', count: 14 } };
  const roll = position(h, { variant: 'short', points, rolled: [2, 3] });
  roll.off.white = 14;
  const state = enterTurn(h, roll, 'bot');
  assert.equal(h.game.bestMoveSequences(state).length, 2);
  h.api.finishTurnRollAnimation('white');
  await settlePlayerTurn(h);
  assert.deepEqual(h.calls.animated, []);
  assert.deepEqual(clone(state.dice), [2, 3]);
  assert.equal(state.bar.dark, 0);
});

test('short: only the remote owner can automatically enter from the bar and hit a blot', async () => {
  for (const own of [false, true]) {
    const h = harness({ confirmTurn: true });
    const roll = position(h, { variant: 'short', color: 'dark', rolled: [2, 3], bar: { white: 0, dark: 1 },
      points: { 24: { color: 'dark', count: 14 }, 2: { color: 'white', count: 2 },
        3: { color: 'white', count: 1 }, 5: { color: 'white', count: 12 } } });
    const state = enterTurn(h, roll, 'remote', own ? 'dark' : 'white');
    h.api.ensureAutoProgress();
    await settlePlayerTurn(h);
    assert.deepEqual(h.calls.animated, own ? [[-1, 3]] : []);
    assert.deepEqual(clone(state.bar), own ? { white: 1, dark: 0 } : { white: 0, dark: 1 });
    assert.equal(h.confirmButton.hidden, !own);
    assert.equal(h.notice.hidden, true, 'a partially played roll is not a pass');
    assert.equal(h.calls.published.length, own ? 1 : 0);
  }
});

test('a remote correction during a forced animation cannot commit that move on a changed board', async () => {
  const h = harness({ confirmTurn: true });
  let finish;
  h.context.NarduBoardEngine.animateCheckerMove = () => new Promise(resolve => { finish = resolve; });
  const roll = position(h, { rolled: [2, 3], points: {
    24: { color: 'white', count: 15 }, 12: { color: 'dark', count: 14 }, 22: { color: 'dark', count: 1 } } });
  enterTurn(h, roll, 'remote');
  runPendingTimers(h); // Start moving, keeping the animation deadline pending.
  await new Promise(setImmediate);
  assert.equal(typeof finish, 'function');

  // Same roll and player. 24→21 is still legal, but now the player has a choice.
  const corrected = position(h, { rolled: [2, 3], points: {
    24: { color: 'white', count: 14 }, 8: { color: 'white', count: 1 }, 12: { color: 'dark', count: 15 } } });
  assert.equal(h.controller.receiveRemoteState(corrected, 2), true);
  finish();
  await settlePlayerTurn(h);
  const current = h.controller.getState();
  assert.deepEqual(clone(current.points), corrected.points);
  assert.deepEqual(clone(current.dice), [2, 3]);
  assert.equal(current.turnMoves.length, 0);
  assert.equal(h.calls.published.length, 0);
});

test('a genuine choice remains manual and only the forced remainder is animated automatically', async () => {
  const h = harness({ confirmTurn: true });
  const points = { 24: { color: 'white', count: 14 }, 8: { color: 'white', count: 1 },
    12: { color: 'dark', count: 14 }, 5: { color: 'dark', count: 1 } };
  const state = enterTurn(h, position(h, { points, rolled: [2, 3] }), 'bot');
  h.api.ensureAutoProgress();
  await settlePlayerTurn(h);
  assert.deepEqual(h.calls.animated, []);
  assert.deepEqual(clone(state.dice), [2, 3]);
  await playChecker(h, { from: 24, to: 22 });
  await settlePlayerTurn(h);
  assert.deepEqual(h.calls.animated, [[24, 22], [22, 19]]);
  assert.equal(h.confirmButton.hidden, false);
});

test('forced doubles bear off each checker and finish the turn without confirmation', async () => {
  const h = harness();
  const points = { 1: { color: 'white', count: 15 }, 12: { color: 'dark', count: 15 } };
  const state = enterTurn(h, position(h, { variant: 'short', points, rolled: [1, 1, 1, 1] }), 'bot');
  h.api.ensureAutoProgress();
  await settlePlayerTurn(h);
  assert.equal(state.off.white, 4);
  assert.deepEqual(h.calls.animated, [[1, 0], [1, 0], [1, 0], [1, 0]]);
  assert.equal(state.turn, 'dark');
  assert.equal(h.notice.hidden, true);
});

for (const variant of ['long', 'short']) {
  test(variant + ': a choice between bearing off one checker or two stays manual', async () => {
    const h = harness();
    const roll = position(h, { variant, rolled: [1, 4], points: {
      1: { color: 'white', count: 14 }, 4: { color: 'white', count: 1 }, 12: { color: 'dark', count: 15 } } });
    const state = enterTurn(h, roll, 'bot');
    h.api.finishTurnRollAnimation('white');
    await settlePlayerTurn(h);
    assert.deepEqual(h.calls.animated, []);
    assert.deepEqual(clone(state.dice), [1, 4]);
    assert.equal(state.off.white, 0);
    assert.equal(h.notice.hidden, true);
  });

  test(variant + ': automatically bring the last checker home, bear it off and finish the game', async () => {
    const h = harness();
    const modal = { classList: { add() {} } };
    const getElement = h.context.document.getElementById;
    h.context.document.getElementById = id => id === 'game-over' ? modal : getElement(id);
    const roll = position(h, { variant, rolled: [2, 5], points: {
      7: { color: 'white', count: 1 }, 12: { color: 'dark', count: 15 } } });
    roll.off.white = 14;
    const state = enterTurn(h, roll, 'hotseat');
    h.api.finishTurnRollAnimation('white');
    await settlePlayerTurn(h);
    assert.equal(state.off.white, 15);
    assert.equal(state.winner, 'white');
    assert.equal(state.phase, 'over');
    assert.equal(h.calls.animated.length, 2);
    assert.equal(h.calls.animated[1][1], 0);
    assert.match(modal.innerHTML, /go-title/);
    assert.equal(h.notice.hidden, true);
  });

  test(variant + ': a completely blocked roll briefly shows “Нет ходов” and passes without confirmation', async () => {
    const h = harness({ confirmTurn: true });
    const short = variant === 'short';
    const points = { 24: { color: 'white', count: short ? 14 : 15 }, 12: { color: 'dark', count: 11 },
      22: { color: 'dark', count: 2 }, [short ? 23 : 21]: { color: 'dark', count: 2 } };
    const state = enterTurn(h, position(h, { variant, points, bar: { white: short ? 1 : 0, dark: 0 },
      rolled: [2, 3] }), 'bot');
    h.api.ensureAutoProgress();
    assert.equal(h.notice.hidden, false);
    assert.equal(h.notice.textContent, 'Нет ходов');
    assert.ok([...h.pending.values()].some(timer => timer.ms === 1200));
    assert.equal([...h.pending.values()].filter(timer => timer.ms === 1200).length, 1);
    assert.equal(state.turn, 'white');
    await settlePlayerTurn(h);
    assert.equal(h.notice.hidden, true);
    assert.equal(state.turn, 'dark');
    assert.equal(h.confirmButton.hidden, true);
    assert.deepEqual(h.calls.animated, []);
  });
}

test('confirmation follows the moving side on a shared board', async () => {
  for (const color of ['white', 'dark']) {
    const h = harness({ confirmTurn: true });
    const state = enterTurn(h, position(h, { variant: 'long', color, rolled: [2, 4] }), 'hotseat');
    for (const move of h.game.bestMoveSequences(state)[0]) await playChecker(h, move);
    assert.equal(h.confirmButton.hidden, false);
    assert.equal(h.confirmButton.dataset.side, color === 'white' ? 'right' : 'left');
    assert.equal(h.undoButton.disabled, false);
    h.undoButton.dispatchEvent(new Event('click'));
    assert.equal(h.confirmButton.hidden, true);
    assert.equal(h.confirmButton.disabled, true);
  }
});

for (const mode of ['bot', 'remote']) for (const variant of ['long', 'short']) {
  test(`${variant} ${mode}: the lobby choice lets the player undo and replay before confirming once`, async () => {
    const h = harness({ confirmTurn: true });
    const color = mode === 'bot' ? 'white' : 'dark';
    const roll = position(h, { variant, color, rolled: [2, 4] });
    const state = enterTurn(h, roll, mode);
    assert.equal(h.preference.checked, true);
    const moves = h.game.bestMoveSequences(state)[0];
    assert.equal(moves.length, 2);
    await playChecker(h, moves[0]);
    assert.ok(h.confirmButton.hidden || h.confirmButton.disabled);
    h.confirmButton.dispatchEvent(new Event('click')); // a stale action cannot skip a playable die
    assert.deepEqual(clone(state.dice), [moves[1].die]);
    await playChecker(h, moves[1]);
    h.api.ensureAutoProgress();
    runPendingTimers(h);
    assert.equal(state.phase, 'move');
    assert.equal(state.dice.length, 0);
    assert.equal(h.confirmButton.hidden, false);
    assert.equal(h.confirmButton.dataset.side, 'right', 'remote dark sees the board from its own side');
    assert.match(h.turnLabel.textContent, /подтверд/i);
    assert.ok(!h.confirmButton.disabled);
    assert.equal(h.undoButton.disabled, false);
    assert.ok(h.calls.published.every(payload => payload.phase === 'move'));

    h.undoButton.dispatchEvent(new Event('click'));
    const replay = h.controller.getState();
    assert.deepEqual(clone(replay.dice), [moves[1].die]);
    assert.equal(h.confirmButton.hidden, true);
    assert.equal(h.confirmButton.disabled, true);
    await playChecker(h, moves[1]);
    assert.equal(h.confirmButton.hidden, false);
    assert.deepEqual(clone(replay.points), clone(state.points));
    assert.equal(replay.history.at(-1).fairDiceProof.request.id, 'issued-roll');
    h.confirmButton.dispatchEvent(new Event('click'));
    h.confirmButton.dispatchEvent(new Event('click'));
    assert.equal(replay.phase, 'roll');
    assert.equal(replay.turn, h.game.opponentOf(color));
    if (mode === 'remote') {
      await new Promise(setImmediate);
      assert.equal(h.calls.published.filter(payload => payload.phase === 'roll').length, 1);
    }
    assert.equal(h.undoButton.disabled, true);
    assert.ok(h.confirmButton.hidden || h.confirmButton.disabled);
  });

  test(`${variant} ${mode}: enabling confirmation cancels the grace timer, disabling resumes auto-end`, async () => {
    const h = harness();
    const state = enterTurn(h, position(h, { variant, rolled: [2, 4] }), mode);
    assert.equal(h.preference.checked, false);
    const moves = h.game.bestMoveSequences(state)[0];
    for (const move of moves) await playChecker(h, move);
    assert.ok(h.pending.size > 0);
    assert.ok(h.confirmButton.hidden || h.confirmButton.disabled);
    changeConfirmation(h, true);
    runPendingTimers(h);
    assert.equal(state.turn, 'white');
    assert.equal(h.confirmButton.hidden, false);
    changeConfirmation(h, false);
    if (state.phase === 'move') runPendingTimers(h);
    assert.equal(state.turn, 'dark');
    assert.equal(state.phase, 'roll');
    assert.ok(h.confirmButton.hidden || h.confirmButton.disabled);
  });
}

test('one playable die needs confirmation, but a completely blocked roll still passes automatically', async () => {
  for (const blocked of [true, false]) {
    const h = harness({ confirmTurn: true });
    const points = { 24: { color: 'white', count: 15 }, 12: { color: 'dark', count: 13 } };
    if (blocked) {
      for (const point of [21, 22]) points[point] = { color: 'dark', count: 1 };
    } else {
      points[19] = { color: 'dark', count: 2 };
    }
    const state = enterTurn(h, position(h, { points, rolled: [2, 3] }), 'bot');
    if (!blocked) await playChecker(h, { from: 24, to: 21 });
    assert.equal(h.game.hasAnyMoves(state), false);
    h.controller.render();
    h.api.ensureAutoProgress();
    runPendingTimers(h);
    assert.equal(state.turn, blocked ? 'dark' : 'white');
    assert.equal(h.confirmButton.hidden, blocked);
    if (!blocked) {
      assert.deepEqual(clone(state.dice), [2]);
      h.confirmButton.dispatchEvent(new Event('click'));
      assert.equal(state.turn, 'dark');
    }
  }
});

test('the other browser cannot auto-end an unconfirmed turn even with its own preference off', async () => {
  const h = harness();
  const state = position(h, { variant: 'short', rolled: [3, 3, 3, 3] });
  acceptedMoves(h, state, h.game.bestMoveSequences(state)[0]);
  assert.equal(state.turnMoves.length, 4);
  enterTurn(h, state, 'remote', 'dark');
  runPendingTimers(h);
  assert.equal(h.controller.getState().turn, 'white');
  changeConfirmation(h, true);
  h.confirmButton.dispatchEvent(new Event('click'));
  runPendingTimers(h);
  await new Promise(setImmediate);
  assert.equal(h.confirmButton.hidden, true);
  assert.equal(h.controller.getState().turn, 'white');
  assert.equal(h.calls.published.length, 0);
});

test('reloading the final checker restores confirmation and undo only for its owner', () => {
  const h = harness({ confirmTurn: true });
  const state = position(h, { variant: 'short', rolled: [2, 4] });
  acceptedMoves(h, state, h.game.bestMoveSequences(state)[0]);
  enterTurn(h, state, 'remote');
  runPendingTimers(h);
  assert.equal(h.controller.getState().turn, 'white');
  assert.equal(h.confirmButton.hidden, false);
  assert.equal(h.undoButton.disabled, false);
  h.undoButton.dispatchEvent(new Event('click'));
  assert.equal(h.controller.getState().dice.length, 1);
  assert.equal(h.confirmButton.hidden, true);
  assert.equal(h.confirmButton.disabled, true);
});

for (const variant of ['short', 'long']) {
  test(`${variant}: a late checker animation cannot revert a confirmed remote turn`, async () => {
    const h = harness();
    const turn = position(h, { variant, rolled: [2, 4] });
    const moves = h.game.bestMoveSequences(turn)[0];
    acceptedMoves(h, turn, [moves[0]]);
    enterTurn(h, turn, 'remote', 'dark');
    let complete;
    h.context.NarduBoardEngine.animateCheckerMove = () => new Promise(resolve => { complete = resolve; });
    acceptedMoves(h, turn, [moves[1]]);
    h.controller.receiveRemoteState(turn, 2);
    await new Promise(setImmediate);
    assert.equal(typeof complete, 'function');
    const sent = clone(turn);
    h.game.endTurn(sent);
    assert.equal(h.controller.receiveRemoteState(sent, 3), true);
    assert.equal(h.controller.getState().turn, 'dark');
    complete();
    await new Promise(setImmediate);
    for (const [id, timer] of h.pending) {
      if (timer.ms === 60 && h.pending.delete(id)) timer.callback();
    }
    const current = h.controller.getState();
    assert.equal(current.turn, 'dark');
    assert.equal(current.phase, 'roll');
    assert.deepEqual(clone(current.points), sent.points);
    assert.equal([...h.pending.values()].filter(t => t.ms === 650).length, 1, 'one next roll is scheduled');
  });

  test(`${variant}: an older animation cannot drop the second checker while awaiting confirmation`, async () => {
    const h = harness();
    const turn = position(h, { variant, rolled: [2, 4] });
    const moves = h.game.bestMoveSequences(turn)[0];
    enterTurn(h, turn, 'remote', 'dark');
    acceptedMoves(h, turn, [moves[0]]);
    h.controller.receiveRemoteState(turn, 2);
    await new Promise(setImmediate);
    const first = [...h.pending.values()].find(timer => timer.ms === 60);
    assert.ok(first);
    acceptedMoves(h, turn, [moves[1]]);
    h.controller.receiveRemoteState(turn, 3);
    await new Promise(setImmediate);
    const second = [...h.pending.values()].find(timer => timer.ms === 60 && timer !== first);
    assert.ok(second);
    second.callback();
    first.callback();
    assert.equal(h.controller.getState().turnMoves.length, 2);
    assert.deepEqual(clone(h.controller.getState().dice), []);
    assert.deepEqual(clone(h.controller.getState().points), clone(turn.points));
    assert.equal(h.confirmButton.hidden, true);
  });
}
