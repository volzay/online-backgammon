'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { rules } = require('../lib/fair-dice-rules.js');

const controller = fs.readFileSync(path.join(__dirname, '..', 'game-controller.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const PROOF_ID = '14509c37-a2bf-4b2c-80c8-e72b2234c30b';
const proof = {
  protocol: 'drand-quicknet-v1', request: { id: PROOF_ID }, dice: [6, 1],
  sha256: 'a'.repeat(64), sha256Input: 'canonical-independent-beacon', rerolls: 0,
};

function extractFunction(signature) {
  const start = controller.indexOf(signature);
  assert.notEqual(start, -1, `Production ${signature} must exist`);
  // shaDiceRoll destructures its argument; the first brace is not its body.
  let parameterDepth = 0;
  let parameterEnd = -1;
  for (let index = controller.indexOf('(', start); index < controller.length; index += 1) {
    if (controller[index] === '(') parameterDepth += 1;
    if (controller[index] === ')') parameterDepth -= 1;
    if (parameterDepth === 0) { parameterEnd = index; break; }
  }
  assert.notEqual(parameterEnd, -1, `Production ${signature} parameter list must close`);
  const bodyStart = controller.indexOf('{', parameterEnd + 1);
  let depth = 0;
  for (let index = bodyStart; index < controller.length; index += 1) {
    if (controller[index] === '{') depth += 1;
    if (controller[index] === '}') depth -= 1;
    if (depth === 0) return controller.slice(start, index + 1);
  }
  throw new Error(`Cannot extract ${signature}`);
}

const sources = [
  'function compactRollText(', 'function expandRollValues(', 'function boardDiceFaces(',
  'function visualAnimationWithDeadline(',
  'async function waitForDiceRetry(', 'function renderRollButton(', 'function rollFromButton(',
  'async function shaDiceRoll(', 'async function verifyRestoredFairDiceState(', 'async function handleFairDiceFailure(',
  'function ensureAutoProgress(', 'async function openingRoll(', 'async function autoRoll(',
].map(extractFunction).join('\n');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, failed) => { resolve = ok; reject = failed; });
  return { promise, resolve, reject };
}

async function flush() {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
}

function rig(method, { mode = 'bot', persistProof = () => true, persistCheckpoint = () => true } = {}) {
  const state = Object.assign(clone(rules.initialState('long')), {
    mode, roomCode: 'TEST-ROOM', startedAt: 1789689600000,
    analysis: mode === 'bot' ? { playerColor: 'white' } : undefined,
  });
  if (method === 'autoRoll') {
    rules.decideOpeningRoll(state, { id: 'white', color: 'white', die: 6 }, { id: 'dark', color: 'dark', die: 1 });
    rules.startOpeningTurn(state);
  }
  const authoritative = clone(state);
  const requested = deferred();
  const calls = [];
  const layer = { dataset: {} };
  const legacy = name => () => { calls.push(name); throw new Error('Protected rolls must not enter a legacy RNG path'); };
  const math = Object.create(Math);
  math.random = legacy('legacy-random');
  const context = {
    state, mode, practiceMode: false, remoteCode: 'TEST-ROOM', playerColor: 'white', opponentName: 'Bot',
    botAnalysisStartupGeneration: 1, botAnalysisRestorePending: false, roomSettingsPending: false, spectatorMode: false,
    waitingForLongBotExperience: () => false,
    isRolling: false, isAnimating: false, isChainingMove: false,
    fairDiceError: '', remoteResignation: null, fairDiceInFlight: false, undoStack: [],
    botAnalysisVersion: 1, remoteVersion: 1, Date, Math: math, URL,
    location: { href: 'https://volzay.github.io/online-backgammon/room.html' },
    console: { warn: () => calls.push('warning') }, setTimeout, clearTimeout,
    window: {
      setTimeout,
      NarduApp: { getUser: () => ({ name: 'Owner' }) },
      NarduRooms: {
        fairDicePolicy: async () => ({ required: true }),
        requestFairDice: (code, request) => { calls.push(['request', code, clone(request)]); return requested.promise; },
        getGameState: async () => { calls.push('restore'); return { state: clone(authoritative), version: 2 }; },
      },
    },
    lang: () => 'ru', sideName: color => color, localizedName: name => name,
    isRemoteHost: () => true, isMyTurn: () => true,
    normalizeRestoredState: source => clone(source),
    restoreBotTelemetry: source => source,
    cancelBotTurnActivity: () => calls.push('cancel-bot'),
    render: ({ diceTransition } = {}) => calls.push(diceTransition ? 'render-dice-transition' : 'render'),
    scheduleOpeningRoll: () => calls.push('progress-opening'),
    scheduleOpeningTurnRoll: () => calls.push('progress-opening-result'),
    scheduleAutoRoll: () => calls.push('progress-roll'),
    maybeScheduleAutoEndTurn: () => calls.push('progress-move'),
    schedule: () => calls.push('progress-bot'), playBotTurn: () => {},
    NarduSound: { prime: () => {}, dice: () => calls.push('dice-sound') },
    NarduGame: {
      decideOpeningRoll: (...args) => { calls.push('apply-opening'); return rules.decideOpeningRoll(...args); },
      applyRoll: (...args) => { calls.push('apply-roll'); return rules.applyRoll(...args); },
      hasAnyMoves: source => rules.hasAnyMoves(source),
    },
    publishRemoteState: async () => {
      const hasProof = context.state.history.some(event => event.fairDiceProof?.request?.id === PROOF_ID);
      calls.push(hasProof ? 'persist-proof' : 'persist-checkpoint');
      return hasProof ? persistProof(context) : persistCheckpoint(context);
    },
    document: { getElementById: id => id === 'board-dice-layer' ? layer : null },
    NarduBoardEngine: {
      animateOpeningRoll: async () => calls.push('animate-opening'),
      animateDiceRoll: async () => calls.push('animate-roll'),
    },
    trayRollAnimation: async () => calls.push('animate-tray'),
    finishOpeningRollAnimation: () => { context.isRolling = false; calls.push('finish-animation'); },
    finishTurnRollAnimation: () => { context.isRolling = false; calls.push('finish-animation'); },
    DICE_VISUAL_TIMEOUT_MS: 1600,
    randomHex: legacy('legacy-seed'), sha256Hex: legacy('legacy-hash'),
    diceValuesFromHash: legacy('legacy-dice'),
  };
  Object.assign(context, { cubeBusy: false, cubeRollChoiceRequired: () => false });
  vm.createContext(context);
  vm.runInContext(sources, context, { filename: 'game-controller.js extracted live dice functions' });
  return { context, calls, layer, authoritative, requested, run: () => context[method]() };
}

function count(calls, name) { return calls.filter(call => call === name || call?.[0] === name).length; }

function assertNoLegacy(calls) {
  assert.equal(calls.some(call => typeof call === 'string' && call.startsWith('legacy-')), false);
}

function applyAlreadyCommitted(rigged, method) {
  const state = rigged.context.state;
  if (method === 'openingRoll') {
    rules.decideOpeningRoll(state, { id: 'white', color: 'white', die: 6 }, { id: 'dark', color: 'dark', die: 1 });
    state.history[0].fairDiceProof = clone(proof);
    state.openingRoll.fairDiceProof = clone(proof);
  } else {
    rules.applyRoll(state, proof.dice.slice());
    state.history.unshift({ color: 'white', roll: '6:1', fairDiceProof: clone(proof), openingMove: true });
  }
}

test('known protected policy is not refreshed twice, while its checkpoint remains awaited before reservation', async () => {
  const r = rig('autoRoll');
  const policies = [];
  const saved = deferred();
  r.context.window.NarduRooms.fairDicePolicy = async (code, options) => { policies.push({ code, options }); return { required: true }; };
  r.context.publishRemoteState = () => saved.promise;
  const running = r.context.shaDiceRoll({ label: 'turn', color: 'white' });
  await flush();
  assert.equal(policies.length, 1);
  assert.equal(policies[0].options, undefined);
  assert.equal(count(r.calls, 'request'), 0);
  saved.resolve(true);
  await flush();
  assert.equal(count(r.calls, 'request'), 1);
  r.requested.resolve(clone(proof));
  await running;
  assertNoLegacy(r.calls);
});

test('a cached legacy policy is refreshed before dice generation and activation cannot select local RNG', async () => {
  const r = rig('autoRoll');
  const policies = [];
  r.context.window.NarduRooms.fairDicePolicy = async (code, options) => {
    policies.push({ code, options });
    return { required: options?.refresh === true };
  };
  const running = r.context.shaDiceRoll({ label: 'turn', color: 'white' });
  await flush();
  assert.equal(policies.length, 2);
  assert.equal(policies[1].options.refresh, true);
  assert.equal(count(r.calls, 'request'), 1);
  r.requested.resolve(clone(proof));
  await running;
  assertNoLegacy(r.calls);
});

test('a failed policy refresh never downgrades into legacy dice generation', async () => {
  const r = rig('autoRoll');
  r.context.window.NarduRooms.fairDicePolicy = async (code, options) => {
    if (options?.refresh) throw new Error('metadata unavailable');
    return { required: false };
  };
  await assert.rejects(r.context.shaDiceRoll({ label: 'turn', color: 'white' }), /metadata unavailable/);
  assert.equal(count(r.calls, 'request'), 0);
  assertNoLegacy(r.calls);
});

for (const trigger of ['timer', 'button', 'online']) for (const rematch of [false, true]) {
  test(`retry via ${trigger}: ${rematch ? 'discard the old operation after a rematch' : 'resume the same roll once'}`, async () => {
    const r = rig('autoRoll');
    const c = r.context;
    const label = {};
    const button = { querySelector: () => label };
    const timers = new Map(), online = new Set();
    Object.assign(c, { retryDiceNow: null, tr: key => key, canManualRoll: () => false,
      manualRollMode: () => false, clearTimeout: id => timers.delete(id) });
    Object.assign(c.window, {
      setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
      clearTimeout: c.clearTimeout,
      addEventListener(event, fn) { if (event === 'online') online.add(fn); },
      removeEventListener(event, fn) { if (event === 'online') online.delete(fn); },
    });
    c.document.getElementById = id => id === 'roll-btn' ? button : id === 'board-dice-layer' ? r.layer : null;
    c.render = () => c.renderRollButton();
    c.window.NarduRooms.requestFairDice = async (code, request, options) => {
      r.calls.push('request');
      if (!await options.waitForRetry(15000)) throw new Error('Superseded roll');
      r.calls.push('resumed');
      return clone(proof);
    };
    const running = r.run();
    await flush();
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, false);
    assert.equal(label.textContent, 'retry_settings');
    assert.deepEqual([...timers.values()], [15000]);
    assert.equal(online.size, 1);
    const [timer] = timers.keys(), [connected] = online;
    if (rematch) {
      c.botAnalysisStartupGeneration++;
      c.state = { ...clone(r.authoritative), startedAt: c.state.startedAt + 1 };
    }
    const before = clone(c.state);
    if (trigger === 'button') c.rollFromButton();
    else if (trigger === 'timer') timer();
    else connected();
    assert.equal(c.retryDiceNow, null);
    assert.equal(timers.size, 0);
    assert.equal(online.size, 0);
    // Both events may already be queued when the first one wins.
    timer();
    connected();
    await running;
    await flush();
    assert.equal(count(r.calls, 'request'), 1);
    assert.equal(count(r.calls, 'restore'), 0);
    for (const call of ['resumed', 'apply-roll', 'persist-proof', 'dice-sound', 'animate-roll']) {
      assert.equal(count(r.calls, call), rematch ? 0 : 1, call);
    }
    if (rematch) assert.deepEqual(clone(c.state), before);
    else assert.equal(button.hidden, true);
    assert.equal(c.fairDiceError, '');
    assertNoLegacy(r.calls);
  });
}

test('opening dice wait until the server can freeze the experience for this round', async () => {
  const r = rig('openingRoll');
  r.context.waitingForLongBotExperience = () => true;
  await r.context.openingRoll();
  assert.equal(count(r.calls, 'request'), 0);
  assert.equal(count(r.calls, 'dice-sound'), 0);
  assert.equal(r.context.state.phase, 'opening');
});

test('healthy roll and bot scheduling use short fixed pauses independent of archived game length', () => {
  const source = ['function scheduleAutoRoll(', 'function scheduleOpeningRoll(',
    'function scheduleBotTurn(', 'function ensureAutoProgress(', 'function finishTurnRollAnimation('].map(extractFunction).join('\n');
  for (const historyLength of [0, 1200]) {
    const scheduled = [];
    const context = { state: { phase: 'roll', turn: 'dark', history: Array(historyLength).fill({}) },
      mode: 'bot', variant: 'long', botDifficulty: 'hard', practiceMode: false, botAnalysisRestorePending: false, fairDiceError: '', botPlannerError: '', remoteResignation: null,
      waitingForLongBotExperience: () => false, roomSettingsPending: false, manualRollMode: () => false,
      isRolling: false, isAnimating: false, isChainingMove: false, autoRollTimer: null,
      isMyTurn: () => false, isRemoteHost: () => true, render() {}, onGameOver() {},
      autoRoll() {}, openingRoll() {}, playBotTurn() {}, maybeScheduleAutoEndTurn() {},
      botTurnTimer: null, botTurnScheduledAt: 0,
      scheduleOpeningTurnRoll() {}, persistRoomSnapshot() {}, console,
      schedule(callback, ms) { scheduled.push({ callback, ms }); return scheduled.length; } };
    Object.assign(context, { cubeBusy: false, cubeRollChoiceRequired: () => false });
    vm.createContext(context);
    vm.runInContext(source, context);
    context.ensureAutoProgress();
    assert.equal(scheduled.at(-1).ms, 200);
    context.autoRollTimer = null;
    context.state.phase = 'opening';
    context.scheduleOpeningRoll();
    assert.equal(scheduled.at(-1).ms, 200);
    context.autoRollTimer = null;
    context.state.phase = 'move';
    context.ensureAutoProgress();
    assert.equal(scheduled.at(-1).ms, 200);
    scheduled.at(-1).callback();
    context.ensureAutoProgress(0);
    assert.equal(scheduled.at(-1).ms, 120, 'explicit urgent resume still has a safe minimum');
    scheduled.at(-1).callback();
    context.finishTurnRollAnimation('dark');
    assert.equal(scheduled.at(-1).ms, 180, 'bot starts only after completed dice animation');
    scheduled.at(-1).callback();
    context.variant = 'short';
    context.finishTurnRollAnimation('dark');
    assert.equal(scheduled.at(-1).ms, 180, 'short and long bots wait equally after the dice settle');
    scheduled.at(-1).callback();
    const before = scheduled.length;
    for (const blocked of ['isRolling', 'isAnimating', 'isChainingMove', 'botAnalysisRestorePending']) {
      context[blocked] = true;
      context.ensureAutoProgress();
      context[blocked] = false;
    }
    context.fairDiceError = 'paused protected proof';
    context.ensureAutoProgress();
    assert.equal(scheduled.length, before);
  }
});

test('bot player auto-end keeps a brief undo opportunity inside the 1.5 second roll budget', () => {
  const scheduled = [];
  const context = { state: { phase: 'move', dice: [] }, autoEndTimer: null,
    mode: 'bot', practiceMode: false, isMyTurn: () => true, clearTimeout() {},
    spectatorMode: false, turnConfirmation: false, isRolling: false, isAnimating: false, isChainingMove: false,
    roomSettingsPending: false, remoteResignation: null, fairDiceError: '',
    PLAYER_AUTO_END_UNDO_MS: 550,
    NarduGame: { hasAnyMoves: () => false },
    schedule(callback, ms) { scheduled.push(ms); return scheduled.length; }, endTurnUser() {} };
  Object.assign(context, { cubeBusy: false, cubeRollChoiceRequired: () => false });
  vm.createContext(context);
  vm.runInContext(extractFunction('function turnCompletion('), context);
  vm.runInContext(extractFunction('function maybeScheduleAutoEndTurn('), context);
  context.maybeScheduleAutoEndTurn();
  assert.equal(scheduled.at(-1), 550);
  assert.ok(scheduled.at(-1) < 1500);
});

test('live bot checkpoints retain the proof journal but exclude heavyweight training decisions', () => {
  const nativeJson = JSON;
  let serializedHeavyArchive = false;
  const guardedJson = {
    parse: nativeJson.parse,
    stringify(value, ...args) {
      if (Array.isArray(value?.analysis?.botMemory?.decisions)
        && value.analysis.botMemory.decisions.length > 0) {
        serializedHeavyArchive = true;
        throw new Error('live checkpoint serialized the training archive');
      }
      return nativeJson.stringify(value, ...args);
    },
  };
  const context = {
    state: {
      phase: 'roll', variant: 'long', history: [{ fairDiceProof: { request: { id: 'proof-1' } } }],
      analysis: { botMemory: { decisions: [{ alternatives: Array(100).fill({ score: 1 }) }],
        replayExperience: { patterns: Array(100).fill({ value: 1 }) }, coverage: { complete: false } } },
    },
    mode: 'bot', variant: 'long', remoteCode: 'TEST-ROOM', botDifficulty: 'hard',
    opponentName: 'Сложный бот', playerColor: 'white', JSON: guardedJson, Date, window: {},
  };
  Object.assign(context, { cubeBusy: false, cubeRollChoiceRequired: () => false });
  vm.createContext(context);
  vm.runInContext([
    'function remoteStatePayload(', 'function stampBotAnalysisPayload(',
    'function botAnalysisPayload(', 'function botLiveStatePayload(',
  ].map(extractFunction).join('\n'), context);
  const payload = context.botLiveStatePayload();
  assert.equal(serializedHeavyArchive, false, 'large decisions are removed before JSON cloning');
  assert.equal(payload.history.length, 1, 'fair-dice evidence remains authoritative');
  assert.deepEqual(JSON.parse(JSON.stringify(payload.analysis.botMemory.decisions)), []);
  assert.equal(Object.hasOwn(payload.analysis.botMemory, 'replayExperience'), false);
  assert.equal(context.state.analysis.botMemory.decisions.length, 1, 'local training evidence is untouched');
  assert.ok(JSON.stringify(payload).length < JSON.stringify(context.state).length / 2);
});

test('last bot-room checker to protected dice animation stays inside the 1.5 second budget', async () => {
  const undoMs = Number(controller.match(/PLAYER_AUTO_END_UNDO_MS = (\d+)/)?.[1]);
  const nextRollMs = Number(controller.match(/NEXT_ROLL_DELAY_MS = (\d+)/)?.[1]);
  let elapsed = undoMs + nextRollMs;
  let animationStartedAt = null;
  const r = rig('autoRoll');
  r.context.publishRemoteState = async () => {
    elapsed += 240; // conservative state checkpoint/receipt persistence budget
    return true;
  };
  r.context.window.NarduRooms.requestFairDice = async () => {
    elapsed += 280; // reservation + browser contribution + signed proof
    return clone({ ...proof, protocol: 'system-csprng-v1' });
  };
  r.context.NarduBoardEngine.animateDiceRoll = async () => {
    animationStartedAt = elapsed;
    r.calls.push('animate-roll');
  };
  await r.run();
  await flush();
  assert.equal(animationStartedAt, 1330);
  assert.ok(animationStartedAt <= 1500);
  assert.equal(count(r.calls, 'animate-roll'), 1);
});

test('a stalled dice animation continues the same saved roll without requesting another roll', async () => {
  const r = rig('autoRoll');
  let deadline = null;
  r.context.window.setTimeout = (callback, ms) => {
    deadline = { callback, ms };
    return 1;
  };
  r.context.NarduBoardEngine.animateDiceRoll = () => new Promise(() => {});

  const running = r.run();
  await flush();
  assert.equal(count(r.calls, 'request'), 1);
  r.requested.resolve(clone(proof));
  await running;
  await flush();

  assert.equal(r.context.isRolling, true);
  assert.equal(count(r.calls, 'finish-animation'), 0);
  assert.equal(r.context.state.history.filter(event => event.fairDiceProof?.request?.id === PROOF_ID).length, 1);
  assert.deepEqual(deadline && { ms: deadline.ms }, { ms: 1600 });

  deadline.callback();
  await flush();

  assert.equal(r.context.isRolling, false);
  assert.equal(count(r.calls, 'finish-animation'), 1);
  assert.equal(count(r.calls, 'dice-sound'), 1);
  assert.equal(count(r.calls, 'request'), 1, 'the already saved signed roll must not be requested again');
  assert.equal(r.context.state.history.filter(event => event.fairDiceProof?.request?.id === PROOF_ID).length, 1);
});

for (const method of ['openingRoll', 'autoRoll']) {
  const application = method === 'openingRoll' ? 'apply-opening' : 'apply-roll';
  const animation = method === 'openingRoll' ? 'animate-opening' : 'animate-roll';

  test(`${method}: confirmed dice skip full rendering until the visual transition`, async () => {
    const saved = deferred();
    const r = rig(method, { persistProof: () => saved.promise });
    const running = r.run();
    await flush();
    assert.equal(count(r.calls, 'render-dice-transition'), 1);
    assert.equal(count(r.calls, 'render'), 0);
    r.requested.resolve(clone(proof));
    await flush();
    assert.equal(count(r.calls, 'persist-proof'), 1);
    assert.equal(count(r.calls, animation), 0);
    saved.resolve(true);
    await running;
    await flush();
    assert.equal(count(r.calls, 'render-dice-transition'), 2);
    assert.equal(count(r.calls, 'render'), 0);
    assert.equal(count(r.calls, animation), 1);
    assert.equal(count(r.calls, 'finish-animation'), 1);
    assertNoLegacy(r.calls);
  });

  test(`${method}: an authoritative proof applied during the await is never applied twice`, async () => {
    const r = rig(method);
    const running = r.run();
    await flush();
    assert.equal(count(r.calls, 'request'), 1);
    assert.equal(r.context.fairDiceInFlight, true);
    applyAlreadyCommitted(r, method);
    r.requested.resolve(clone(proof));
    await running;
    await flush();
    assert.equal(count(r.calls, application), 0);
    assert.equal(count(r.calls, 'persist-proof'), 0);
    assert.equal(count(r.calls, animation), 0);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    assert.equal(r.context.state.history.filter(event => event.fairDiceProof?.request?.id === PROOF_ID).length, 1);
    assert.equal(r.context.isRolling, false);
    assert.equal(r.context.fairDiceInFlight, false);
    assert.equal(count(r.calls, method === 'openingRoll' ? 'progress-opening-result' : 'progress-move'), 1);
    assertNoLegacy(r.calls);
  });

  test(`${method}: a phase advanced during the await discards the stale callback`, async () => {
    const r = rig(method);
    const running = r.run();
    await flush();
    r.context.state.phase = method === 'openingRoll' ? 'opening-result' : 'move';
    const snapshot = clone(r.context.state);
    r.requested.resolve(clone(proof));
    await running;
    assert.deepEqual(clone(r.context.state), snapshot);
    assert.equal(count(r.calls, application), 0);
    assert.equal(count(r.calls, 'persist-proof'), 0);
    assert.equal(count(r.calls, animation), 0);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    assert.equal(r.context.isRolling, false);
    assertNoLegacy(r.calls);
  });

  test(`${method}: a new startedAt epoch cannot receive the old proof`, async () => {
    const r = rig(method);
    const running = r.run();
    await flush();
    r.context.state = clone(r.authoritative);
    r.context.state.startedAt += 10000;
    const snapshot = clone(r.context.state);
    r.requested.resolve(clone(proof));
    await running;
    assert.deepEqual(clone(r.context.state), snapshot);
    assert.equal(count(r.calls, application), 0);
    assert.equal(count(r.calls, animation), 0);
    assert.equal(r.context.isRolling, false);
    assertNoLegacy(r.calls);
  });

  test(`${method}: checkpoint and proof publication are awaited before dice sound and animation`, async () => {
    const checkpoint = deferred();
    const saved = deferred();
    const r = rig(method, { persistCheckpoint: () => checkpoint.promise, persistProof: () => saved.promise });
    const running = r.run();
    await flush();
    assert.equal(count(r.calls, 'persist-checkpoint'), 1);
    assert.equal(count(r.calls, 'request'), 0);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    checkpoint.resolve(true);
    await flush();
    assert.equal(count(r.calls, 'request'), 1);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    r.requested.resolve(clone(proof));
    await flush();
    assert.equal(count(r.calls, application), 1);
    assert.equal(count(r.calls, 'persist-proof'), 1);
    assert.equal(count(r.calls, animation), 0);
    assert.equal(count(r.calls, 'animate-tray'), 0);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    assert.equal(r.context.isRolling, true);
    saved.resolve(true);
    await running;
    await flush();
    assert.equal(count(r.calls, animation), 1);
    assert.equal(count(r.calls, 'animate-tray'), 1);
    assert.equal(count(r.calls, 'finish-animation'), 1);
    assert.equal(count(r.calls, 'dice-sound'), 1);
    assert.equal(r.layer.dataset.boardDiceCount, '2');
    assert.ok(r.calls.indexOf('persist-proof') < r.calls.indexOf('dice-sound'));
    assert.ok(r.calls.indexOf('dice-sound') < r.calls.indexOf(animation));
    assert.equal(r.context.state.history.filter(event => event.fairDiceProof?.request?.id === PROOF_ID).length, 1);
    assertNoLegacy(r.calls);
  });

  test(`${method}: a saved roll cannot play sound or animation after another room starts`, async () => {
    const saved = deferred();
    const r = rig(method, { persistProof: () => saved.promise });
    const running = r.run();
    await flush();
    r.requested.resolve(clone(proof));
    await flush();
    assert.equal(count(r.calls, 'persist-proof'), 1);

    const newGame = { ...r.authoritative, roomCode: 'NEW-ROOM', startedAt: r.authoritative.startedAt + 10000 };
    r.context.state = newGame;
    r.context.remoteCode = newGame.roomCode;
    r.context.botAnalysisStartupGeneration += 1;
    saved.resolve(true);
    await running;
    await flush();
    assert.equal(r.context.state, newGame);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    assert.equal(count(r.calls, animation), 0);
    assert.equal(count(r.calls, 'animate-tray'), 0);
  });

  test(`${method}: rejected protected persistence restores the authoritative board and stays paused`, async () => {
    const r = rig(method, { persistProof: () => false });
    const running = r.run();
    await flush();
    r.requested.resolve(clone(proof));
    await running;
    await flush();
    assert.equal(count(r.calls, application), 1);
    assert.equal(count(r.calls, 'request'), 1);
    assert.equal(count(r.calls, 'restore'), 1);
    assert.equal(count(r.calls, 'cancel-bot'), 1);
    assert.deepEqual(clone(r.context.state), r.authoritative);
    assert.match(r.context.fairDiceError, /этот же бросок сохранён/);
    assert.equal(r.context.isRolling, false);
    assert.equal(r.context.fairDiceInFlight, false);
    assert.equal(count(r.calls, animation), 0);
    assert.equal(count(r.calls, 'animate-tray'), 0);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    assert.equal(r.calls.some(call => typeof call === 'string' && call.startsWith('progress-')), false);
    assertNoLegacy(r.calls);
  });

  test(`${method}: unavailable beacon never falls through to local hash or RNG dice`, async () => {
    const r = rig(method);
    const running = r.run();
    await flush();
    r.requested.reject(new Error('Beacon unavailable'));
    await running;
    assert.equal(count(r.calls, application), 0);
    assert.equal(count(r.calls, 'request'), 1);
    assert.equal(count(r.calls, 'persist-proof'), 0);
    assert.equal(count(r.calls, animation), 0);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    assert.match(r.context.fairDiceError, /этот же бросок сохранён/);
    assert.equal(r.context.fairDiceInFlight, false);
    assertNoLegacy(r.calls);
  });

  test(`${method}: a protected remote publish failure is honored even without a boolean return`, async () => {
    const r = rig(method, { mode: 'remote', persistProof: async context => {
      await context.handleFairDiceFailure(new Error('Server rejected state'));
      return undefined;
    } });
    const running = r.run();
    await flush();
    r.requested.resolve(clone(proof));
    await running;
    assert.equal(count(r.calls, animation), 0);
    assert.equal(count(r.calls, 'dice-sound'), 0);
    assert.equal(r.context.isRolling, false);
    assert.match(r.context.fairDiceError, /этот же бросок сохранён/);
    assert.deepEqual(clone(r.context.state), r.authoritative);
    assertNoLegacy(r.calls);
  });
}

test('autoRoll: a turn advanced while waiting cannot receive the previous color dice', async () => {
  const r = rig('autoRoll');
  const running = r.run();
  await flush();
  r.context.state.turn = 'dark';
  const snapshot = clone(r.context.state);
  r.requested.resolve(clone(proof));
  await running;
  assert.deepEqual(clone(r.context.state), snapshot);
  assert.equal(count(r.calls, 'apply-roll'), 0);
  assert.equal(count(r.calls, 'persist-proof'), 0);
  assert.equal(count(r.calls, 'animate-roll'), 0);
  assert.equal(r.context.isRolling, false);
  assertNoLegacy(r.calls);
});

test('a refused bot checkpoint never proceeds to the client contribution', async () => {
  const r = rig('autoRoll', { persistCheckpoint: () => false });
  await assert.rejects(r.context.shaDiceRoll({ label: 'turn-roll', color: 'white' }), /paused/);
  assert.equal(count(r.calls, 'request'), 0);
  assertNoLegacy(r.calls);
});
