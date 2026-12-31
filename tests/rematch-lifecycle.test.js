const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");

function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    has(key) { return values.has(key); },
  };
}

// Policy reads have their own SELECT builder; they must not pollute the
// mutation/CAS filters exercised by these legacy-room regression tests.
function legacyRoomQuery(mutationBuilder, policyReads, code = "TEST-RM1", row = {
  id: "legacy-room", variant: "long", game_state: null, game_version: 0,
  status: "joined", fair_dice_required: false, fair_dice_game_id: null, fair_dice_protocol: null,
}) {
  const fullColumns = "id,game_state,game_version,status,fair_dice_required,fair_dice_game_id,fair_dice_protocol";
  const metadataColumns = "id,variant,game_version,status,fair_dice_required,fair_dice_game_id,fair_dice_protocol";
  return {
    update(value) { return mutationBuilder.update(value); },
    select(columns) {
      assert.ok(columns === fullColumns || columns === metadataColumns, `Unexpected room SELECT: ${columns}`);
      const filters = [];
      const policyBuilder = {
        eq(column, value) { filters.push([column, value]); return this; },
        neq(column, value) { filters.push([column, value]); return this; },
        async maybeSingle() {
          assert.deepEqual(filters, [["code", code], ["status", "closed"]]);
          policyReads.push({ columns, filters });
          // Prepare a schema-shaped mock row, not a runtime fallback to the
          // archive. Metadata reads must not return game_state or its journal.
          const prepared = { ...row, variant: row.variant ?? row.game_state?.variant };
          return { data: Object.fromEntries(columns.split(",").map(column => [column, prepared[column]])), error: null };
        },
      };
      return policyBuilder;
    },
  };
}

test("legacy-room SELECT mock strictly separates complete recovery and bounded policy metadata", async () => {
  const fullColumns = "id,game_state,game_version,status,fair_dice_required,fair_dice_game_id,fair_dice_protocol";
  const metadataColumns = "id,variant,game_version,status,fair_dice_required,fair_dice_game_id,fair_dice_protocol";
  for (const topVariant of [undefined, "short"]) {
    const row = { id: "mock-room", variant: topVariant, game_state: { variant: "long", history: [{ proof: "retained" }] },
      game_version: 7, status: "joined", fair_dice_required: false, fair_dice_game_id: null, fair_dice_protocol: null };
    const reads = [];
    const query = legacyRoomQuery(null, reads, "TEST-RM1", row);
    const read = columns => query.select(columns).eq("code", "TEST-RM1").neq("status", "closed").maybeSingle();
    const full = await read(fullColumns);
    const metadata = await read(metadataColumns);
    assert.deepEqual(Object.keys(full.data), fullColumns.split(","));
    assert.deepEqual(Object.keys(metadata.data), metadataColumns.split(","));
    assert.equal(full.data.game_state, row.game_state);
    assert.equal(metadata.data.variant, topVariant ?? row.game_state.variant);
    assert.equal(Object.hasOwn(metadata.data, "game_state"), false);
    for (const field of ["fair_dice_required", "fair_dice_game_id", "fair_dice_protocol"]) {
      assert.equal(metadata.data[field], row[field]);
    }
    assert.equal(full.error, null);
    assert.equal(metadata.error, null);
    assert.equal(reads.length, 2);
    assert.throws(() => query.select("id,variant,status"), /Unexpected room SELECT/);
  }
});

function controllerContext() {
  const localStorage = memoryStorage();
  const sessionStorage = memoryStorage();
  const href = "https://example.test/room.html?mode=bot&game=TEST-RM1&variant=long&difficulty=hard";
  const document = {
    hidden: false,
    addEventListener() {},
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  const window = {
    addEventListener() {},
    setTimeout,
    NarduApp: {
      getUser() { return { name: "Tester" }; },
      paintUser() {},
    },
  };
  const context = {
    window,
    document,
    console,
    Date,
    Math,
    JSON,
    URL,
    setTimeout,
    clearTimeout,
    setInterval() { return 1; },
    clearInterval() {},
    localStorage,
    sessionStorage,
    location: {
      href,
      pathname: "/room.html",
      search: "?mode=bot&game=TEST-RM1&variant=long&difficulty=hard",
      hostname: "example.test",
    },
    history: { replaceState() {} },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'opening-turn.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "game.js"), "utf8"), context, { filename: "game.js" });
  context.NarduGame = context.window.NarduGame;
  vm.runInContext(fs.readFileSync(path.join(ROOT, "game-controller.js"), "utf8"), context, {
    filename: "game-controller.js",
  });
  return context;
}

function finishedGameContext({
  failFinalState = false,
  failArchive = false,
  mode = "bot",
  deferFinalState = false,
  deferArchive = false,
  autoFinish = true,
  match = false,
  guest = false,
  atomicTraining = null,
  decisionRecovery = null,
} = {}) {
  const elements = new Map();
  const makeElement = initialId => {
    const listeners = new Map();
    let id = initialId || "";
    let innerHTML = "";
    const element = {
      disabled: false,
      textContent: "",
      className: "",
      classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener(type, handler) { listeners.set(type, handler); },
      setAttribute(name) { if (name === "disabled") element.disabled = true; },
      async click() { return listeners.get("click")?.({ target: element }); },
      remove() { if (id) elements.delete(id); },
      set id(value) { id = value; elements.set(value, element); },
      get id() { return id; },
      set innerHTML(value) {
        innerHTML = value;
        for (const buttonId of ["go-again", "go-lobby", "rematch-yes", "rematch-no"]) {
          if (value.includes(`id="${buttonId}"`)) elements.set(buttonId, makeElement(buttonId));
          else elements.delete(buttonId);
        }
      },
      get innerHTML() { return innerHTML; },
    };
    if (id) elements.set(id, element);
    return element;
  };
  const document = {
    hidden: false,
    body: { appendChild(element) { if (element.id) elements.set(element.id, element); } },
    createElement() { return makeElement(); },
    getElementById(id) { return elements.get(id) || null; },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  const localStorage = memoryStorage();
  const sessionStorage = memoryStorage();
  if (match) {
    for (const id of ["resign-flag", "resign-btn", "resign-score", "resign-title", "resign-ends",
      "resign-game", "resign-match", "resign-cancel", "clock-warning", "match-next-label", "match-between", "match-next-retry"]) makeElement(id);
    const dialog = makeElement("match-resign");
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
  }
  const search = mode === "remote"
    ? "?mode=remote&room=TEST-RM1&host=1&variant=long"
    : "?mode=bot&game=TEST-RM1&variant=long&difficulty=hard";
  const location = {
    href: `https://example.test/room.html${search}`,
    pathname: "/room.html",
    search,
    hostname: "example.test",
  };
  const roomCalls = { finalStates: 0, finishCalls: 0, putCalls: 0, archives: 0, lobby: 0 };
  const never = new Promise(() => {});
  let releaseFinalState = () => {};
  const finalStateGate = deferFinalState
    ? new Promise(resolve => { releaseFinalState = resolve; })
    : Promise.resolve();
  let releaseArchive = () => {};
  const archiveGate = deferArchive
    ? new Promise(resolve => { releaseArchive = resolve; })
    : Promise.resolve();
  const archivesAtomically = atomicTraining === null ? !guest : atomicTraining;
  const window = {
    addEventListener() {},
    setTimeout(callback, ms) {
      const delay = Number(ms) || 0;
      // Keep persistence retries fast, while preserving a visible window in
      // which the finalizer can settle before the new fail-open exit deadline.
      return setTimeout(callback, delay === 12500 ? 50 : Math.min(delay, 5));
    },
    requestAnimationFrame(callback) { callback(); },
    NarduApp: {
      getUser() {
        return guest
          ? { id: "guest:test", name: "Наблюдатель", guest: true }
          : { id: "user-1", name: "Tester", guest: false };
      },
      paintUser() {},
    },
    NarduRooms: {
      configured() { return true; },
      async ensureBotAnalysisRoom() { return { version: 0 }; },
      async getGameState() {
        if (match && mode === 'remote') return { version: 0, unchanged: true };
        const error = new Error("not found"); error.status = 404; throw error;
      },
      async putGameState() {
        roomCalls.finalStates += 1;
        roomCalls.putCalls += 1;
        if (failFinalState) throw new Error("final state unavailable");
        return { version: roomCalls.finalStates };
      },
      async finishRoomGame(_code, payload, _version, trainingPayload) {
        roomCalls.finalStates += 1;
        roomCalls.finishCalls += 1;
        roomCalls.finalStatePayload = payload;
        roomCalls.trainingStatePayload = trainingPayload;
        if (failFinalState) throw new Error("final state unavailable");
        await finalStateGate;
        return {
          ok: true,
          version: roomCalls.finalStates,
          trainingArchived: archivesAtomically && Boolean(trainingPayload),
          decisionCount: trainingPayload?.analysis?.botMemory?.decisions?.length || 0,
        };
      },
      async archiveBotTrainingGame(_code, payload) {
        roomCalls.archives += 1;
        roomCalls.archivePayload = payload;
        if (failArchive) throw new Error("archive unavailable");
        await archiveGate;
        return {
          ok: true,
          decisionCount: payload?.analysis?.botMemory?.decisions?.length || 0,
        };
      },
    },
    NarduRoom: {
      leaveToLobby(options) {
        roomCalls.lobby += 1;
        roomCalls.lobbyOptions = options;
        location.href = "index.html";
      },
    },
    NarduStrongBot: {
      recoverBotDecisions() {
        return decisionRecovery || {
          available: true,
          expectedBotDecisions: 0,
          positions: [],
          decisions: [],
        };
      },
      captureOpponentDecisions() { return []; },
    },
  };
  const context = {
    window,
    document,
    console,
    Date,
    Math,
    JSON,
    URL,
    Uint8Array,
    TextEncoder,
    setTimeout,
    clearTimeout,
    setInterval() { return 1; },
    clearInterval() {},
    requestAnimationFrame: window.requestAnimationFrame,
    localStorage,
    sessionStorage,
    location,
    history: { replaceState() {} },
    NarduSound: { prime() {}, win() {}, lose() {}, move() {}, bearOff() {} },
    NarduRating: {
      record(_name, _rating, _won, _mode, _key, details) {
        roomCalls.ratingDetails = details;
        return { delta: 19, rating: 1268, syncPromise: never };
      },
    },
  };
  window.window = window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'opening-turn.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "game.js"), "utf8"), context, { filename: "game.js" });
  context.NarduGame = window.NarduGame;
  const source = fs.readFileSync(path.join(ROOT, "game-controller.js"), "utf8")
    .replace(
      "    preferredMoveAction,\n  };",
      "    preferredMoveAction,\n    __test: { onGameOver, resignGame, publishBotAnalysisState, receiveRemoteRematch, pollRemoteState, renderPlayerStats, clearAll },\n  };",
    );
  vm.runInContext(source, context, { filename: "game-controller.js" });

  const controller = window.NarduController;
  if (match) {
    window.NarduCube = require('../doubling-cube');
    window.NarduSound = context.NarduSound;
    context.NarduSound.clockWarning = () => { roomCalls.warnings = (roomCalls.warnings || 0) + 1; };
  }
  controller.init({
    mode,
    ...(match ? { matchTarget: 3, matchClockSeconds: 120, doublingCube: true, rollMode: 'manual' } : {}),
    roomCode: "TEST-RM1",
    variant: "long",
    difficulty: "hard",
    opponent: mode === "remote" ? "Opponent" : "Hard bot",
    opponentRating: 1500,
    skipAutoStart: true,
    freshGame: mode === "bot",
  });
  const state = controller.getState();
  state.phase = autoFinish ? "over" : "move";
  state.winner = autoFinish ? "white" : null;
  state.off = autoFinish ? { white: 15, dark: 5 } : { white: 0, dark: 0 };
  state.finishedAt = autoFinish ? Date.now() : null;
  state.history = [{ color: "white", roll: "6:6", at: new Date().toISOString() }];
  state.analysis = {
    botMemory: {
      engineVersion: "long-analytic-v13",
      decisions: [{ id: "lb4-test", experience: { actionKey: "route:test" } }],
    },
  };
  if (autoFinish) controller.__test.onGameOver();
  return {
    context,
    controller,
    document,
    location,
    roomCalls,
    releaseFinalState,
    releaseArchive,
  };
}

test('another game does not enter waiting after the opponent has left', async () => {
  const h = finishedGameContext({ mode: 'remote' });
  await new Promise(resolve => setTimeout(resolve, 20));
  const state = h.controller.getState(), calls = [], writes = h.roomCalls.putCalls;
  h.context.window.NarduRooms.rematchAction = async (code, action, data) => {
    calls.push({code, action, data});
    return { startedAt: state.startedAt, available: false, leftPlayers: {dark: true}, rematch: null };
  };
  await h.document.getElementById('go-again').click();
  assert.equal(calls.length, 1); assert.equal(calls[0].action, 'request');
  assert.equal(calls[0].data.startedAt, state.startedAt);
  assert.equal(state.rematch.status, 'unavailable');
  assert.equal(h.document.getElementById('go-again'), null);
  assert.equal(h.roomCalls.putCalls, writes, 'no fabricated pending board publication');
});

test('a pending request stops waiting when metadata changes at the same board version', async () => {
  const h = finishedGameContext({ mode: 'remote' });
  await new Promise(resolve => setTimeout(resolve, 20));
  const state = h.controller.getState();
  state.rematch = {id: 'request-1', status: 'pending', requestedBy: 'white'};
  h.controller.__test.receiveRemoteRematch({startedAt: state.startedAt, available: true, rematch: state.rematch});
  h.context.window.NarduRooms.getGameState = async () => ({state,version: 0,
    rematchControl: {startedAt: state.startedAt,available: false,leftPlayers:{dark:true},rematch:state.rematch}});
  await h.controller.__test.pollRemoteState({force: true});
  assert.equal(state.rematch.status, 'unavailable');
  assert.equal(h.document.getElementById('rematch-yes'), null);
  assert.equal(h.document.getElementById('go-again'), null);
  assert(h.document.getElementById('go-lobby'));
});

test('old rematch metadata cannot cancel a different game', () => {
  const h = finishedGameContext({mode: 'remote'}), state = h.controller.getState();
  state.rematch = {id: 'current',status: 'pending',requestedBy: 'white'};
  assert.equal(h.controller.__test.receiveRemoteRematch({startedAt: state.startedAt - 1,available:false}),false);
  assert.equal(state.rematch.id, 'current');
});

test('a valid incoming next game removes the previous result and waiting overlay', () => {
  const h = finishedGameContext({mode:'remote'}), before=h.controller.getState();
  assert(h.document.getElementById('game-over'));
  const next=h.context.NarduGame.initialState('long');
  Object.assign(next,{startedAt:before.startedAt+1,roomCode:'TEST-RM1',mode:'remote',phase:'move',turn:'dark',dice:[1,2],rolled:[1,2]});
  h.controller.receiveRemoteState(next,100);
  assert.equal(h.document.getElementById('game-over'),null);
  assert.equal(h.controller.getState().startedAt,next.startedAt);
});

test('a failed availability check does not create an endless waiting request', async () => {
  const h = finishedGameContext({mode: 'remote'});
  await new Promise(resolve => setTimeout(resolve,20));
  h.context.window.NarduRooms.rematchAction = async () => { throw new Error('offline'); };
  await h.document.getElementById('go-again').click();
  assert.notEqual(h.controller.getState().rematch?.status, 'pending');
  assert(h.document.getElementById('go-again'));
  assert.match(h.document.getElementById('game-over').innerHTML,/Не удалось проверить повторную игру/);
});

for (const fails of [false,true]) test(`completed remote lobby exit records departure before navigation; failure=${fails}`, async () => {
  const source = fs.readFileSync(path.join(ROOT,'room.html'),'utf8');
  const fn = source.slice(source.indexOf('async function leaveToLobby('),source.indexOf('window.NarduRoom ='));
  const calls = [], location = {href: 'room.html'}, state = {phase:'over',winner:'white',startedAt:1234};
  let release; const gate = new Promise(resolve => { release = resolve; });
  const context = {location,practiceRoom:false,isSpectatorRoom:false,presenceTimer:null,spectatorTimer:null,
    roomCode:'TEST-EXIT',stopWaitingRoomWatchForExit(){},cancelPresenceHeartbeatRequest(){},
    clearInterval(){},setTimeout,clearTimeout,isActiveRemoteRoom:()=>true,t:k=>k,
    NarduApp:{redirectForAuthError:()=>false},showNetworkPanel:()=>calls.push('error'),
    window:{NarduController:{getState:()=>state},NarduRooms:{rematchAction:async (...args)=>{
      calls.push(JSON.parse(JSON.stringify(args))); await gate; if(fails)throw new Error('offline'); return {available:false};
    }}}};
  vm.createContext(context);vm.runInContext(fn,context);
  const leaving=context.leaveToLobby({immediate:true});
  assert.equal(location.href,'room.html'); assert.deepEqual(calls[0],['TEST-EXIT','leave',{startedAt:1234}]);
  release(); await leaving;
  assert.equal(location.href,fails?'room.html':'index.html'); assert.equal(calls.includes('error'),fails);
});

for (const mode of ['bot', 'remote']) test(`${mode} rematch keeps the selected manual dice timing`, async () => {
  const context = controllerContext();
  const controller = context.window.NarduController;
  controller.init({ mode, roomCode: 'TEST-RM1', variant: 'long', rollMode: 'manual', freshGame: true, skipAutoStart: true });
  controller.getState().phase = 'over';
  controller.getState().winner = 'white';
  controller.startNextGame({ autoStart: false });
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(controller.getState().diceRollMode, 'manual');
  assert.equal(controller.getState().phase, 'opening');
});

test("an internal round restart ignores the completed room snapshot and keeps match score", async () => {
  const context = controllerContext();
  const controller = context.window.NarduController;
  const signature = `${context.location.pathname}${context.location.search}`;
  const snapshotKey = `narduh-room-state:${signature}`;

  controller.init({
    mode: "bot",
    roomCode: "TEST-RM1",
    variant: "long",
    difficulty: "hard",
    opponent: "Hard bot",
    opponentRating: 1500,
    skipAutoStart: true,
  });
  const finished = controller.getState();
  finished.phase = "over";
  finished.winner = "white";
  finished.finishedAt = Date.now();
  finished.matchScore = { white: 1, dark: 0, target: 5, recordedWinner: "white" };
  context.localStorage.setItem(snapshotKey, JSON.stringify({
    v: 1,
    at: Date.now(),
    signature,
    mode: "bot",
    playerColor: "white",
    roomCode: "TEST-RM1",
    state: finished,
  }));

  controller.startNextGame({ autoStart: false });
  await new Promise(resolve => setTimeout(resolve, 260));

  const next = controller.getState();
  assert.equal(next.winner, null);
  assert.equal(next.phase, "opening");
  assert.deepEqual(
    JSON.parse(JSON.stringify(next.matchScore)),
    { white: 1, dark: 0, target: 5, recordedWinner: null },
  );
  assert.equal(context.localStorage.has(snapshotKey), true);
  const persisted = JSON.parse(context.localStorage.getItem(snapshotKey));
  assert.equal(persisted.state.winner, null);
  assert.equal(persisted.state.phase, "opening");
});

for (const variant of ['long', 'short']) {
  for (const [difficulty, rating] of [['easy', 900], ['medium', 1200], ['hard', 1500]]) {
    test(`another bot game after ${difficulty} ${variant} starts hard in a new room`, () => {
      const context = controllerContext();
      context.location.href = `https://example.test/room.html?mode=bot&game=TEST-RM1&variant=${variant}&difficulty=${difficulty}`;
      const controller = context.window.NarduController;
      controller.init({ mode: 'bot', roomCode: 'TEST-RM1', variant, difficulty,
        opponent: `${difficulty} bot`, opponentRating: rating, skipAutoStart: true });
      const previousState = controller.getState();
      assert.equal(previousState.botDifficulty, difficulty);
      const nextCode = controller.startBotGameInNewRoom();
      const nextUrl = new URL(context.location.href);
      assert.match(nextCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      assert.notEqual(nextCode, 'TEST-RM1');
      assert.equal(nextUrl.searchParams.get('game'), nextCode);
      assert.equal(nextUrl.searchParams.get('mode'), 'bot');
      assert.equal(nextUrl.searchParams.get('difficulty'), 'hard');
      assert.equal(nextUrl.searchParams.get('oppR'), '1500');
      assert.equal(nextUrl.searchParams.get('variant'), variant);
      const saved = JSON.parse(context.localStorage.getItem(`narduh-bot-game:${nextCode}`));
      assert.equal(saved.game, nextCode);
      assert.equal(saved.variant, variant);
      assert.equal(saved.difficulty, 'hard');
      assert.equal(saved.botRating, 1500);
      assert.equal(previousState.botDifficulty, difficulty, 'the completed game retains its actual policy');
    });
  }
  test(`a ${variant} bot room without difficulty hints defaults to hard`, () => {
    const context = controllerContext();
    context.location.href = `https://example.test/room.html?mode=bot&game=TEST-RM1&variant=${variant}`;
    context.window.NarduController.init({ mode: 'bot', roomCode: 'TEST-RM1', variant, skipAutoStart: true });
    assert.equal(context.window.NarduController.getState().botDifficulty, 'hard');
    const saved = JSON.parse(context.localStorage.getItem('narduh-bot-game:TEST-RM1'));
    assert.equal(saved.difficulty, 'hard');
    assert.equal(saved.botRating, 1500);
  });
}

test('removing bot selection leaves player-room metadata unchanged', () => {
  const context = controllerContext();
  context.location.href = 'https://example.test/room.html?mode=remote&room=TEST-RM1';
  context.window.NarduController.init({ mode: 'remote', roomCode: 'TEST-RM1',
    skipAutoStart: true, skipRemoteSync: true });
  const state = context.window.NarduController.getState();
  assert.equal(state.mode, 'remote');
  assert.equal(state.botDifficulty, 'easy');
});

test("lobby exit is immediate and shows no saving state while rating never settles", async () => {
  const { document, location, roomCalls } = finishedGameContext();

  await document.getElementById("go-lobby").click();

  assert.equal(roomCalls.lobby, 1);
  assert.equal(roomCalls.lobbyOptions?.immediate, true);
  assert.equal(location.href, "index.html");
  assert.doesNotMatch(document.getElementById("game-over").innerHTML, /Сохраняем результат/);
});

test("bot lobby navigation gives the atomic finalizer a short invisible window", async () => {
  const { document, location, roomCalls, releaseFinalState } = finishedGameContext({
    deferFinalState: true,
  });
  const modal = document.getElementById("game-over");
  const navigation = document.getElementById("go-lobby").click();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(roomCalls.lobby, 0);
  assert.doesNotMatch(modal.innerHTML, /Сохраняем результат/);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(roomCalls.lobby, 0);

  releaseFinalState();
  await navigation;
  assert.equal(roomCalls.lobby, 1);
  assert.equal(location.href, "index.html");
});

test("remote resignation is persisted through the atomic room finalizer", async () => {
  const { controller, roomCalls } = finishedGameContext({ mode: "remote", autoFinish: false });

  controller.__test.resignGame();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(roomCalls.finalStates, 1);
  assert.equal(roomCalls.finalStatePayload.phase, "over");
  assert.equal(roomCalls.finalStatePayload.winner, "dark");
  assert.equal(roomCalls.finalStatePayload.history[0].resign, true);
  assert.equal(roomCalls.finalStatePayload.history[0].color, "white");
});

test("remote lobby navigation waits for the atomic final state without showing saving text", async () => {
  const { document, location, roomCalls, releaseFinalState } = finishedGameContext({
    mode: "remote",
    deferFinalState: true,
  });
  const modal = document.getElementById("game-over");
  const navigation = document.getElementById("go-lobby").click();
  await Promise.resolve();

  assert.equal(roomCalls.lobby, 0);
  assert.doesNotMatch(modal.innerHTML, /Сохраняем результат/);

  releaseFinalState();
  await navigation;
  assert.equal(roomCalls.lobby, 1);
  assert.equal(location.href, "index.html");
});

test("another bot game starts immediately and shows no saving state while rating never settles", async () => {
  const { document, location, roomCalls } = finishedGameContext();

  await document.getElementById("go-again").click();

  assert.match(location.href, /[?&]game=[A-Z2-9]{4}-[A-Z2-9]{4}/);
  assert.notEqual(new URL(location.href).searchParams.get("game"), "TEST-RM1");
  assert.doesNotMatch(document.getElementById("game-over").innerHTML, /Сохраняем результат/);
});

test("another bot game waits for the atomic final snapshot without showing saving text", async () => {
  const { document, location, roomCalls, releaseFinalState } = finishedGameContext({
    deferFinalState: true,
  });
  const originalUrl = location.href;
  const navigation = document.getElementById("go-again").click();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(location.href, originalUrl);
  assert.doesNotMatch(document.getElementById("game-over").innerHTML, /Сохраняем результат/);

  releaseFinalState();
  await navigation;
  assert.match(location.href, /[?&]game=[A-Z2-9]{4}-[A-Z2-9]{4}/);
});

test("authenticated hard-bot finalization sends compact room state and training atomically", async () => {
  const { roomCalls } = finishedGameContext();
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(roomCalls.finalStatePayload.analysis.botMemory.decisions.length, 0);
  assert.equal(roomCalls.finalStatePayload.history.length, 1);
  assert.equal(roomCalls.ratingDetails.score.finalState.analysis.botMemory.decisions.length, 1);
  assert.equal(roomCalls.trainingStatePayload.analysis.botMemory.decisions.length, 1);
  assert.equal(roomCalls.trainingStatePayload.history.length, 0);
  assert.equal(roomCalls.trainingStatePayload.turnMoves.length, 0);
  assert.equal(roomCalls.archives, 0);
});

test("authenticated training remains in the deferred atomic finalizer without a racing archive", async () => {
  const { roomCalls, releaseFinalState } = finishedGameContext({
    deferFinalState: true,
  });
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(roomCalls.archives, 0);
  assert.equal(roomCalls.finalStatePayload.analysis.botMemory.decisions.length, 0);
  assert.equal(roomCalls.finalStatePayload.history.length, 1);
  assert.equal(roomCalls.trainingStatePayload.analysis.botMemory.decisions.length, 1);
  assert.equal(roomCalls.trainingStatePayload.history.length, 0);

  releaseFinalState();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(roomCalls.archives, 0);
});

test("a pending analysis publish cannot recover its stale payload over the atomic final state", async () => {
  const { context, controller, roomCalls } = finishedGameContext({ autoFinish: false });
  let releasePutState;
  let signalPutStarted;
  const putStarted = new Promise(resolve => { signalPutStarted = resolve; });
  const putGate = new Promise(resolve => { releasePutState = resolve; });
  let recoveryReads = 0;
  const stalePayloads = [];
  context.window.NarduRooms.putGameState = async (_code, payload) => {
    roomCalls.putCalls += 1;
    stalePayloads.push(payload);
    signalPutStarted();
    await putGate;
    const conflict = new Error("version conflict");
    conflict.status = 409;
    throw conflict;
  };
  context.window.NarduRooms.getGameState = async () => {
    recoveryReads += 1;
    return { version: 7, state: { phase: "over", winner: "white" } };
  };

  const stalePublish = controller.__test.publishBotAnalysisState();
  await putStarted;
  const state = controller.getState();
  state.phase = "over";
  state.winner = "white";
  state.off = { white: 15, dark: 5 };
  state.finishedAt = Date.now();
  controller.__test.onGameOver();
  await Promise.resolve();

  assert.equal(roomCalls.finishCalls, 0);
  assert.equal(stalePayloads[0].winner, null);

  releasePutState();
  await stalePublish;
  await new Promise(resolve => setTimeout(resolve, 15));

  assert.equal(roomCalls.putCalls, 1);
  assert.equal(recoveryReads, 0);
  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(roomCalls.finalStatePayload.phase, "over");
  assert.equal(roomCalls.finalStatePayload.history.length, 1);
});

test("a hung analysis publish cannot block the finished-game lobby action", async () => {
  const { context, controller, document, location, roomCalls } = finishedGameContext({ autoFinish: false });
  let releasePutState;
  let signalPutStarted;
  const putStarted = new Promise(resolve => { signalPutStarted = resolve; });
  const putGate = new Promise(resolve => { releasePutState = resolve; });
  let recoveryReads = 0;
  context.window.NarduRooms.putGameState = async () => {
    roomCalls.putCalls += 1;
    signalPutStarted();
    await putGate;
    const conflict = new Error("version conflict");
    conflict.status = 409;
    throw conflict;
  };
  context.window.NarduRooms.getGameState = async () => {
    recoveryReads += 1;
    return { version: 8, state: { phase: "over", winner: "white" } };
  };

  const stalePublish = controller.__test.publishBotAnalysisState();
  await putStarted;
  const state = controller.getState();
  state.phase = "over";
  state.winner = "white";
  state.off = { white: 15, dark: 5 };
  state.finishedAt = Date.now();
  controller.__test.onGameOver();
  const navigation = document.getElementById("go-lobby").click();

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(roomCalls.lobby, 1);
  assert.equal(location.href, "index.html");

  releasePutState();
  await stalePublish;
  await navigation;
  assert.equal(roomCalls.putCalls, 1);
  assert.equal(recoveryReads, 0);
});

test("analysis conflict recovery refuses to overwrite a finished server snapshot", async () => {
  const { context, controller, roomCalls } = finishedGameContext({ autoFinish: false });
  // Initialization now verifies the server snapshot before any analysis write.
  // Let the expected 404 restore settle before exercising conflict recovery.
  await new Promise(resolve => setTimeout(resolve, 0));
  let recoveryReads = 0;
  context.window.NarduRooms.putGameState = async () => {
    roomCalls.putCalls += 1;
    if (roomCalls.putCalls > 1) throw new Error("stale payload retried over final state");
    const conflict = new Error("version conflict");
    conflict.status = 409;
    throw conflict;
  };
  context.window.NarduRooms.getGameState = async () => {
    recoveryReads += 1;
    return { version: 7, state: { phase: "over", winner: "dark" } };
  };

  await controller.__test.publishBotAnalysisState();
  controller.getState().phase = "over";

  assert.equal(roomCalls.putCalls, 1);
  assert.equal(recoveryReads, 1);
});

test("guest finalization refreshes its room version after a stale publish conflict", async () => {
  const { context, controller, roomCalls } = finishedGameContext({ autoFinish: false, guest: true });
  const seenVersions = [];
  context.window.NarduRooms.finishRoomGame = async (_code, payload, version, trainingPayload) => {
    roomCalls.finishCalls += 1;
    roomCalls.finalStatePayload = payload;
    roomCalls.trainingStatePayload = trainingPayload;
    seenVersions.push(version);
    if (seenVersions.length === 1) {
      const conflict = new Error("version conflict");
      conflict.status = 409;
      throw conflict;
    }
    return { ok: true, version: 10, trainingArchived: false };
  };
  context.window.NarduRooms.getGameState = async () => ({
    version: 9,
    state: { phase: "move", winner: null },
  });

  const state = controller.getState();
  state.phase = "over";
  state.winner = "white";
  state.off = { white: 15, dark: 5 };
  state.finishedAt = Date.now();
  controller.__test.onGameOver();
  await new Promise(resolve => setTimeout(resolve, 30));

  assert.deepEqual(seenVersions, [0, 9]);
  assert.equal(roomCalls.archives, 1);
  assert.equal(roomCalls.archivePayload.analysis.botMemory.decisions.length, 1);
});

test("legacy finalizer fallback keeps navigation pending until the training archive settles", async () => {
  const { controller, document, location, roomCalls, releaseArchive } = finishedGameContext({
    atomicTraining: false,
    deferArchive: true,
  });
  const originalUrl = location.href;
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(roomCalls.archives, 1);
  assert.equal(roomCalls.finalStatePayload.history.length, 1);
  assert.equal(roomCalls.archivePayload.history.length, 0);
  controller.__test.onGameOver();
  const navigation = document.getElementById("go-again").click();
  await Promise.resolve();
  assert.equal(location.href, originalUrl);

  releaseArchive();
  await navigation;
  assert.match(location.href, /[?&]game=[A-Z2-9]{4}-[A-Z2-9]{4}/);
});

test("guest training archive waits for the full authoritative decision log", async () => {
  const { roomCalls, releaseFinalState } = finishedGameContext({
    guest: true,
    deferFinalState: true,
  });
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(roomCalls.finishCalls, 1);
  assert.equal(roomCalls.archives, 0);
  assert.equal(roomCalls.finalStatePayload.analysis.botMemory.decisions.length, 1);

  releaseFinalState();
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(roomCalls.archives, 1);
  assert.deepEqual(
    roomCalls.finalStatePayload.analysis.botMemory.decisions,
    roomCalls.archivePayload.analysis.botMemory.decisions,
  );
});

test("bot training archive fails closed when reconstructed turn coverage is incomplete", async () => {
  const { roomCalls, controller } = finishedGameContext({
    decisionRecovery: {
      available: true,
      expectedBotDecisions: 1,
      positions: ["lb4-deadbeef"],
      decisions: [],
    },
  });
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.equal(roomCalls.archives, 0);
  assert.equal(roomCalls.trainingStatePayload, null);
  assert.deepEqual(
    JSON.parse(JSON.stringify(controller.getState().analysis.botMemory.coverage)),
    {
      expectedBotDecisions: 1,
      recordedBotDecisions: 0,
      recoveredBotDecisions: 0,
      complete: false,
      checkedAt: controller.getState().analysis.botMemory.coverage.checkedAt,
    },
  );
});

test("the first game-over action wins when lobby and another game are clicked", async () => {
  const { document, location, roomCalls } = finishedGameContext();
  const lobbyButton = document.getElementById("go-lobby");
  const againButton = document.getElementById("go-again");

  await lobbyButton.click();
  await againButton.click();

  assert.equal(roomCalls.lobby, 1);
  assert.equal(location.href, "index.html");
  assert.equal(lobbyButton.disabled, true);
  assert.equal(againButton.disabled, true);
});

test("immediate lobby exit does not depend on either persistence channel", async () => {
  const { document, location, roomCalls } = finishedGameContext({ failFinalState: true, failArchive: true });

  await document.getElementById("go-lobby").click();

  assert.equal(roomCalls.lobby, 1);
  assert.equal(location.href, "index.html");
});

test("finished-game lobby navigation bypasses room cleanup network waits", () => {
  const source = fs.readFileSync(path.join(ROOT, "room.html"), "utf8");
  assert.match(source, /async function leaveToLobby\(\{ immediate = false \} = \{\}\)/);
  assert.match(source, /if \(immediate\) \{\s*location\.href = 'index\.html';\s*return;/);
});

test("saving game state is restricted to an already joined room", async () => {
  const updates = [];
  const filters = [];
  const policyReads = [];
  const builder = {
    update(value) { updates.push(value); return this; },
    eq(column, value) { filters.push([column, value]); return this; },
    select() { return this; },
    async maybeSingle() { return { data: { game_version: 8 }, error: null }; },
  };
  const context = {
    window: {
      NarduSupabase: {
        configured() { return true; },
        async client() { return { from(table) { assert.equal(table, "rooms"); return legacyRoomQuery(builder, policyReads); } }; },
      },
    },
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  await context.window.NarduRooms.putGameState("TEST-RM1", { phase: "opening", mode: "bot" }, 7);
  assert.equal(updates[0].status, "joined");
  assert.equal(updates[0].archived_at, null);
  assert.equal(updates[0].closed_reason, null);

  await context.window.NarduRooms.putGameState("TEST-RM1", { phase: "over", winner: "white" }, 8);
  assert.equal(updates[1].status, "over");
  assert.equal(updates[1].closed_reason, "finished");
  assert.equal(policyReads.length, 1);
  assert.deepEqual(filters, [
    ["code", "TEST-RM1"],
    ["game_version", 7],
    ["status", "joined"],
    ["code", "TEST-RM1"],
    ["game_version", 8],
    ["status", "joined"],
  ]);
});

test("a stale Supabase tab cannot resurrect a closed room", async () => {
  const current = { status: "closed", gameVersion: 7 };
  const filters = [];
  const policyReads = [];
  let mutations = 0;
  const builder = {
    update(value) { this.pendingUpdate = value; return this; },
    eq(column, value) { filters.push([column, value]); return this; },
    select() { return this; },
    async maybeSingle() {
      const requiredStatus = filters.find(([column]) => column === "status")?.[1];
      const requiredVersion = filters.find(([column]) => column === "game_version")?.[1];
      if (requiredStatus !== current.status || requiredVersion !== current.gameVersion) {
        return { data: null, error: null };
      }
      mutations += 1;
      current.status = this.pendingUpdate.status || current.status;
      current.gameVersion = this.pendingUpdate.game_version;
      return { data: { game_version: current.gameVersion }, error: null };
    },
  };
  const context = {
    window: {
      NarduSupabase: {
        configured() { return true; },
        async client() { return { from(table) { assert.equal(table, "rooms"); return legacyRoomQuery(builder, policyReads); } }; },
      },
    },
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  await assert.rejects(
    context.window.NarduRooms.putGameState("TEST-RM1", { phase: "move", mode: "bot" }, 7),
    error => error?.status === 409,
  );

  assert.equal(mutations, 0);
  assert.equal(current.status, "closed");
  assert.equal(policyReads.length, 1, "the unchanged legacy policy cannot bypass a later closed-room CAS");
  assert.deepEqual(filters, [
    ["code", "TEST-RM1"],
    ["game_version", 7],
    ["status", "joined"],
  ]);
});

test("guest hard-bot finalization uses the versioned room update", async () => {
  const updates = [];
  const filters = [];
  const policyReads = [];
  let rpcCalls = 0;
  let signOutCalls = 0;
  const builder = {
    update(value) { updates.push(value); return this; },
    eq(column, value) { filters.push([column, value]); return this; },
    select() { return this; },
    async maybeSingle() { return { data: { game_version: 4 }, error: null }; },
  };
  const client = {
    auth: {
      async signOut() { signOutCalls += 1; },
    },
    from(table) {
      assert.equal(table, "rooms");
      return legacyRoomQuery(builder, policyReads);
    },
    async rpc() {
      rpcCalls += 1;
      return { data: null, error: new Error("guest must not call authenticated finalizer") };
    },
  };
  const context = {
    window: {
      NarduApp: {
        getUser() { return { name: "Наблюдатель", guest: true }; },
      },
      NarduSupabase: {
        configured() { return true; },
        async client() { return client; },
      },
    },
    localStorage: memoryStorage(),
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });
  const decisions = [{ id: "guest-hard-1", experience: { actionKey: "route:safe" } }];
  const finalState = {
    phase: "over",
    winner: "white",
    analysis: { botMemory: { decisions } },
  };

  const result = await context.window.NarduRooms.finishRoomGame("TEST-RM1", finalState, 3);

  assert.equal(result.version, 4);
  assert.equal(signOutCalls, 1);
  assert.equal(rpcCalls, 0);
  assert.equal(policyReads.length, 1);
  assert.equal(updates[0].status, "over");
  assert.deepEqual(updates[0].game_state.analysis.botMemory.decisions, decisions);
  assert.deepEqual(filters, [["code", "TEST-RM1"], ["game_version", 3], ["status", "joined"]]);
});

test("registered hard-bot finalization falls back to the old RPC signature", async () => {
  const rpcCalls = [];
  const policyReads = [];
  let profileReads = 0;
  let profileWrites = 0;
  const profileBuilder = {
    select() { profileReads++; return this; },
    update() { profileWrites++; return this; },
    eq() { return this; },
    or() { return this; },
    async maybeSingle() {
      return {
        data: { id: "user-1", nickname: "Tester", rating: 1500, rating_eligible: true },
        error: null,
      };
    },
  };
  const client = {
    auth: {
      async getUser() { return { data: { user: { id: "user-1", user_metadata: {} } }, error: null }; },
    },
    from(table) {
      if (table === "rooms") return legacyRoomQuery(null, policyReads);
      assert.equal(table, "profiles");
      return profileBuilder;
    },
    async rpc(name, args) {
      assert.equal(name, "finish_room_game");
      rpcCalls.push(args);
      if (args.p_training_state) {
        return {
          data: null,
          error: {
            code: "PGRST202",
            message: "Could not find the function public.finish_room_game(p_final_state, p_room_code, p_training_state) in the schema cache",
          },
        };
      }
      return { data: { ok: true, version: 9 }, error: null };
    },
  };
  const context = {
    window: {
      NarduApp: {
        getUser() { return { id: "user-1", nickname: "Tester", guest: false, rating: 1500 }; },
        paintUser() {},
        touchPresence() {},
      },
      NarduSupabase: {
        configured() { return true; },
        async client() { return client; },
      },
    },
    localStorage: memoryStorage(),
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });
  const finalState = { phase: "over", winner: "white", roomCode: "TEST-RM1" };
  const trainingState = {
    ...finalState,
    mode: "bot",
    variant: "long",
    botDifficulty: "hard",
    analysis: { botMemory: { decisions: [{ id: "lb4-deadbeef" }] } },
  };

  const result = await context.window.NarduRooms.finishRoomGame(
    "TEST-RM1",
    finalState,
    8,
    trainingState,
  );

  assert.equal(rpcCalls.length, 2);
  assert.equal(profileReads, 1);
  assert.equal(profileWrites, 0);
  assert.equal(policyReads.length, 1);
  assert.deepEqual(rpcCalls[0].p_training_state.analysis.botMemory.decisions, trainingState.analysis.botMemory.decisions);
  assert.equal(Object.hasOwn(rpcCalls[1], "p_training_state"), false);
  assert.equal(result.version, 9);
  assert.equal(result.trainingArchived, false);
});

test("bot training archive cannot update or overwrite a live rematch state", () => {
  const schema = fs.readFileSync(path.join(ROOT, "supabase", "schema.sql"), "utf8");
  const start = schema.indexOf("create or replace function public.archive_bot_training_game");
  const end = schema.indexOf("revoke all on function public.archive_bot_training_game", start);
  const archiveFunction = schema.slice(start, end);

  assert.match(archiveFunction, /target_state := p_final_state;/);
  assert.doesNotMatch(archiveFunction, /update\s+public\.rooms/i);
  assert.doesNotMatch(archiveFunction, /game_state\s*=\s*(?:p_final_state|target_state)/);
});

test("atomic finalizer locks the room and stores compact state plus complete training", () => {
  for (const filename of ["schema.sql", "long-bot-strategy-v32.sql"]) {
    const sql = fs.readFileSync(path.join(ROOT, "supabase", filename), "utf8");
    const start = sql.indexOf(
      "create or replace function public.finish_room_game(\n  p_room_code text,\n  p_final_state jsonb,\n  p_training_state jsonb",
    );
    const end = sql.indexOf(
      "revoke all on function public.finish_room_game(text, jsonb, jsonb)",
      start,
    );
    const finalizer = sql.slice(start, end);

    assert.ok(start >= 0, `${filename} defines the atomic finalizer`);
    assert.match(finalizer, /from public\.rooms[\s\S]*for update;/);
    assert.match(finalizer, /game_state = p_final_state/);
    assert.match(finalizer, /insert into public\.bot_training_games/);
    assert.match(finalizer, /jsonb_array_length\(training_decisions\)/);
    assert.match(finalizer, /training_decisions,\s*p_training_state,\s*completed_at/);
    assert.match(finalizer, /'trainingArchived', training_archived/);

    const archiveStart = sql.indexOf("create or replace function public.archive_bot_training_game");
    const archiveEnd = sql.indexOf("revoke all on function public.archive_bot_training_game", archiveStart);
    assert.doesNotMatch(sql.slice(archiveStart, archiveEnd), /update\s+public\.rooms/i);
  }
});

test("atomic training rejects fabricated bot evidence from a human room", () => {
  for (const filename of ["schema.sql", "long-bot-strategy-v32.sql"]) {
    const sql = fs.readFileSync(path.join(ROOT, "supabase", filename), "utf8");
    const start = sql.indexOf(
      "create or replace function public.finish_room_game(\n  p_room_code text,\n  p_final_state jsonb,\n  p_training_state jsonb",
    );
    const end = sql.indexOf(
      "revoke all on function public.finish_room_game(text, jsonb, jsonb)",
      start,
    );
    const finalizer = sql.slice(start, end);

    assert.match(finalizer, /target\.host_user_id is distinct from player_id/);
    assert.match(finalizer, /target\.game_state->>'mode'[\s\S]*target\.game_state->>'opponent'/);
    assert.match(finalizer, /p_final_state->>'mode'[\s\S]*p_final_state->>'opponent'/);
    assert.match(finalizer, /target\.game_state->>'botDifficulty'[\s\S]*<> 'hard'/);
    assert.match(finalizer, /target\.game_state->>'startedAt'[\s\S]*p_final_state->>'startedAt'/);
    assert.match(finalizer, /p_training_state->>'finishedAt'[\s\S]*p_final_state->>'finishedAt'/);
    assert.match(finalizer, /p_training_state->>'resultType'[\s\S]*p_final_state->>'resultType'/);
    assert.match(finalizer, /p_training_state->'score'[\s\S]*p_final_state->'score'/);
  }
});

test("guest bot archive keeps exact-state protection and archives final-state decisions", () => {
  const schema = fs.readFileSync(path.join(ROOT, "supabase", "schema.sql"), "utf8");
  const archiveStart = schema.indexOf("create or replace function public.archive_bot_training_game");
  const archiveEnd = schema.indexOf("revoke all on function public.archive_bot_training_game", archiveStart);
  const archiveFunction = schema.slice(archiveStart, archiveEnd);
  const triggerStart = schema.indexOf("create or replace function public.archive_finished_bot_training_game");
  const triggerEnd = schema.indexOf("drop trigger if exists rooms_archive_finished_bot_training", triggerStart);
  const triggerFunction = schema.slice(triggerStart, triggerEnd);

  assert.match(archiveFunction, /jsonb_array_length\(coalesce\(target_state->'analysis'->'botMemory'->'decisions'/);
  assert.match(
    archiveFunction,
    /coalesce\(p_final_state->'analysis'->'botMemory'->'decisions',[\s\S]*<> coalesce\(target_state->'analysis'->'botMemory'->'decisions'/,
  );
  assert.match(triggerFunction, /jsonb_array_length\(decisions\) = 0 then/);
  assert.match(triggerFunction, /decision_count, decisions, final_state/);
  assert.match(triggerFunction, /jsonb_array_length\(decisions\),\s*decisions,\s*target_state/);
});

test("anonymous room updates cannot mutate a registered hard-bot room", () => {
  const schema = fs.readFileSync(path.join(ROOT, "supabase", "schema.sql"), "utf8");
  const policyStart = schema.indexOf('create policy "anonymous guests can update guest rooms"');
  const policyEnd = schema.indexOf('drop policy if exists "authenticated users can join waiting rooms"', policyStart);
  const policy = schema.slice(policyStart, policyEnd);

  assert.match(policy, /host_user_id is not null/);
  assert.match(policy, /coalesce\(game_state->>'mode', game_state->'analysis'->>'mode', ''\) = 'bot'/);
  assert.match(policy, /host_user_id is null or guest_user_id is null/);
});

test("cached server experience is applied before a slow refresh RPC finishes", async () => {
  const localStorage = memoryStorage();
  const pattern = {
    creditVersion: 8,
    contextKey: "late-entry|h0|o1|po0|tr4|pd3",
    actionKey: "head:flat|entry:flat|trap:flat|freedom:flat|distribution:gain|support:keep|home:shuffle|off:no",
    samples: 5,
    losses: 5,
    severeLosses: 2,
    signalWeight: 20,
  };
  localStorage.setItem("narduh-long-bot-server-experience-v15", JSON.stringify({
    savedAt: Date.now(),
    playerKey: "warlord",
    creditVersion: 8,
    patterns: [pattern],
  }));
  const applied = [];
  const rpcCalls = [];
  const context = {
    window: {
      NarduApp: {
        getUser() { return { nickname: "warlord" }; },
      },
      NarduSupabase: {
        configured() { return true; },
        async client() {
          return {
            rpc(name, args) {
              rpcCalls.push({ name, args });
              return new Promise(() => {});
            },
          };
        },
      },
      NarduLongBotEngine: {
        setExperience(patterns, source) { applied.push({ patterns, source }); },
      },
    },
    localStorage,
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  const loaded = await context.window.NarduRooms.loadLongBotExperience();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].contextKey, pattern.contextKey);
  const cachedApplication = applied.find(item => item.source === "server-cache" && item.patterns.length);
  assert.equal(cachedApplication.patterns[0].actionKey, pattern.actionKey);
  assert.ok(applied.some(item => item.source === "server" && item.patterns.length === 0));
  // The cache return is intentionally ahead of Supabase client acquisition;
  // the refresh is started in the following microtask and may then stay slow.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rpcCalls[0].name, "get_long_bot_experience_patterns");
  assert.equal(rpcCalls[0].args.p_player_name, "warlord");
});

test("fresh long-bot experience replaces its cache source instead of doubling it", async () => {
  const localStorage = memoryStorage();
  const cachedPattern = {
    creditVersion: 8,
    contextKey: "route|cached",
    actionKey: "route:cached",
  };
  const freshPattern = {
    creditVersion: 8,
    contextKey: "route|fresh",
    actionKey: "route:fresh",
  };
  localStorage.setItem("narduh-long-bot-server-experience-v15", JSON.stringify({
    savedAt: Date.now(),
    playerKey: "warlord",
    creditVersion: 8,
    patterns: [cachedPattern],
  }));
  const applied = [];
  const context = {
    window: {
      NarduSupabase: {
        configured() { return true; },
        async client() {
          return { async rpc() { return { data: [freshPattern], error: null }; } };
        },
      },
      NarduLongBotEngine: {
        setExperience(patterns, source) { applied.push({ patterns, source }); },
      },
    },
    localStorage,
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  const loaded = await context.window.NarduRooms.loadLongBotExperience({
    playerName: "warlord",
  });
  assert.equal(loaded[0].actionKey, cachedPattern.actionKey);
  await new Promise(resolve => setTimeout(resolve, 0));

  const freshIndex = applied.findIndex(item => (
    item.source === "server" && item.patterns[0]?.actionKey === freshPattern.actionKey
  ));
  assert.ok(freshIndex > 0);
  assert.equal(applied[freshIndex - 1].source, "server-cache");
  assert.equal(applied[freshIndex - 1].patterns.length, 0);
});

test("a superseded long-bot load rejects instead of masquerading as applied memory", async () => {
  let resolveWarlord;
  const warlordPattern = {
    creditVersion: 8,
    contextKey: "route|warlord",
    actionKey: "route:warlord",
  };
  const testerPattern = {
    creditVersion: 8,
    contextKey: "route|tester1",
    actionKey: "route:tester1",
  };
  const applied = [];
  const context = {
    window: {
      NarduSupabase: {
        configured() { return true; },
        async client() {
          return {
            rpc(_name, args) {
              if (args.p_player_name === "warlord") {
                return new Promise(resolve => { resolveWarlord = resolve; });
              }
              return Promise.resolve({ data: [testerPattern], error: null });
            },
          };
        },
      },
      NarduLongBotEngine: {
        setExperience(patterns, source) { applied.push({ patterns, source }); },
      },
    },
    localStorage: memoryStorage(),
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  const staleLoad = context.window.NarduRooms.loadLongBotExperience({
    refresh: true,
    playerName: "warlord",
  });
  const staleRejection = assert.rejects(
    staleLoad,
    error => error?.code === "LONG_BOT_EXPERIENCE_SUPERSEDED",
  );
  await context.window.NarduRooms.loadLongBotExperience({
    refresh: true,
    playerName: "tester1",
  });
  resolveWarlord({ data: [warlordPattern], error: null });
  await staleRejection;

  const appliedServerActions = applied
    .filter(item => item.source === "server" && item.patterns.length)
    .map(item => item.patterns[0].actionKey);
  assert.deepEqual(appliedServerActions, [testerPattern.actionKey]);
});

test("a completed long-bot experience request does not freeze later refreshes", async () => {
  let rpcCalls = 0;
  const applied = [];
  const context = {
    window: {
      NarduSupabase: {
        configured() { return true; },
        async client() {
          return {
            async rpc() {
              rpcCalls += 1;
              return {
                data: [{
                  creditVersion: 8,
                  contextKey: `route|load-${rpcCalls}`,
                  actionKey: `route:load-${rpcCalls}`,
                }],
                error: null,
              };
            },
          };
        },
      },
      NarduLongBotEngine: {
        setExperience(patterns, source) { applied.push({ patterns, source }); },
      },
    },
    localStorage: memoryStorage(),
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  const first = await context.window.NarduRooms.loadLongBotExperience({
    playerName: "warlord",
  });
  await Promise.resolve();
  const second = await context.window.NarduRooms.loadLongBotExperience({
    playerName: "warlord",
  });
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(rpcCalls, 2);
  assert.equal(first[0].actionKey, "route:load-1");
  assert.equal(second[0].actionKey, "route:load-1");
  const latestServerPattern = applied
    .filter(item => item.source === "server" && item.patterns.length)
    .at(-1);
  assert.equal(latestServerPattern.patterns[0].actionKey, "route:load-2");
});

test("an old failed refresh cannot delete a newer long-bot request", async () => {
  const pending = [];
  let rpcCalls = 0;
  const context = {
    window: {
      NarduSupabase: {
        configured() { return true; },
        async client() {
          return {
            rpc() {
              rpcCalls += 1;
              return new Promise(resolve => pending.push(resolve));
            },
          };
        },
      },
      NarduLongBotEngine: { setExperience() {} },
    },
    localStorage: memoryStorage(),
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  const stale = context.window.NarduRooms.loadLongBotExperience({
    refresh: true,
    playerName: "warlord",
  });
  const current = context.window.NarduRooms.loadLongBotExperience({
    refresh: true,
    playerName: "warlord",
  });
  while (pending.length < 2) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  const staleFailure = assert.rejects(stale, /stale load failed/);
  pending[0]({ data: null, error: { message: "stale load failed" } });
  await staleFailure;

  const reusedCurrent = context.window.NarduRooms.loadLongBotExperience({
    playerName: "warlord",
  });
  const supersededCurrent = assert.rejects(
    current,
    error => error?.code === "LONG_BOT_EXPERIENCE_SUPERSEDED",
  );
  assert.equal(rpcCalls, 2);
  pending[1]({
    data: [{ creditVersion: 8, contextKey: "route|fresh", actionKey: "route:fresh" }],
    error: null,
  });
  await supersededCurrent;
  const loaded = await reusedCurrent;

  assert.equal(loaded[0].actionKey, "route:fresh");
  assert.equal(rpcCalls, 2);
});

test("long-bot experience rejects old RPC generations and caches only current data", async () => {
  async function loadWith(data) {
    const localStorage = memoryStorage();
    const applied = [];
    const context = {
      window: {
        NarduApp: { getUser() { return { nickname: "warlord" }; } },
        NarduSupabase: {
          configured() { return true; },
          async client() {
            return { async rpc() { return { data, error: null }; } };
          },
        },
        NarduLongBotEngine: {
          setExperience(patterns, source) { applied.push({ patterns, source }); },
        },
      },
      localStorage,
      console: { warn() {} },
      Date,
      Math,
      JSON,
      Map,
      Uint8Array,
      TextEncoder,
      fetch,
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
      filename: "rooms-client.js",
    });
    const loaded = await context.window.NarduRooms.loadLongBotExperience();
    return { localStorage, applied, loaded };
  }

  const oldPattern = {
    creditVersion: 4,
    contextKey: "route|old",
    actionKey: "route:0>0",
  };
  const oldResult = await loadWith([oldPattern]);
  assert.equal(oldResult.loaded.length, 0);
  assert.ok(oldResult.applied.some(item => item.source === "server" && item.patterns.length === 0));
  assert.ok(oldResult.applied.some(item => item.source === "server-cache" && item.patterns.length === 0));
  assert.equal(oldResult.applied.some(item => item.patterns.length > 0), false);
  assert.equal(oldResult.localStorage.getItem("narduh-long-bot-server-experience-v15"), null);

  const currentPattern = {
    creditVersion: 8,
    contextKey: "route|current",
    actionKey: "route:12>8",
  };
  const currentResult = await loadWith([currentPattern]);
  assert.equal(currentResult.loaded[0].actionKey, currentPattern.actionKey);
  assert.equal(currentResult.applied.at(-1).source, "server");
  const cached = JSON.parse(
    currentResult.localStorage.getItem("narduh-long-bot-server-experience-v15"),
  );
  assert.equal(cached.creditVersion, 8);
  assert.equal(cached.patterns[0].creditVersion, 8);
});

test("short-bot experience accepts only the v6 policy generation", async () => {
  async function loadWith(data) {
    const localStorage = memoryStorage();
    const applied = [];
    const context = {
      window: {
        NarduApp: { getUser() { return { nickname: "tester1" }; } },
        NarduSupabase: {
          configured() { return true; },
          async client() {
            return { async rpc() { return { data, error: null }; } };
          },
        },
        NarduShortBotEngine: {
          setExperience(patterns, source) { applied.push({ patterns, source }); },
        },
      },
      localStorage,
      console: { warn() {} },
      Date,
      Math,
      JSON,
      Map,
      Uint8Array,
      TextEncoder,
      fetch,
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
      filename: "rooms-client.js",
    });
    const loaded = await context.window.NarduRooms.loadShortBotExperience();
    return { localStorage, applied, loaded };
  }

  const oldResult = await loadWith([{
    creditVersion: 4,
    contextKey: "race|old-one-pointer",
    actionKey: "risk:high",
  }]);
  assert.equal(oldResult.loaded.length, 0);
  assert.ok(oldResult.applied.some(item => item.source === "server" && item.patterns.length === 0));
  assert.ok(oldResult.applied.some(item => item.source === "server-cache" && item.patterns.length === 0));
  assert.equal(oldResult.applied.some(item => item.patterns.length > 0), false);
  assert.equal(oldResult.localStorage.getItem("narduh-short-bot-server-experience-v6"), null);

  const currentPattern = {
    creditVersion: 6,
    contextKey: "race|gammon-aware",
    actionKey: "risk:low",
  };
  const currentResult = await loadWith([currentPattern]);
  assert.equal(currentResult.loaded[0].actionKey, currentPattern.actionKey);
  assert.equal(currentResult.applied.at(-1).source, "server");
  const cached = JSON.parse(
    currentResult.localStorage.getItem("narduh-short-bot-server-experience-v6"),
  );
  assert.equal(cached.creditVersion, 6);
  assert.equal(cached.patterns[0].creditVersion, 6);
});

test("short-bot experience ignores a late response for the previous player", async () => {
  const localStorage = memoryStorage();
  const applied = [];
  const pending = new Map();
  const context = {
    window: {
      NarduApp: { getUser() { return null; } },
      NarduSupabase: {
        configured() { return true; },
        async client() {
          return {
            rpc(_name, args) {
              return new Promise(resolve => pending.set(args.p_player_name, resolve));
            },
          };
        },
      },
      NarduShortBotEngine: {
        setExperience(patterns, source) { applied.push({ patterns, source }); },
      },
    },
    localStorage,
    console: { warn() {} },
    Date,
    Math,
    JSON,
    Map,
    Promise,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  const first = context.window.NarduRooms.loadShortBotExperience({ playerName: "tester1" });
  while (!pending.has("tester1")) await new Promise(resolve => setImmediate(resolve));
  const second = context.window.NarduRooms.loadShortBotExperience({ playerName: "warlord" });
  while (!pending.has("warlord")) await new Promise(resolve => setImmediate(resolve));
  pending.get("warlord")({ data: [{
    creditVersion: 6,
    contextKey: "contact|warlord",
    actionKey: "safe",
  }], error: null });
  await second;
  pending.get("tester1")({ data: [{
    creditVersion: 6,
    contextKey: "contact|tester1",
    actionKey: "stale",
  }], error: null });
  await first;

  const nonEmpty = applied.filter(item => item.patterns.length > 0);
  assert.equal(nonEmpty.at(-1).patterns[0].contextKey, "contact|warlord");
  const cached = JSON.parse(localStorage.getItem("narduh-short-bot-server-experience-v6"));
  assert.equal(cached.playerKey, "warlord");
});

test("long-bot experience refreshes when browser storage is unavailable", async () => {
  const pattern = {
    creditVersion: 8,
    contextKey: "route|storage-unavailable",
    actionKey: "route:12>8",
  };
  const applied = [];
  let rpcCalls = 0;
  const context = {
    window: {
      NarduApp: { getUser() { return { nickname: "warlord" }; } },
      NarduSupabase: {
        configured() { return true; },
        async client() {
          return {
            async rpc() {
              rpcCalls += 1;
              return { data: [pattern], error: null };
            },
          };
        },
      },
      NarduLongBotEngine: {
        setExperience(patterns, source) { applied.push({ patterns, source }); },
      },
    },
    localStorage: {
      getItem() { throw new Error("storage unavailable"); },
      setItem() { throw new Error("storage unavailable"); },
      removeItem() { throw new Error("storage unavailable"); },
    },
    console,
    Date,
    Math,
    JSON,
    Map,
    Uint8Array,
    TextEncoder,
    fetch,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8"), context, {
    filename: "rooms-client.js",
  });

  await context.window.NarduRooms.loadLongBotExperience();
  await context.window.NarduRooms.loadLongBotExperience();

  assert.equal(rpcCalls, 2);
  const lastServerApplication = applied.filter(item => item.source === "server").at(-1);
  assert.equal(lastServerApplication.patterns[0].actionKey, pattern.actionKey);
});

for (const mode of ['bot', 'remote']) {
  test(mode + ' limited match carries a bank, starts Crawford without a modal and persists the next opening', async t => {
    const h = finishedGameContext({ mode, match: true, autoFinish: false, guest: true });
    const { controller, document, roomCalls } = h;
    t.after(controller.__test.clearAll);
    const first = controller.getState();
    first.turn = 'white';
    controller.__test.renderPlayerStats();
    assert.equal(first.matchClock.active, 'white');
    first.matchClock.at -= 12000;
    controller.__test.renderPlayerStats();
    controller.__test.renderPlayerStats();
    assert.equal(roomCalls.warnings, 1);
    assert.equal(document.getElementById('clock-warning').hidden, false);
    await document.getElementById('resign-flag').click();
    assert.match(document.getElementById('resign-score').textContent, /Марс.+0 : 2/);
    await document.getElementById('resign-cancel').click();
    assert.equal(first.winner, null);
    await document.getElementById('resign-flag').click();
    await document.getElementById('resign-game').click();
    assert.equal(document.getElementById('game-over'), null);
    assert.equal(first.history[0].gameResign, true);
    assert.equal(first.matchScore.dark, 2);
    assert.equal(first.matchClock.active, null);
    assert.ok(first.matchClock.white <= 116000);
    assert.equal(document.getElementById('clock-warning').hidden, true);
    await new Promise(resolve => setTimeout(resolve, 320));
    const next = controller.getState();
    assert.notEqual(next.startedAt, first.startedAt);
    assert.equal(next.phase, 'opening');
    assert.equal(next.matchScore.dark, 2);
    assert.equal(next.matchScore.recordedWinner, null);
    assert.equal(next.cube.crawford, true);
    assert.equal(next.matchClock.white, first.matchClock.white);
    assert.equal(next.matchClock.dark, 120000);
    assert.ok(roomCalls.putCalls >= 1);
    assert.equal(document.getElementById('game-over'), null);
    assert.equal(roomCalls.lobby, 0);
  });
}

test('match surrender from the flag ends the entire match with a single final dialog', async t => {
  const { controller, document } = finishedGameContext({ match: true, autoFinish: false, guest: true });
  t.after(controller.__test.clearAll);
  const state = controller.getState();
  state.matchScore.white = 1;
  await document.getElementById('resign-flag').click();
  await document.getElementById('resign-match').click();
  assert.equal(state.history[0].matchResign, true);
  assert.equal(state.matchScore.dark, 3);
  assert.equal(state.matchScore.white, 1);
  assert.ok(document.getElementById('game-over'));
  assert.equal(document.getElementById('resign-flag').hidden, true);
});

for (const mode of ['bot', 'remote']) {
  test(mode + ' server timeout supersedes a last-moment game resignation even with the same winner', async t => {
    const { context, controller, document, roomCalls } = finishedGameContext({ mode, match: true, autoFinish: false, guest: true });
    t.after(controller.__test.clearAll);
    const first = controller.getState();
    first.turn = 'white';
    controller.__test.renderPlayerStats();
    const official = JSON.parse(JSON.stringify(first));
    const cube = context.window.NarduCube;
    assert.ok(cube.syncMatchClock(official, official, first.matchClock.at + 128000, 120));
    context.window.NarduRooms.finishRoomGame = async () => { throw Object.assign(new Error('expired'), { status: 409 }); };
    context.window.NarduRooms.getGameState = async () => ({ state: official, version: 5 });
    controller.__test.resignGame('game');
    await new Promise(resolve => setTimeout(resolve, 40));
    const final = controller.getState();
    assert.equal(final.history[0].matchTimeout, true);
    assert.equal(final.matchScore.dark, 3);
    assert.equal(final.matchClock.white, 0);
    assert.equal(roomCalls.putCalls, 0);
    assert.ok(document.getElementById('game-over'));
    assert.equal(document.getElementById('match-next-retry').hidden, true);
  });
}

test('resign dialog survives an extra move, but expires when the loss changes', async t => {
  const { controller, document } = finishedGameContext({ mode: 'remote', match: true, autoFinish: false, guest: true });
  t.after(controller.__test.clearAll);
  const state = controller.getState();
  const dialog = document.getElementById('match-resign');
  await document.getElementById('resign-flag').click();
  state.history.unshift({ color: 'dark', from: 13, to: 14, die: 1 });
  controller.render();
  assert.equal(dialog.open, true);
  state.off.white = 1;
  controller.render();
  assert.equal(dialog.open, false);
  await document.getElementById('resign-game').click();
  assert.equal(state.winner, null);
});
