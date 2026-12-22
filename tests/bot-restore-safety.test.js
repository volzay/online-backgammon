const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const ROOM_URL = 'https://example.test/room.html?mode=bot&game=SAFE-BOT&variant=long&difficulty=hard';
const ROOM_SEARCH = '?mode=bot&game=SAFE-BOT&variant=long&difficulty=hard';
const SNAPSHOT_KEY = `narduh-room-state:/room.html${ROOM_SEARCH}`;

function memoryStorage() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] || null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

function controllerHarness({
  localStorage = memoryStorage(),
  getGameState,
  ensureBotAnalysisRoom,
  putGameState,
  finishRoomGame,
  recordRating,
  player = { id: 'user-1', name: 'Tester', guest: false },
  restoreTimeoutMs = 10,
  restoreRetryDelayMs = 400,
  roomSearch = ROOM_SEARCH,
} = {}) {
  const sessionStorage = memoryStorage();
  const calls = { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 };
  const ratings = [];
  const redirects = [];
  const events = new Map();
  const listen = (type, callback) => events.set(type, callback);
  let gameOverModal = null;
  const document = {
    hidden: false,
    visibilityState: 'visible',
    body: {
      appendChild(node) {
        if (node?.id === 'game-over') gameOverModal = node;
      },
    },
    addEventListener: listen,
    getElementById(id) { return id === 'game-over' ? gameOverModal : null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() {
      return {
        id: '',
        className: '',
        innerHTML: '',
        classList: { add() {}, remove() {} },
        addEventListener() {},
      };
    },
  };
  const boundedSetTimeout = (callback, ms) => {
    // Keep the deliberately shortened restore deadline, but suppress gameplay,
    // sound and automatic-publish timers that are unrelated to these tests.
    if (Number(ms) >= 100) return 1;
    return setTimeout(callback, ms);
  };
  const window = {
    addEventListener: listen,
    setTimeout: boundedSetTimeout,
    NarduApp: {
      getUser() { return player; },
      paintUser() {},
      formatRating() { return '1000'; },
    },
    NarduRating: {
      record(...args) {
        calls.rating += 1;
        ratings.push(args);
        if (recordRating) return recordRating(...args);
        return { delta: 1, rating: 1001 };
      },
    },
    NarduSound: { click() {}, win() {}, lose() {} },
    NarduRooms: {
      getGameState: getGameState || (async () => {
        const error = new Error('not found');
        error.status = 404;
        throw error;
      }),
      async ensureBotAnalysisRoom(payload) {
        calls.ensure += 1;
        if (ensureBotAnalysisRoom) return ensureBotAnalysisRoom(payload);
        return { ok: true, existing: false, version: 0 };
      },
      async putGameState(...args) {
        calls.put += 1;
        if (putGameState) return putGameState(...args);
        return { ok: true, version: 8 };
      },
      async finishRoomGame(...args) {
        calls.finish += 1;
        if (finishRoomGame) return finishRoomGame(...args);
        return { ok: true, version: 9, trainingArchived: true };
      },
      async archiveBotTrainingGame() {
        calls.archive += 1;
        return { ok: true, decisionCount: 0 };
      },
    },
  };
  const quietConsole = Object.create(console);
  quietConsole.warn = () => {};
  const context = {
    window,
    document,
    console: quietConsole,
    Date,
    Math,
    JSON,
    URL,
    AbortController,
    Uint8Array,
    TextEncoder,
    setTimeout: boundedSetTimeout,
    clearTimeout,
    setInterval() { return 1; },
    clearInterval() {},
    requestAnimationFrame(callback) { callback(); return 1; },
    localStorage,
    sessionStorage,
    location: {
      href: new URL(roomSearch, ROOM_URL).href,
      pathname: '/room.html',
      search: roomSearch,
      hostname: 'example.test',
      replace(destination) { redirects.push(destination); },
    },
    history: { replaceState() {} },
  };
  window.window = window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'opening-turn.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8'), context, {
    filename: 'game.js',
  });
  context.NarduGame = window.NarduGame;
  context.NarduRating = window.NarduRating;
  context.NarduSound = window.NarduSound;

  const source = fs.readFileSync(path.join(ROOT, 'game-controller.js'), 'utf8')
    .replace(/const BOT_ANALYSIS_RESTORE_TIMEOUT_MS = \d+;/, `const BOT_ANALYSIS_RESTORE_TIMEOUT_MS = ${restoreTimeoutMs};`)
    .replace(/const BOT_ANALYSIS_RESTORE_RETRY_DELAY_MS = \d+;/, `const BOT_ANALYSIS_RESTORE_RETRY_DELAY_MS = ${restoreRetryDelayMs};`)
    .replace('const BOT_ANALYSIS_ENSURE_TIMEOUT_MS = 5000;', 'const BOT_ANALYSIS_ENSURE_TIMEOUT_MS = 10;')
    .replace('const BOT_ANALYSIS_WRITE_TIMEOUT_MS = 5000;', 'const BOT_ANALYSIS_WRITE_TIMEOUT_MS = 10;')
    .replace('const BOT_GAME_EXIT_WAIT_MS = 12500;', 'const BOT_GAME_EXIT_WAIT_MS = 15;')
    .replace(
      '    preferredMoveAction,\n  };',
      '    preferredMoveAction,\n    __restoreSafetyTest: { finalizeBotMemory, publishBotAnalysisState, ensureBotFinalStatePublished, archiveBotTrainingGame, waitForFinishedBotPersistence, onGameOver, persistRoomSnapshot, safeBotPlan, recordBotMoveApplied, completeBotDecisionExecution, currentTurnStatus, fairDiceError: () => fairDiceError },\n  };',
    );
  vm.runInContext(source, context, { filename: 'game-controller.js' });

  return {
    calls,
    context,
    controller: window.NarduController,
    localStorage,
    ratings,
    redirects,
    window,
    fire: type => events.get(type)?.(),
  };
}

function init(controller, variant = 'long') {
  controller.init({
    mode: 'bot',
    roomCode: 'SAFE-BOT',
    variant,
    difficulty: 'hard',
    opponent: 'Hard bot',
    opponentRating: 1500,
    skipAutoStart: true,
  });
}

function finishLocally(controller) {
  const state = controller.getState();
  state.phase = 'over';
  state.winner = 'white';
  state.finishedAt = Date.now();
  state.off.white = 15;
  controller.__restoreSafetyTest.onGameOver();
}

test('a timed-out late restore cannot overwrite or rate its server room', async () => {
  let releaseRestore;
  const delayedRestore = new Promise(resolve => { releaseRestore = resolve; });
  const harness = controllerHarness({ getGameState: () => delayedRestore });
  init(harness.controller);

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), false);

  const serverState = harness.window.NarduGame.initialState('long');
  serverState.mode = 'bot';
  serverState.botDifficulty = 'hard';
  serverState.roomCode = 'SAFE-BOT';
  releaseRestore({ state: serverState, version: 12 });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), false);
  finishLocally(harness.controller);
  assert.equal(await harness.controller.__restoreSafetyTest.ensureBotFinalStatePublished(), false);
  assert.equal(await harness.controller.__restoreSafetyTest.archiveBotTrainingGame({}), false);
  assert.deepEqual(harness.calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 });
});

test('a local bot board stays read-only until its server restore is verified', async () => {
  const localStorage = memoryStorage();
  let releaseRestore;
  const delayedRestore = new Promise(resolve => { releaseRestore = resolve; });
  const harness = controllerHarness({
    localStorage,
    getGameState: () => delayedRestore,
  });
  const serverState = harness.window.NarduGame.initialState('long');
  Object.assign(serverState, {
    mode: 'bot',
    botDifficulty: 'hard',
    roomCode: 'SAFE-BOT',
    phase: 'move',
    turn: 'white',
    dice: [1, 2],
    rolled: [1, 2],
  });
  localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
    v: 1,
    at: Date.now(),
    signature: `/room.html${ROOM_SEARCH}`,
    mode: 'bot',
    playerColor: 'white',
    roomCode: 'SAFE-BOT',
    state: serverState,
  }));

  init(harness.controller);
  harness.controller.onPointClick(24);
  assert.equal(harness.controller.getState().selected, null, 'the local board must not accept a move during restore');
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), false);
  assert.deepEqual(harness.calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 });

  releaseRestore({ state: serverState, version: 12 });
  await new Promise(resolve => setImmediate(resolve));
  harness.controller.onPointClick(24);
  assert.equal(harness.controller.getState().selected, 24, 'the verified server board becomes interactive');
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), true);
  assert.deepEqual(harness.calls, { ensure: 0, put: 1, finish: 0, archive: 0, rating: 0 });
});

function savedShortBotPosition(game) {
  const state = game.initialState('short');
  return Object.assign(state, { mode: 'bot', botDifficulty: 'hard', roomCode: 'SAFE-BOT',
    phase: 'move', turn: 'white', dice: [1, 2], rolled: [1, 2],
    history: [{ color: 'white', roll: '1:2', fairDiceProof: { request: { id: 'already-signed' } } }] });
}

test('a short Hard room retries transient restore twice, keeps the signed roll, and ignores a late same-room read', async () => {
  let releaseLateRead;
  const lateRead = new Promise(resolve => { releaseLateRead = resolve; });
  const signals = [];
  const sentVersions = [];
  let saved;
  const harness = controllerHarness({ restoreTimeoutMs: 20, restoreRetryDelayMs: 1,
    getGameState: async (_code, { signal }) => {
      signals.push(signal);
      if (signals.length === 1) throw Object.assign(new Error('Temporary failure'), { status: 503 });
      if (signals.length === 2) return lateRead; // An uncooperative SDK still cannot win after timeout.
      return { state: saved, version: 12 };
    },
    putGameState: async (_code, _payload, version) => {
      sentVersions.push(version);
      return { version: 13 };
    } });
  saved = savedShortBotPosition(harness.window.NarduGame);
  init(harness.controller, 'short');
  const restore = harness.controller.retryBotAnalysisStartup();
  assert.equal(harness.controller.retryBotAnalysisStartup(), restore, 'foreground attempts share one startup');
  assert.equal(await restore, true);
  assert.equal(signals.length, 3);
  assert.equal(signals[1].aborted, true, 'the timed-out read is aborted');
  assert.equal(signals[2].aborted, false);
  assert.equal(harness.controller.getState().history[0].fairDiceProof.request.id, 'already-signed');
  assert.deepEqual(Array.from(harness.controller.getState().dice), [1, 2]);
  assert.deepEqual(harness.calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 });

  releaseLateRead({ state: { ...saved, history: [] }, version: 99 });
  await new Promise(setImmediate);
  assert.equal(harness.controller.getState().history[0].fairDiceProof.request.id, 'already-signed');
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), true);
  assert.deepEqual(sentVersions, [12]);
});

test('exhausted transient reads stay locked with Refresh guidance and may retry on a new online event', async () => {
  let reads = 0;
  let saved;
  const harness = controllerHarness({ restoreRetryDelayMs: 1, getGameState: async () => {
    if (++reads <= 3) throw Object.assign(new Error('Busy'), { status: 429 });
    return { state: saved, version: 12 };
  } });
  saved = savedShortBotPosition(harness.window.NarduGame);
  init(harness.controller, 'short');
  assert.equal(await harness.controller.retryBotAnalysisStartup(), false);
  assert.equal(reads, 3);
  assert.match(harness.controller.__restoreSafetyTest.currentTurnStatus().text, /Обновить/);
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), false);
  harness.fire('online');
  assert.equal(await harness.controller.retryBotAnalysisStartup(), true);
  assert.equal(reads, 4);
  assert.equal(harness.controller.getState().history[0].fairDiceProof.request.id, 'already-signed');
  assert.deepEqual(harness.calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 });
});

test('definitive auth, conflict, missing signed room, and non-bot responses never retry or reserve', async () => {
  for (const failure of [{ status: 401 }, { status: 403 }, { status: 409 }, { status: 500, code: 'PGRST301' },
    { status: 404 }, null]) {
    let reads = 0;
    let saved;
    const harness = controllerHarness({ restoreRetryDelayMs: 1, getGameState: async () => {
      reads += 1;
      if (failure) throw Object.assign(new Error('Definitive restore failure'), failure);
      return { state: { ...saved, mode: 'remote', botDifficulty: 'easy' }, version: 12 };
    } });
    saved = savedShortBotPosition(harness.window.NarduGame);
    harness.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ v: 1, at: Date.now(),
      signature: `/room.html${ROOM_SEARCH}`, mode: 'bot', playerColor: 'white', roomCode: 'SAFE-BOT', state: saved }));
    init(harness.controller, 'short');
    assert.equal(await harness.controller.retryBotAnalysisStartup(), false);
    harness.fire('online');
    harness.fire('visibilitychange');
    await new Promise(setImmediate);
    assert.equal(reads, 1);
    assert.match(harness.controller.__restoreSafetyTest.currentTurnStatus().text, /Обновить/);
    assert.equal(harness.controller.getState().history[0].fairDiceProof.request.id, 'already-signed');
    assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), false);
    assert.deepEqual(harness.calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 });
  }
});

test('a delayed CDN fallback can still complete the authoritative restore', async () => {
  let releaseRestore;
  const delayedRestore = new Promise(resolve => { releaseRestore = resolve; });
  const harness = controllerHarness({
    getGameState: () => delayedRestore,
    restoreTimeoutMs: 40,
  });
  const serverState = harness.window.NarduGame.initialState('long');
  Object.assign(serverState, {
    mode: 'bot',
    botDifficulty: 'hard',
    roomCode: 'SAFE-BOT',
    phase: 'move',
    turn: 'white',
    dice: [1, 2],
    rolled: [1, 2],
  });

  init(harness.controller);
  await new Promise(resolve => setTimeout(resolve, 15));
  harness.controller.onPointClick(24);
  assert.equal(harness.controller.getState().selected, null, 'the board stays locked during a slow fallback');

  releaseRestore({ state: serverState, version: 12 });
  await new Promise(resolve => setImmediate(resolve));
  harness.controller.onPointClick(24);
  assert.equal(harness.controller.getState().selected, 24);
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), true);
  assert.equal(harness.calls.put, 1);
});

test('rapid live bot checkpoints coalesce to the latest compact state instead of building a stale queue', async () => {
  const harness = controllerHarness();
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));

  const payloads = [];
  let releaseFirst;
  let markFirstStarted;
  const firstStarted = new Promise(resolve => { markFirstStarted = resolve; });
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  harness.window.NarduRooms.putGameState = async (_code, payload) => {
    payloads.push(JSON.parse(JSON.stringify(payload)));
    if (payloads.length === 1) {
      markFirstStarted();
      await firstGate;
    }
    return { ok: true, version: payloads.length };
  };

  const state = harness.controller.getState();
  state.phase = 'roll';
  state.analysis = { marker: 1, botMemory: {
    decisions: [{ alternatives: Array(200).fill({ score: 1 }) }],
    replayExperience: { patterns: Array(200).fill({ value: 1 }) },
  } };
  const first = harness.controller.__restoreSafetyTest.publishBotAnalysisState();
  await firstStarted;
  state.analysis.marker = 2;
  const superseded = harness.controller.__restoreSafetyTest.publishBotAnalysisState();
  state.analysis.marker = 3;
  const latest = harness.controller.__restoreSafetyTest.publishBotAnalysisState();
  releaseFirst();

  assert.deepEqual(await Promise.all([first, superseded, latest]), [true, true, true]);
  assert.equal(payloads.length, 2, 'only the in-flight state and newest replacement are uploaded');
  assert.equal(payloads[1].analysis.marker, 3);
  assert.deepEqual(payloads[1].analysis.botMemory.decisions, []);
  assert.equal(Object.hasOwn(payloads[1].analysis.botMemory, 'replayExperience'), false);
});

test('an in-flight checkpoint from an old game cannot settle or version a newly initialized game', async () => {
  let releaseOld;
  let oldStarted;
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  const started = new Promise(resolve => { oldStarted = resolve; });
  const codes = [];
  const harness = controllerHarness({
    putGameState: async code => {
      codes.push(code);
      if (codes.length === 1) {
        oldStarted();
        await oldGate;
        return { ok: true, version: 99 };
      }
      return { ok: true, version: 1 };
    },
  });
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));
  harness.controller.getState().phase = 'roll';
  const oldPublish = harness.controller.__restoreSafetyTest.publishBotAnalysisState();
  await started;

  harness.controller.init({ mode: 'bot', roomCode: 'NEXT-BOT', variant: 'long',
    difficulty: 'hard', opponent: 'Hard bot', freshGame: true, skipAutoStart: true });
  harness.controller.getState().phase = 'roll';
  assert.equal(await oldPublish, false, 're-init explicitly cancels callers from the old generation');
  let nextSettled = false;
  const nextPublish = harness.controller.__restoreSafetyTest.publishBotAnalysisState()
    .then(value => { nextSettled = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nextSettled, false, 'the old network reply cannot resolve the new waiter');

  releaseOld();
  assert.equal(await nextPublish, true);
  assert.deepEqual(codes, ['SAFE-BOT', 'NEXT-BOT']);
});

test('a stale 409 recovery failure cannot pause the newly initialized game', async () => {
  const conflict = Object.assign(new Error('old version'), { status: 409 });
  const harness = controllerHarness({ putGameState: async () => { throw conflict; } });
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));
  harness.controller.getState().phase = 'roll';

  let rejectRecovery;
  let recoveryStarted;
  const recoveryGate = new Promise((_, reject) => { rejectRecovery = reject; });
  const started = new Promise(resolve => { recoveryStarted = resolve; });
  harness.window.NarduRooms.getGameState = async () => {
    recoveryStarted();
    return recoveryGate;
  };
  const stalePublish = harness.controller.__restoreSafetyTest.publishBotAnalysisState();
  await started;

  harness.controller.init({ mode: 'bot', roomCode: 'NEXT-BOT', variant: 'long',
    difficulty: 'hard', opponent: 'Hard bot', freshGame: true, skipAutoStart: true });
  rejectRecovery(new Error('old recovery unavailable'));
  assert.equal(await stalePublish, false);
  assert.equal(harness.controller.__restoreSafetyTest.fairDiceError(), '',
    'an error from the old room must not pause protected dice in the new room');
});

test('production restore budget covers both Supabase CDN attempts', () => {
  const controllerSource = fs.readFileSync(path.join(ROOT, 'game-controller.js'), 'utf8');
  const supabaseSource = fs.readFileSync(path.join(ROOT, 'supabase-client.js'), 'utf8');
  const restoreMs = Number(controllerSource.match(/BOT_ANALYSIS_RESTORE_TIMEOUT_MS = (\d+)/)?.[1]);
  const cdnAttemptMs = Number(supabaseSource.match(/SUPABASE_SDK_LOAD_TIMEOUT_MS = (\d+)/)?.[1]);

  assert.ok(restoreMs > cdnAttemptMs * 2, 'restore must outlive both sequential CDN attempts');
});

test('finished-game exit budget covers the first authoritative persistence path', () => {
  const source = fs.readFileSync(path.join(ROOT, 'game-controller.js'), 'utf8');
  const value = name => Number(source.match(new RegExp(`${name} = (\\d+)`))?.[1]);
  const exitMs = value('BOT_GAME_EXIT_WAIT_MS');
  const firstPersistencePathMs = value('BOT_ANALYSIS_DRAIN_TIMEOUT_MS')
    + value('BOT_ANALYSIS_ENSURE_TIMEOUT_MS')
    + value('BOT_ANALYSIS_WRITE_TIMEOUT_MS');

  assert.ok(exitMs > firstPersistencePathMs, 'navigation must not cut off a valid first final write');
});

test('a failed ensure after a definitive restore 404 disables every server write', async () => {
  const harness = controllerHarness({
    ensureBotAnalysisRoom: async () => { throw new Error('response lost'); },
  });
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(
    await harness.controller.__restoreSafetyTest.publishBotAnalysisState(),
    false,
    'the definitive 404 now reserves the server room before unlocking gameplay',
  );
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), false);
  const state = harness.controller.getState();
  Object.assign(state, {
    phase: 'move',
    turn: 'white',
    dice: [1, 2],
    rolled: [1, 2],
  });
  harness.controller.onPointClick(24);
  assert.equal(state.selected, null, 'a failed reservation must keep the board locked');
  finishLocally(harness.controller);
  assert.equal(await harness.controller.__restoreSafetyTest.ensureBotFinalStatePublished(), false);
  assert.equal(await harness.controller.__restoreSafetyTest.archiveBotTrainingGame({}), false);
  assert.deepEqual(harness.calls, { ensure: 1, put: 0, finish: 0, archive: 0, rating: 0 });
});

test('a non-409 ensure failure stays locked and a successful retry unlocks safely', async () => {
  let ensureAttempts = 0;
  const harness = controllerHarness({
    ensureBotAnalysisRoom: async () => {
      ensureAttempts += 1;
      if (ensureAttempts === 1) {
        const error = new Error('temporary upstream failure');
        error.status = 503;
        throw error;
      }
      return { ok: true, existing: false, version: 4 };
    },
  });
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));

  const state = harness.controller.getState();
  Object.assign(state, {
    phase: 'move',
    turn: 'white',
    dice: [1, 2],
    rolled: [1, 2],
  });
  harness.controller.onPointClick(24);
  assert.equal(state.selected, null, 'the first failed ensure must not release gameplay');
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), false);
  assert.equal(harness.calls.ensure, 1);
  assert.equal(harness.calls.put, 0, 'the failed attempt must not publish local state');

  assert.equal(await harness.controller.retryBotAnalysisStartup(), true);
  assert.equal(harness.calls.ensure, 2);
  assert.equal(harness.calls.put, 0, 'reservation success precedes the first state publish');

  harness.controller.onPointClick(24);
  assert.equal(state.selected, 24, 'the board unlocks only after the retry reserves the room');
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), true);
  assert.deepEqual(harness.calls, { ensure: 2, put: 1, finish: 0, archive: 0, rating: 0 });
});

test('a cross-tab active-room conflict redirects before the bot board unlocks', async () => {
  const harness = controllerHarness({
    ensureBotAnalysisRoom: async () => {
      const error = new Error('active room conflict');
      error.status = 409;
      error.data = {
        room: {
          code: 'WAIT-ROOM',
          status: 'waiting',
          opponent: 'player',
        },
      };
      throw error;
    },
  });
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));

  const state = harness.controller.getState();
  state.phase = 'move';
  state.turn = 'white';
  state.dice = [1];
  state.rolled = [1];
  harness.controller.onPointClick(24);

  assert.equal(state.selected, null, 'a rejected second room must never become interactive');
  assert.match(harness.context.location.href, /index\.html\?roomConflict=1$/);
  assert.deepEqual(harness.calls, { ensure: 1, put: 0, finish: 0, archive: 0, rating: 0 });
});

test('rating waits for a pending room confirmation and a timeout fails closed', async () => {
  const pendingEnsure = new Promise(() => {});
  const harness = controllerHarness({
    ensureBotAnalysisRoom: () => pendingEnsure,
  });
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));

  finishLocally(harness.controller);
  assert.equal(harness.calls.rating, 0, 'rating must not race an unresolved ownership check');
  assert.equal(await harness.controller.__restoreSafetyTest.waitForFinishedBotPersistence(), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.calls, { ensure: 1, put: 0, finish: 0, archive: 0, rating: 0 });
});

test('a hung final write cannot trap finished-game navigation or record rating', async () => {
  const neverFinishes = new Promise(() => {});
  let serverState;
  const harness = controllerHarness({
    getGameState: async () => ({ state: serverState, version: 7 }),
    finishRoomGame: () => neverFinishes,
  });
  serverState = harness.window.NarduGame.initialState('long');
  serverState.mode = 'bot';
  serverState.botDifficulty = 'hard';
  serverState.roomCode = 'SAFE-BOT';
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));

  finishLocally(harness.controller);
  assert.equal(await harness.controller.__restoreSafetyTest.waitForFinishedBotPersistence(), false);
  assert.equal(harness.calls.finish, 1);
  assert.equal(harness.calls.rating, 0);
});

test('a finished bot room can confirm rating when the finalizer fails after saving', async () => {
  let stored;
  const harness = controllerHarness({
    getGameState: async () => ({ state: stored, version: 8 }),
    finishRoomGame: async (_code, finalState) => {
      stored = finalState;
      throw Object.assign(new Error('Finalizer response lost'), { status: 504 });
    },
  });
  stored = { ...harness.window.NarduGame.initialState('long'), mode: 'bot', botDifficulty: 'hard', roomCode: 'SAFE-BOT' };
  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));

  finishLocally(harness.controller);
  assert.equal(await harness.controller.__restoreSafetyTest.waitForFinishedBotPersistence(), true);
  assert.equal(harness.calls.finish, 1);
  assert.equal(harness.calls.rating, 1);
  assert.equal(harness.controller.getState().finishedAt, stored.finishedAt);
});

function storeRoomSnapshot(storage, state) {
  storage.setItem(SNAPSHOT_KEY, JSON.stringify({
    v: 1,
    at: Date.now(),
    signature: `/room.html${ROOM_SEARCH}`,
    mode: 'bot',
    playerColor: 'white',
    roomCode: 'SAFE-BOT',
    state,
  }));
}

test('reloading a completed bot room only reconciles its authoritative rating and returns to the lobby', async () => {
  let serverState;
  let resolveRating;
  const syncPromise = new Promise(resolve => { resolveRating = resolve; });
  const harness = controllerHarness({
    getGameState: async () => ({ state: serverState, version: 8 }),
    recordRating: () => ({ authoritativePending: true, syncPromise }),
  });
  const { calls, context, controller, localStorage, ratings, redirects, window } = harness;
  let learningCalls = 0;
  window.NarduStrongBot = { learnFromGame() { learningCalls += 1; } };
  serverState = {
    ...window.NarduGame.initialState('long'),
    mode: 'bot',
    botDifficulty: 'hard',
    roomCode: 'SAFE-BOT',
    phase: 'over',
    winner: 'white',
    resultType: 'normal',
    finishedAt: 1794750000000,
  };
  storeRoomSnapshot(localStorage, { ...serverState, finishedAt: serverState.finishedAt - 500 });

  init(controller);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.rating, 1);
  assert.deepEqual(redirects, []);
  const [[, , didWin, mode, key, details]] = ratings;
  assert.equal(didWin, true);
  assert.equal(mode, 'bot');
  assert.equal(key, `${serverState.finishedAt}:white:normal`);
  assert.equal(details.score.roomCode, 'SAFE-BOT');
  assert.equal(details.score.finalState.finishedAt, serverState.finishedAt);
  assert.equal(details.onlyIfMissing, true);

  resolveRating({ delta: 19, rating: 1019 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(redirects, ['index.html']);
  assert.equal(learningCalls, 0);
  assert.equal(context.document.getElementById('game-over'), null);
  assert.equal(localStorage.getItem(SNAPSHOT_KEY), null);
  assert.equal(controller.prepareRoomReload(), false, 'pagehide must not restore the cleared terminal snapshot');
  assert.equal(localStorage.getItem(SNAPSHOT_KEY), null);
  assert.deepEqual(calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 1 });
});

test('a guest reloading a finished bot room returns to the lobby without requesting rating', async () => {
  let serverState;
  const { calls, controller, redirects, window } = controllerHarness({
    getGameState: async () => ({ state: serverState, version: 8 }),
    player: { id: 'guest-1', name: 'Guest', guest: true },
  });
  serverState = {
    ...window.NarduGame.initialState('long'),
    mode: 'bot',
    botDifficulty: 'hard',
    roomCode: 'SAFE-BOT',
    phase: 'over',
    winner: 'dark',
    finishedAt: 1794750000000,
  };
  init(controller);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(redirects, ['index.html']);
  assert.deepEqual(calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 });
});

test('a terminal local snapshot cannot send a still-live server bot room to the lobby', async () => {
  let serverState;
  const harness = controllerHarness({ getGameState: async () => ({ state: serverState, version: 7 }) });
  const { calls, controller, localStorage, redirects, window } = harness;
  serverState = {
    ...window.NarduGame.initialState('long'),
    mode: 'bot',
    botDifficulty: 'hard',
    roomCode: 'SAFE-BOT',
    phase: 'move',
    turn: 'white',
    dice: [2, 1],
    rolled: [2, 1],
  };
  storeRoomSnapshot(localStorage, { ...serverState, phase: 'over', winner: 'white', finishedAt: Date.now() });

  init(controller);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(redirects, []);
  assert.equal(controller.getState().phase, 'move');
  assert.equal(controller.getState().winner, null);
  assert.equal(controller.getState().dice.join(','), '2,1');
  assert.equal(controller.prepareRoomReload(), true);
  assert.deepEqual(calls, { ensure: 0, put: 0, finish: 0, archive: 0, rating: 0 });
});

test('a local reload snapshot remains writable after the server room is restored', async () => {
  const localStorage = memoryStorage();
  let serverState;
  const harness = controllerHarness({
    localStorage,
    getGameState: async () => ({ state: serverState, version: 7 }),
  });
  serverState = harness.window.NarduGame.initialState('long');
  serverState.mode = 'bot';
  serverState.botDifficulty = 'hard';
  serverState.roomCode = 'SAFE-BOT';
  const localState = JSON.parse(JSON.stringify(serverState));
  localState.history.push({ message: 'local reload marker' });
  localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
    v: 1,
    at: Date.now(),
    signature: `/room.html${ROOM_SEARCH}`,
    mode: 'bot',
    playerColor: 'white',
    roomCode: 'SAFE-BOT',
    state: localState,
  }));

  init(harness.controller);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.controller.getState().history.length, 0, 'the verified server snapshot is authoritative');
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), true);
  assert.deepEqual(harness.calls, { ensure: 0, put: 1, finish: 0, archive: 0, rating: 0 });

  finishLocally(harness.controller);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.calls.finish, 1);
  assert.equal(harness.calls.rating, 1);
});

test('compact authoritative restore retains the complete local telemetry prefix without restoring its board or coverage', async () => {
  const storage = memoryStorage();
  let remote;
  const harness = controllerHarness({ localStorage: storage, getGameState: async () => ({ state: remote, version: 9 }) });
  remote = harness.window.NarduGame.initialState('long');
  Object.assign(remote, { mode: 'bot', botDifficulty: 'hard', roomCode: 'SAFE-BOT',
    startedAt: 1000, phase: 'roll', turn: 'white',
    history: [{ roll: '1:2', color: 'dark', sha256: 'a'.repeat(64), at: 'server-event' }],
    analysis: { botMemory: { engineVersion: 'long-analytic-v35',
      experienceLoad: { fingerprint: 'same-frozen-empty' }, decisions: [] } } });
  const local = JSON.parse(JSON.stringify(remote));
  local.points[12].count = 1; // Local board is not authoritative, even on a matching history.
  local.analysis.botMemory.coverage = { complete: true, recordedBotDecisions: 999 };
  local.analysis.botMemory.decisions = [{ id: 'synthetic-retained-prefix', color: 'dark', source: 'engine',
    engineVersion: 'long-analytic-v35', execution: { complete: true }, diagnosticOnlyFixture: true }];
  storage.setItem(SNAPSHOT_KEY, JSON.stringify({ v: 1, at: Date.now(),
    signature: `/room.html${ROOM_SEARCH}`, mode: 'bot', playerColor: 'white', roomCode: 'SAFE-BOT', state: local }));
  init(harness.controller);
  await new Promise(setImmediate);
  const actual = harness.controller.getState();
  assert.equal(actual.points[12].count, 15);
  assert.equal(actual.analysis.botMemory.decisions.length, 1);
  assert.equal(actual.analysis.botMemory.decisions[0].id, 'synthetic-retained-prefix');
  assert.equal(actual.analysis.botMemory.coverage, undefined);
  assert.equal(actual.analysis.botMemory.telemetryRestore.trustedEvidence, false);
  assert.deepEqual(remote.analysis.botMemory.decisions, []);
  assert.equal(await harness.controller.__restoreSafetyTest.publishBotAnalysisState(), true);
});

test('lobby re-entry restores only compact native decisions committed to the server history', async () => {
  const first = controllerHarness();
  init(first.controller);
  await new Promise(setImmediate);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'long-bot-engine.js'), 'utf8'), first.context);
  const engine = first.window.NarduLongBotEngine;
  const game = first.window.NarduGame;
  const state = first.controller.getState();
  const controls = first.controller.__restoreSafetyTest;
  engine.setExperience(require('./fixtures/long-bot-live-transfer.json').lessons, 'server');
  const frozen = engine.freezeExperience('SAFE-BOT');
  assert.ok(frozen.size > 0);
  state.analysis = { botMemory: { engineVersion: engine.version,
    experienceLoad: { fingerprint: frozen.fingerprint }, decisions: [] } };
  state.firstMoveDone = { white: true, dark: true };
  first.context.NarduBot = { plan: source => engine.plan(source) };

  const play = (dice, rollHash) => {
    state.phase = 'roll';
    state.turn = 'dark';
    game.applyRoll(state, dice);
    state.history.unshift({ color: 'dark', roll: dice.join(':'), sha256: rollHash });
    const moves = controls.safeBotPlan();
    assert.ok(moves.length);
    for (const [index, move] of moves.entries()) {
      const to = game.moveTo(state.turn, move.from, move.die, state);
      assert.equal(game.applyMove(state, move.from, move.die), true);
      controls.recordBotMoveApplied(move, to, index);
    }
    const decision = controls.completeBotDecisionExecution();
    assert.equal(decision.execution.selectedMatchesExecuted, true);
    assert.equal(decision.execution.historyAnchor.rollHash, rollHash);
    assert.equal(decision.policyImplementationId, engine.policyImplementationId);
    return decision;
  };

  const committed = play([6, 5], 'a'.repeat(64));
  let remote;
  first.window.NarduRooms.putGameState = async (_code, payload) => {
    remote = payload;
    return { ok: true, version: 10 };
  };
  assert.equal(await controls.publishBotAnalysisState(), true);
  assert.deepEqual(Array.from(remote.analysis.botMemory.decisions), []);
  const uncommitted = play([3, 2], 'b'.repeat(64));
  // Exercise an applied lesson on the uncommitted row only. It must not
  // contribute a changed move when the authoritative server history resumes.
  const pending = state.analysis.botMemory.decisions.findIndex(row => row.id === uncommitted.id);
  state.analysis.botMemory.decisions[pending] = { ...uncommitted, selected: { ...uncommitted.selected,
    features: { ...uncommitted.selected.features, boardModelLessonApplied: 1, experienceChangedDecision: 1 } } };
  state.analysis.botMemory.decisions.push({ ...committed, id: 'oversized',
    selected: { ...committed.selected, experience: { ...committed.selected.experience,
      contextKey: 'ж'.repeat(8192) } } },
  { ...committed, id: 'incomplete', execution: { ...committed.execution, complete: false } });
  assert.equal(controls.persistRoomSnapshot(), true);
  const saved = JSON.parse(first.localStorage.getItem(SNAPSHOT_KEY)).state.analysis.botMemory;
  assert.deepEqual(saved.decisions.map(row => row.id), [committed.id, uncommitted.id]);
  assert.equal(saved.decisions[1].selected.features.boardModelLessonApplied, 1);
  assert.equal(saved.decisions[1].selected.features.experienceChangedDecision, 1);
  assert.equal(Object.hasOwn(saved.decisions[0], 'alternatives'), false);
  assert.deepEqual(saved.decisions[0].stateSnapshotV2, JSON.parse(JSON.stringify(committed.stateSnapshotV2)));
  assert.deepEqual(saved.decisions[0].execution.executed, JSON.parse(JSON.stringify(committed.execution.executed)));
  assert.equal(saved.decisions[0].policyImplementationId, engine.policyImplementationId);
  assert.ok(saved.decisions[0].selected.experience.contextKey.includes('|quarters:ql1:'));
  assert.ok(saved.decisions[0].selected.experience.actionKey.includes('|after-quarters:ql1:'));
  assert.equal(saved.decisions[0].selected.experience.contextKey, committed.selected.experience.contextKey);
  assert.equal(saved.decisions[0].selected.experience.actionKey, committed.selected.experience.actionKey);
  assert.ok(Buffer.byteLength(JSON.stringify(saved.decisions[0]), 'utf8') <= 8192);

  const reentrySearch = '?mode=bot&game=SAFE-BOT&color=white&opp=Hard&oppR=1500&variant=long&opponent=bot&access=open&difficulty=hard';
  assert.equal(first.localStorage.getItem(`narduh-room-state:/room.html${reentrySearch}`), null);
  let resumedPayload;
  const resumed = controllerHarness({ localStorage: first.localStorage, roomSearch: reentrySearch,
    getGameState: async () => ({ state: remote, version: 10 }),
    putGameState: async (_code, payload) => {
      resumedPayload = payload;
      return { ok: true, version: 11 };
    } });
  init(resumed.controller);
  await new Promise(setImmediate);
  const actual = resumed.controller.getState();
  assert.equal(actual.history.length, remote.history.length);
  assert.deepEqual(JSON.parse(JSON.stringify(actual.points)), JSON.parse(JSON.stringify(remote.points)));
  assert.deepEqual(Array.from(actual.analysis.botMemory.decisions, row => row.id), [committed.id]);
  const retained = actual.analysis.botMemory.decisions[0];
  assert.equal(retained.source, 'engine');
  assert.equal(retained.color, 'dark');
  assert.equal(retained.experienceSize, frozen.size);
  assert.equal(retained.experienceFrozen, true);
  assert.equal(retained.execution.complete, true);
  assert.equal(retained.execution.selectedMatchesExecuted, true);
  assert.equal(retained.execution.fallback, false);
  assert.equal(retained.execution.substituted, false);
  assert.equal(retained.selected.features.experienceChangedDecision, 0);
  assert.equal(actual.analysis.botMemory.telemetryRestore.trustedEvidence, false);
  assert.equal(await resumed.controller.__restoreSafetyTest.publishBotAnalysisState(), true);
  assert.deepEqual(Array.from(resumedPayload.analysis.botMemory.decisions), [],
    'the verified restore does not publish its telemetry to live rooms');
});

test('telemetry from another game, history branch or frozen policy cannot attach to a restored server board', async () => {
  for (const change of [local => { local.startedAt = 999; },
    local => { local.history[0].sha256 = 'b'.repeat(64); },
    local => { local.analysis.botMemory.experienceLoad.fingerprint = 'other'; },
    local => { local.history.unshift({ roll: '3:4', color: 'white', sha256: 'c'.repeat(64) }); },
    (_local, remote) => { remote.analysis.botMemory.decisions = [{ id: 'authoritative-server-ledger' }]; }]) {
    const storage = memoryStorage();
    let remote;
    const harness = controllerHarness({ localStorage: storage, getGameState: async () => ({ state: remote, version: 9 }) });
    remote = harness.window.NarduGame.initialState('long');
    Object.assign(remote, { mode: 'bot', botDifficulty: 'hard', roomCode: 'SAFE-BOT', startedAt: 1000,
      history: [{ roll: '1:2', color: 'dark', sha256: 'a'.repeat(64) }],
      analysis: { botMemory: { engineVersion: 'long-analytic-v35',
        experienceLoad: { fingerprint: 'same' }, decisions: [] } } });
    const local = JSON.parse(JSON.stringify(remote));
    local.analysis.botMemory.decisions = [{ id: 'must-not-attach', color: 'dark', source: 'engine',
      engineVersion: 'long-analytic-v35', execution: { complete: true } }];
    change(local, remote);
    storage.setItem(SNAPSHOT_KEY, JSON.stringify({ v: 1, at: Date.now(), signature: `/room.html${ROOM_SEARCH}`,
      mode: 'bot', playerColor: 'white', roomCode: 'SAFE-BOT', state: local }));
    init(harness.controller);
    await new Promise(setImmediate);
    const actual = harness.controller.getState().analysis.botMemory.decisions;
    assert.equal(actual.length, remote.analysis.botMemory.decisions.length);
    assert.equal(actual.map(row => row.id).join(','), remote.analysis.botMemory.decisions.map(row => row.id).join(','));
  }
});

test('a lost protected-roll write acknowledgement keeps matched native bot decisions on recovery', async () => {
  const harness = controllerHarness();
  init(harness.controller);
  await new Promise(setImmediate);
  const { window } = harness;
  const state = harness.controller.getState();
  const gameId = 'game-fixture';
  const proof = { protocol: 'system-csprng-v1', request: { id: 'committed-roll' },
    dice: [6, 1], sha256: 'a'.repeat(64) };
  const priorRollHash = 'b'.repeat(64);
  Object.assign(state, { phase: 'move', turn: 'white', dice: [6, 1], rolled: [6, 1],
    history: [{ color: 'white', roll: '6:1', sha256: proof.sha256, fairDiceProof: proof },
      { color: 'dark', from: 12, to: 9, die: 3 }, { color: 'dark', roll: '3:1', sha256: priorRollHash }],
    analysis: { botMemory: { engineVersion: 'long-analytic-v35', experienceLoad: { fingerprint: 'same' },
      decisions: [{ id: 'retained-after-recovery', color: 'dark', source: 'engine', engineVersion: 'long-analytic-v35',
        execution: { complete: true, historyAnchor: { eventCount: 2, rollHash: priorRollHash },
          executed: { moves: [{ from: 12, to: 9, die: 3 }] } } }] } },
  });
  const server = JSON.parse(JSON.stringify(state));
  server.analysis.botMemory.decisions = [];
  server.points[12].count = 14;
  window.NARDU_ENV = { fairDicePublicKey: 'c'.repeat(64) };
  window.NarduFairDice = { verifyProof: async (restored, { context }) => {
    assert.equal(restored.request.id, proof.request.id);
    assert.equal(context.gameId, gameId);
    return { reservationVerified: true, commitmentVerified: true };
  } };
  window.NarduRooms.fairDicePolicy = async () => ({ required: true, gameId, protocol: proof.protocol });
  window.NarduRooms.getGameState = async () => ({ state: server, version: 9 });
  window.NarduRooms.putGameState = async () => { throw Object.assign(new Error('Lost ACK'), { status: 503 }); };

  const controls = harness.controller.__restoreSafetyTest;
  assert.equal(await controls.publishBotAnalysisState(), false);
  assert.equal(controls.fairDiceError(), '');
  const restored = harness.controller.getState();
  assert.equal(restored.points[12].count, 14, 'the accepted server board remains authoritative');
  assert.equal(restored.history[0].fairDiceProof.request.id, proof.request.id);
  assert.deepEqual(Array.from(restored.analysis.botMemory.decisions, row => row.id), ['retained-after-recovery']);
});

const SHORT_SEARCH = ROOM_SEARCH.replace('variant=long', 'variant=short');
const SHORT_KEY = `narduh-room-state:/room.html${SHORT_SEARCH}`;

// Build this position through normal rules, including a hit, a blocked turn
// on the bar and a double. Keep the compact server copy separate from storage.
let shortFixture;
async function shortRoomFixture() {
  if (shortFixture) return structuredClone(shortFixture);
  let remote;
  const first = controllerHarness({
    roomSearch: SHORT_SEARCH,
    putGameState: async (_code, payload) => {
      remote = payload;
      return { ok: true, version: 5 };
    },
  });
  const { engine } = require('../scripts/simulate-short-bot-regression').loadRuntime();
  first.window.NarduShortBotEngine = engine;
  first.context.NarduBot = { plan: state => engine.plan(state) };
  init(first.controller, 'short');
  await new Promise(setImmediate);
  const state = first.controller.getState();
  const game = first.window.NarduGame;
  const controls = first.controller.__restoreSafetyTest;
  game.decideOpeningRoll(state, { die: 1 }, { die: 2 });
  Object.assign(state.history[0], { openingMove: true, sha256: 'a'.repeat(64) });
  assert.equal(first.window.NarduOpeningTurn.start(state, game), true);
  function play(moves) {
    for (const { from, die } of moves) {
      assert.equal(game.applyMove(state, from, die, { autoEnd: false }), true);
    }
    assert.equal(game.hasAnyMoves(state), false);
    game.endTurn(state);
  }
  function roll(a, b) {
    game.applyRoll(state, a === b ? [a, a, a, a] : [a, b]);
    state.history.unshift({ color: state.turn, roll: `${a}:${b}`, at: new Date().toISOString(),
      sha256: String(state.history.length).padStart(64, '0') });
  }
  play(controls.safeBotPlan());
  roll(4, 2);
  play([{ from: 6, die: 4 }, { from: 8, die: 2 }]);
  assert.equal(state.bar.dark, 1);
  roll(6, 6);
  play([]);
  roll(3, 1);
  play([{ from: 8, die: 3 }, { from: 6, die: 1 }]);
  roll(3, 3);
  play(controls.safeBotPlan());
  assert.equal(controls.persistRoomSnapshot(), true);
  assert.equal(await controls.publishBotAnalysisState(), true);
  const snapshot = JSON.parse(first.localStorage.getItem(SHORT_KEY));
  assert.equal(snapshot.state.analysis.botMemory.decisions.length, 2);
  assert.equal(remote.analysis.botMemory.decisions.length, 0);
  shortFixture = { snapshot, remote };
  return structuredClone(shortFixture);
}

async function resumeShortRoom({ snapshot, remote, roomSearch = SHORT_SEARCH, finishRoomGame }) {
  const localStorage = memoryStorage();
  if (snapshot) localStorage.setItem(SHORT_KEY, JSON.stringify(snapshot));
  const harness = controllerHarness({ localStorage, roomSearch, finishRoomGame,
    getGameState: async () => ({ state: remote, version: 5 }) });
  for (const file of ['short-bot-engine.js', 'strong-bot.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), harness.context, { filename: file });
  }
  init(harness.controller, 'short');
  await new Promise(setImmediate);
  return harness;
}

function resignShortRoom(controller) {
  const state = controller.getState();
  Object.assign(state, { phase: 'over', winner: 'dark', finishedAt: Date.now() });
  state.history.unshift({ resign: true, color: 'white', winnerColor: 'dark', at: new Date().toISOString() });
}

test('short hard reload and lobby re-entry retain matching decisions without overwriting server history', async () => {
  const { snapshot, remote } = await shortRoomFixture();
  const local = snapshot.state;
  const decisions = local.analysis.botMemory.decisions;
  local.analysis.botMemory.coverage = { complete: true, recordedBotDecisions: 999 };
  delete decisions[0].rollEventCount; // Already-open games predate turn anchors.
  for (const roomSearch of [SHORT_SEARCH, SHORT_SEARCH + '&color=white&opponent=bot']) {
    const { controller, localStorage } = await resumeShortRoom({ snapshot, remote, roomSearch });
    const state = controller.getState();
    const memory = state.analysis.botMemory;
    assert.deepEqual(Array.from(memory.decisions, d => d.id), decisions.map(d => d.id));
    assert.deepEqual(JSON.parse(JSON.stringify(state.history)), JSON.parse(JSON.stringify(remote.history)));
    assert.equal(memory.coverage, undefined);
    assert.equal(memory.telemetryRestore.trustedEvidence, false);
    const saved = JSON.parse(localStorage.getItem(`narduh-room-state:/room.html${roomSearch}`));
    assert.equal(saved.state.analysis.botMemory.decisions.length, 2);
    assert.equal(remote.analysis.botMemory.decisions.length, 0);
  }
});

test('short hard rejects decisions for another room, round, roll or played action', async () => {
  const { snapshot, remote } = await shortRoomFixture();
  for (const change of [
    local => { local.roomCode = 'ELSE-WHER'; },
    local => { local.startedAt--; },
    local => { local.analysis.botMemory.engineVersion = 42; },
    local => { local.analysis.botMemory.decisions[0].rollEventCount = 99; },
    local => { local.history.find(h => h.opening).sha256 = 'f'.repeat(64); },
    local => { local.analysis.botMemory.decisions[0].selected.moves[0].from = 9; },
    local => { local.analysis.botMemory.decisions[0].position.points[1].count = 9; },
  ]) {
    const candidate = structuredClone(snapshot);
    change(candidate.state);
    candidate.roomCode = candidate.state.roomCode;
    const { controller } = await resumeShortRoom({ snapshot: candidate, remote });
    const memory = controller.getState().analysis.botMemory;
    assert.equal(memory.decisions.some(d => d.id === snapshot.state.analysis.botMemory.decisions[0].id), false,
      change.toString());
  }
});

test('short hard rebuilds only missing played turns from opening, pass and double without inventing analysis', async () => {
  const { snapshot, remote } = await shortRoomFixture();
  const originals = snapshot.state.analysis.botMemory.decisions;
  for (const retained of [0, 1]) {
    let written;
    const { controller } = await resumeShortRoom({ remote, finishRoomGame: async (_code, final, _version, training) => {
      written = { final, training };
      return { ok: true, version: 6, trainingArchived: true };
    } });
    const state = controller.getState();
    state.analysis.botMemory.decisions = originals.slice(2 - retained);
    resignShortRoom(controller);
    const controls = controller.__restoreSafetyTest;
    controls.onGameOver();
    assert.equal(await controls.waitForFinishedBotPersistence(), true);
    assert.ok(written.training);
    assert.equal(written.final.analysis.botMemory.decisions.length, 0);
    const { decisions, coverage } = written.training.analysis.botMemory;
    assert.equal(coverage.expectedBotDecisions, 2);
    assert.equal(coverage.recordedBotDecisions, retained);
    assert.equal(coverage.recoveredBotDecisions, 2 - retained);
    assert.equal(coverage.complete, true);
    assert.equal(decisions.length, 2);
    for (const [i, d] of decisions.entries()) {
      assert.deepEqual(d.position, originals[i].position);
      assert.deepEqual(d.dice, originals[i].dice);
      assert.deepEqual(d.selected.moves, originals[i].selected.moves);
      if (i < 2 - retained) {
        assert.equal(d.source, 'history-recovery');
        assert.equal(d.engine, undefined);
        assert.equal(d.selected.score, undefined);
      } else {
        assert.equal(d.id, originals[i].id);
        assert.deepEqual(d.engine, originals[i].engine);
      }
    }
    controls.finalizeBotMemory();
    assert.equal(state.analysis.botMemory.decisions.length, 2);
    assert.equal(state.analysis.botMemory.coverage.recoveredBotDecisions, 2 - retained);
  }
});

test('short hard never declares incomplete history or a different final board fully covered', async () => {
  const { remote } = await shortRoomFixture();
  for (const damage of [
    state => { state.history.shift(); },
    state => { state.history[0].to = 23; },
    state => { state.points[1].count += 1; },
  ]) {
    const { controller } = await resumeShortRoom({ remote });
    const state = controller.getState();
    damage(state);
    resignShortRoom(controller);
    controller.__restoreSafetyTest.finalizeBotMemory();
    assert.equal(state.analysis.botMemory.coverage.complete, false, damage.toString());
  }
});

test('short hard keeps committed decisions when an uncertain roll write is confirmed on the server', async () => {
  const { snapshot, remote } = await shortRoomFixture();
  const { controller, window } = await resumeShortRoom({ remote });
  const expected = snapshot.state.analysis.botMemory.decisions;
  controller.getState().analysis.botMemory.decisions = expected;
  const proof = { protocol: 'system-csprng-v1', request: { id: 'confirmed' }, dice: [4, 3], sha256: 'b'.repeat(64) };
  window.NarduGame.applyRoll(remote, proof.dice);
  remote.history.unshift({ color: 'white', roll: '4:3', sha256: proof.sha256, fairDiceProof: proof });
  window.NARDU_ENV = { fairDicePublicKey: 'c'.repeat(64) };
  window.NarduFairDice = { verifyProof: async () => ({ reservationVerified: true, commitmentVerified: true }) };
  window.NarduRooms.fairDicePolicy = async () => ({ required: true, gameId: 'short-game', protocol: proof.protocol });
  window.NarduRooms.getGameState = async () => ({ state: remote, version: 6 });
  window.NarduRooms.putGameState = async () => { throw Object.assign(new Error('Lost ACK'), { status: 503 }); };

  const controls = controller.__restoreSafetyTest;
  assert.equal(await controls.publishBotAnalysisState(), false);
  assert.equal(controls.fairDiceError(), '');
  const state = controller.getState();
  assert.equal(state.history[0].fairDiceProof.request.id, 'confirmed');
  assert.deepEqual(Array.from(state.analysis.botMemory.decisions, d => d.id), expected.map(d => d.id));
});

// Rolling 2:3 on both sides creates a cycle of hits. Change dice to break
// the cycle, then play to a real terminal position without any local ledger.
async function finishShortRace(playerColor, cycleEnd) {
  const { controller, context, window } = controllerHarness({ roomSearch: SHORT_SEARCH + '&color=' + playerColor });
  for (const file of ['short-bot-engine.js', 'strong-bot.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  }
  init(controller, 'short');
  await new Promise(setImmediate);
  const state = controller.getState();
  const game = window.NarduGame;
  game.decideOpeningRoll(state, { die: 6 }, { die: 5 });
  state.history[0].openingMove = true;
  window.NarduOpeningTurn.start(state, game);
  const positions = { white: [], dark: [] };
  for (let ply = 0; !state.winner && ply < cycleEnd + 100; ply++) {
    if (ply) {
      const dice = ply < cycleEnd ? [2, 3] : state.turn === 'white' ? [6, 5] : [1, 2];
      game.applyRoll(state, dice);
      state.history.unshift({ color: state.turn, roll: dice.join(':') });
    }
    const moves = game.bestMoveSequences(state, state.turn)[0] || [];
    if (moves.length) positions[state.turn].push(JSON.stringify([state.points, state.bar, state.off, state.dice]));
    for (const { from, die } of moves) assert.equal(game.applyMove(state, from, die, { autoEnd: false }), true);
    if (!state.winner) game.endTurn(state);
  }
  assert.equal(state.winner, 'white');
  assert.equal(state.off.white, 15);
  controller.__restoreSafetyTest.finalizeBotMemory();
  return { ...state.analysis.botMemory, positions };
}

test('short hard counts equal positions on separate rolls, white bear-off and the archive limit', async () => {
  for (const cycleEnd of [80, 400]) {
    const { decisions, coverage, positions: { white } } = await finishShortRace('dark', cycleEnd);
    assert.ok(new Set(white).size < white.length);
    assert.equal(coverage.expectedBotDecisions, white.length);
    assert.equal(coverage.recordedBotDecisions, 0);
    assert.equal(coverage.recoveredBotDecisions, decisions.length);
    assert.equal(new Set(decisions.map(d => d.id)).size, decisions.length);
    assert.ok(decisions.every(d => d.color === 'white'));
    if (cycleEnd === 80) {
      assert.equal(coverage.complete, true);
      assert.equal(decisions.length, white.length);
      assert.equal(decisions.at(-1).selected.moves.at(-1).to, 0);
    } else {
      assert.ok(decisions.length < white.length);
      assert.equal(coverage.complete, false);
    }
  }
});

test('short hard loss archives the winning opponent separately from recovered bot decisions', async () => {
  const { decisions, coverage, positions } = await finishShortRace('white', 80);
  const bot = decisions.filter(d => d.actor === 'bot');
  const opponent = decisions.filter(d => d.actor === 'opponent');
  assert.equal(coverage.complete, true);
  assert.equal(coverage.expectedBotDecisions, positions.dark.length);
  assert.equal(coverage.recordedBotDecisions, 0);
  assert.equal(coverage.recoveredBotDecisions, positions.dark.length);
  assert.equal(bot.length, positions.dark.length);
  assert.equal(opponent.length, positions.white.length);
  assert.ok(bot.every(d => d.color === 'dark' && d.source === 'history-recovery'));
  assert.ok(opponent.every(d => d.color === 'white'));
});
