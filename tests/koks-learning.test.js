const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const EXPERIENCE_KEY = "narduh-long-bot-experience-v8";

function learnSingleLoss(resultType) {
  const values = new Map();
  const localStorage = {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
  const context = {
    window: {
      localStorage,
      NarduLongBotEngine: { version: "long-analytic-v30", setExperience() {} },
    },
    console,
    Date,
    Math,
  };
  context.window.window = context.window;
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, "strong-bot.js"), "utf8"),
    context,
    { filename: "strong-bot.js" },
  );

  context.window.NarduStrongBot.learnFromGame({
    winner: "white",
    resultType,
    analysis: {
      botMemory: {
        engineVersion: "long-analytic-v30",
        coverage: {
          expectedBotDecisions: 1,
          recordedBotDecisions: 1,
          recoveredBotDecisions: 0,
          complete: true,
        },
        decisions: [{
          actor: "bot",
          source: "engine",
          engineVersion: "long-analytic-v30",
          choiceCount: 2,
          experienceFrozen: true,
          experienceFingerprint: "lbe8-koks-test",
          experience: {
            contextKey: "koks-rescue|test",
            actionKey: "start:stuck",
            mistakeSeverity: 1.25,
          },
        }],
      },
    },
  }, "dark");

  return values.get(EXPERIENCE_KEY) ?? null;
}

test("long-bot outcome labels never create per-move penalties", () => {
  const normal = learnSingleLoss("normal");
  const mars = learnSingleLoss("mars");
  const koks = learnSingleLoss("koks");

  assert.equal(normal, null);
  assert.equal(mars, null);
  assert.equal(koks, null);
});

test("a winning opponent turn is not converted into long-bot credit from the result", () => {
  const values = new Map();
  const context = {
    window: {
      localStorage: {
        getItem(key) { return values.get(key) ?? null; },
        setItem(key, value) { values.set(key, String(value)); },
      },
      NarduLongBotEngine: { version: "long-analytic-v30", setExperience() {} },
    },
    console,
    Date,
    Math,
  };
  context.window.window = context.window;
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "strong-bot.js"), "utf8"), context, {
    filename: "strong-bot.js",
  });

  context.window.NarduStrongBot.learnFromGame({
    winner: "white",
    resultType: "normal",
    analysis: {
      botMemory: {
        engineVersion: "long-analytic-v30",
        coverage: {
          expectedBotDecisions: 1,
          recordedBotDecisions: 1,
          recoveredBotDecisions: 0,
          complete: true,
        },
        decisions: [
          {
            actor: "bot",
            source: "engine",
            engineVersion: "long-analytic-v30",
            choiceCount: 1,
            experienceFrozen: true,
            experienceFingerprint: "lbe8-opponent-test",
          },
          {
            actor: "opponent",
            captureVersion: 2,
            engineVersion: "long-analytic-v30",
            choiceCount: 2,
            winQuality: 2.5,
            experience: {
              contextKey: "route|opponent-win",
              actionKey: "prime:gain|block:gain",
              mistakeSeverity: 0,
            },
          },
        ],
      },
    },
  }, "dark");

  assert.equal(values.get(EXPERIENCE_KEY), undefined);
});

test("the winner's real turn is reconstructed from game history", () => {
  const context = {
    window: {
      localStorage: { getItem() { return null; }, setItem() {} },
    },
    console,
    Date,
    Math,
    setTimeout,
    clearTimeout,
  };
  context.window.window = context.window;
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "game.js"), "utf8"), context, {
    filename: "game.js",
  });
  context.NarduGame = context.window.NarduGame;
  vm.runInContext(fs.readFileSync(path.join(ROOT, "long-bot-engine.js"), "utf8"), context, {
    filename: "long-bot-engine.js",
  });
  context.NarduLongBotEngine = context.window.NarduLongBotEngine;
  vm.runInContext(fs.readFileSync(path.join(ROOT, "strong-bot.js"), "utf8"), context, {
    filename: "strong-bot.js",
  });
  const game = context.window.NarduGame;
  const state = game.initialState("long");
  game.decideOpeningRoll(state, {
    id: "player", name: "Player", color: "white", die: 6,
  }, {
    id: "bot", name: "Bot", color: "dark", die: 1,
  });
  game.startOpeningTurn(state);
  game.applyRoll(state, [6, 1]);
  state.history.unshift({
    color: "white",
    roll: "6:1",
    openingMove: true,
    at: new Date().toISOString(),
  });
  const sequence = game.bestMoveSequences(state, "white")[0];
  sequence.forEach(move => game.applyMove(state, move.from, move.die, { autoEnd: false }));
  state.winner = "white";
  state.phase = "over";

  const captured = context.window.NarduStrongBot.captureOpponentDecisions(state, "dark");
  assert.equal(captured.length, 1);
  assert.equal(captured[0].actor, "opponent");
  assert.equal(captured[0].captureVersion, 2);
  assert.equal(captured[0].color, "white");
  assert.equal(captured[0].selected.moves.length, sequence.length);
  assert.match(captured[0].experience.actionKey, /prime:/);
});

test("winner reconstruction preserves destinations and bear-off moves", () => {
  const context = {
    window: {
      localStorage: { getItem() { return null; }, setItem() {} },
    },
    console,
    Date,
    Math,
    setTimeout,
    clearTimeout,
  };
  context.window.window = context.window;
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "game.js"), "utf8"), context, {
    filename: "game.js",
  });
  context.NarduGame = context.window.NarduGame;
  vm.runInContext(fs.readFileSync(path.join(ROOT, "long-bot-engine.js"), "utf8"), context, {
    filename: "long-bot-engine.js",
  });
  context.NarduLongBotEngine = context.window.NarduLongBotEngine;
  vm.runInContext(fs.readFileSync(path.join(ROOT, "strong-bot.js"), "utf8"), context, {
    filename: "strong-bot.js",
  });

  const game = context.window.NarduGame;
  const seed = game.initialState("long");
  seed.points = {
    2: { color: "white", count: 1 },
    12: { color: "dark", count: 15 },
  };
  seed.off = { white: 14, dark: 0 };
  seed.score = { white: 0, dark: 0 };
  seed.winner = null;
  seed.resultType = null;
  seed.phase = "roll";
  seed.turn = "white";
  seed.firstMoveDone = { white: true, dark: true };
  game.initialState = () => JSON.parse(JSON.stringify(seed));

  const finalState = {
    ...JSON.parse(JSON.stringify(seed)),
    winner: "white",
    resultType: "normal",
    phase: "over",
    history: [
      { color: "white", from: 1, to: "снято", die: 2 },
      { color: "white", from: 2, to: 1, die: 1 },
      { color: "white", roll: "1:2" },
    ],
  };

  const captured = context.window.NarduStrongBot.captureOpponentDecisions(
    finalState,
    "dark",
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0].captureVersion, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(captured[0].selected.moves)),
    [
      { from: 2, to: 1, die: 1, bearOff: false },
      { from: 1, to: 0, die: 2, bearOff: true },
    ],
  );
  assert.equal(captured[0].selected.features.offGain, 1);
  assert.equal(captured[0].selected.features.bearOffMoves, 1);
  assert.equal(captured[0].selected.features.routeSignature, "7>7+7>8");
  assert.match(captured[0].experience.actionKey, /off:yes/);
});

test("the v34 opponent-memory RPC preserves severity and valid winning examples", () => {
  const schema = fs.readFileSync(path.join(ROOT, "supabase/schema.sql"), "utf8");
  const severityMigration = fs.readFileSync(
    path.join(ROOT, "supabase/long-bot-result-severity-v15.sql"),
    "utf8",
  );
  const migration = fs.readFileSync(
    path.join(ROOT, "supabase/long-bot-strategy-v34.sql"),
    "utf8",
  );
  const severityOrder = /when result_type = 'koks' then 1\.5\s+when result_type = 'mars' then 0\.75/;
  const rpcDefinition = /create or replace function public\.get_long_bot_experience_patterns\([\s\S]*?\n\$\$;/;

  assert.match(schema, severityOrder);
  assert.match(severityMigration, severityOrder);
  assert.match(migration, severityOrder);
  assert.equal(migration.match(rpcDefinition)?.[0], schema.match(rpcDefinition)?.[0]);
  assert.match(migration, /^begin;/m);
  assert.match(migration, /p_player_name text default null/);
  assert.match(migration, /then 3\s+else 1\s+end as player_weight/);
  assert.match(migration, /captureVersion/);
  assert.match(migration, /actor = 'opponent'[\s\S]*?capture_version >= 2[\s\S]*?choice_count > 1/);
  assert.match(migration, /as successful/);
  assert.match(migration, /as win_weight/);
  assert.match(migration, /'creditVersion', 8/);
  assert.match(migration, /^commit;/m);
});

test("production entry points cache-bust every current bot dependency", () => {
  const room = fs.readFileSync(path.join(ROOT, "room.html"), "utf8");
  const lobby = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const login = fs.readFileSync(path.join(ROOT, "login.html"), "utf8");
  const register = fs.readFileSync(path.join(ROOT, "register.html"), "utf8");
  const settings = fs.readFileSync(path.join(ROOT, "settings.html"), "utf8");
  const homegate = fs.readFileSync(path.join(ROOT, "homegate.html"), "utf8");
  const version = "20260916-long-bot-v35-v37";
  const botRuntimeVersion = "20261222-fence-attack-70cabec1";

  assert.match(room, new RegExp(`long-bot-engine\\.js\\?v=${botRuntimeVersion}`));
  assert.match(room, new RegExp(`strong-bot\\.js\\?v=${botRuntimeVersion}`));
  assert.match(room, new RegExp(`long-bot-worker-client\\.js\\?v=${botRuntimeVersion}`));
  assert.match(room, new RegExp(`rooms-client\\.js\\?v=${botRuntimeVersion}`));
  assert.match(room, new RegExp(`supabase-client\\.js\\?v=${version}`));
  assert.match(room, new RegExp("game-controller\\.js\\?v=" + botRuntimeVersion));
  const neuralVersion = "20260920-neuro-teacher-gate-v1";
  assert.match(room, new RegExp(`lib/long-bot-neural\\.js\\?v=${neuralVersion}`));
  assert.match(room, new RegExp(`lib/long-bot-neural-v2\\.js\\?v=${neuralVersion}`));
  assert.match(room, new RegExp(`vendor/long-neural/model-v2\\.js\\?v=${neuralVersion}`));
  assert.match(room, new RegExp(`long-neural-bot\\.js\\?v=${botRuntimeVersion}`));
  assert.doesNotMatch(room, /vendor\/long-neural\/model\.js/);
  assert.match(lobby, new RegExp(`rooms-client\\.js\\?v=${botRuntimeVersion}`));
  assert.match(lobby, new RegExp(`supabase-client\\.js\\?v=${version}`));
  [login, register, settings, homegate].forEach(source => {
    assert.match(source, new RegExp(`supabase-client\\.js\\?v=${version}`));
  });
});

test("Pages deploy tests Node 24 builds without marketplace action resolution", () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, ".github/workflows/pages.yml"),
    "utf8",
  );

  assert.match(workflow, /git clone --depth=1 --branch v4 https:\/\/github\.com\/actions\/setup-node\.git/);
  assert.match(workflow, /uses: \.\/\.local-actions\/setup-node/);
  assert.match(workflow, /node-version: '24'/);
  assert.match(workflow, /npm ci\s+npm test\s+npm run build/);
  assert.doesNotMatch(workflow, /^\s*uses:\s+[\w.-]+\/[\w.-]+@/m);
});
