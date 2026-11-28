const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
let cachedBrowserEngine = null;

function loadBrowserEngine() {
  if (cachedBrowserEngine) return cachedBrowserEngine;
  require("../scripts/build-long-bot-engine")();
  const context = {
    window: {},
    console,
    Date,
    Math,
    setTimeout,
    clearTimeout,
  };
  context.window.window = context.window;
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "game.js"), "utf8"), context, { filename: "game.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "long-bot-engine.js"), "utf8"), context, { filename: "long-bot-engine.js" });
  cachedBrowserEngine = {
    game: context.window.NarduGame,
    engine: context.window.NarduLongBotEngine,
  };
  return cachedBrowserEngine;
}

function longState(points, overrides = {}) {
  return {
    variant: "long",
    phase: "move",
    turn: "dark",
    dice: [2, 3],
    rolled: [2, 3],
    points,
    off: { white: 0, dark: 0 },
    bar: { white: 0, dark: 0 },
    score: { white: 0, dark: 0 },
    turnMoves: [],
    history: [],
    headPlayedThisTurn: { white: false, dark: false },
    firstMoveDone: { white: true, dark: true },
    ...overrides,
  };
}

function tacticalThreatState() {
  return longState({
    4: { color: "dark", count: 1 },
    7: { color: "dark", count: 3 },
    8: { color: "white", count: 1 },
    9: { color: "white", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "dark", count: 1 },
    12: { color: "dark", count: 8 },
    14: { color: "white", count: 1 },
    15: { color: "dark", count: 1 },
    18: { color: "dark", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "white", count: 1 },
    24: { color: "white", count: 9 },
  }, {
    dice: [6, 5],
    rolled: [6, 5],
  });
}

test("hard long engine is installed in browser bundle", () => {
  const { engine } = loadBrowserEngine();
  assert.equal(typeof engine.plan, "function");
  assert.equal(typeof engine.rank, "function");
  assert.equal(typeof engine.describeSequence, "function");
  assert.equal(typeof engine.evaluateState, "function");
  assert.equal(typeof engine.consumeLastDecision, "function");
  assert.equal(typeof engine.setExperience, "function");
  assert.equal(typeof engine.experienceSize, "function");
  assert.deepEqual(JSON.parse(JSON.stringify(engine.productionOptions)), {
    strategyProfile: "v26",
    maxCandidates: 64,
    analysisNodeBudget: 480,
  });
});

test("v20 prime metrics value blocked checkers rather than empty board patterns", async () => {
  const metrics = await import(pathToFileURL(path.join(ROOT, "bot-engine/long/metrics.ts")).href);
  const threePointPrime = longState({
    24: { color: "white", count: 10 },
    23: { color: "dark", count: 1 },
    22: { color: "dark", count: 2 },
    21: { color: "dark", count: 1 },
  });
  const fivePointPrime = longState({
    ...threePointPrime.points,
    20: { color: "dark", count: 1 },
    19: { color: "dark", count: 1 },
  });
  const nobodyBehind = longState({
    23: { color: "dark", count: 1 },
    22: { color: "dark", count: 2 },
    21: { color: "dark", count: 1 },
    18: { color: "white", count: 10 },
  });

  assert.ok(metrics.blockingPrimeScore(threePointPrime, "dark") > 0);
  assert.ok(
    metrics.blockingPrimeScore(fivePointPrime, "dark")
      > metrics.blockingPrimeScore(threePointPrime, "dark") * 2,
  );
  assert.equal(metrics.blockingPrimeScore(nobodyBehind, "dark"), 0);
  assert.ok(
    metrics.opponentMoveBlockScore(fivePointPrime, "dark")
      > metrics.opponentMoveBlockScore(threePointPrime, "dark"),
  );
});

test("v25 prime value saturates once six consecutive points block every roll", async () => {
  const metrics = await import(pathToFileURL(path.join(ROOT, "bot-engine/long/metrics.ts")).href);
  const sixPointPrime = longState({
    24: { color: "white", count: 10 },
    23: { color: "dark", count: 1 },
    22: { color: "dark", count: 2 },
    21: { color: "dark", count: 1 },
    20: { color: "dark", count: 1 },
    19: { color: "dark", count: 1 },
    18: { color: "dark", count: 1 },
  });
  const eightPointPrime = longState({
    ...sixPointPrime.points,
    17: { color: "dark", count: 1 },
    16: { color: "dark", count: 1 },
  });

  assert.equal(metrics.blockingPrimeRun(sixPointPrime, "dark"), 6);
  assert.equal(metrics.blockingPrimeRun(eightPointPrime, "dark"), 8);
  assert.ok(
    metrics.blockingPrimeScore(eightPointPrime, "dark")
      <= metrics.blockingPrimeScore(sixPointPrime, "dark"),
  );
});

test("head safety and blocking metrics cover every landing die from one through six", async () => {
  const metrics = await import(pathToFileURL(path.join(ROOT, "bot-engine/long/metrics.ts")).href);
  const exposed = longState({
    12: { color: "dark", count: 12 },
    24: { color: "white", count: 12 },
  });

  for (let die = 1; die <= 6; die += 1) {
    const protectedLandings = longState({
      ...exposed.points,
      [metrics.LONG_PATHS.white[die]]: { color: "white", count: 1 },
      [metrics.LONG_PATHS.dark[die]]: { color: "white", count: 1 },
    });

    assert.ok(
      metrics.headLandingSupportScore(protectedLandings, "white")
        > metrics.headLandingSupportScore(exposed, "white"),
      `die ${die} must improve own head support`,
    );
    assert.ok(
      metrics.opponentHeadBlockScore(protectedLandings, "white")
        > metrics.opponentHeadBlockScore(exposed, "white"),
      `die ${die} must strengthen the opponent-head block`,
    );
    assert.ok(
      metrics.opponentHeadFreedomRisk(protectedLandings, "white")
        < metrics.opponentHeadFreedomRisk(exposed, "white"),
      `die ${die} must reduce opponent head freedom`,
    );
    assert.ok(
      metrics.headLandingBreakRisk(protectedLandings, exposed, "white") > 0,
      `die ${die} must register when its landing anchor is broken`,
    );
  }
});

test("opponent head barrier grows monotonically across adjacent own points", async () => {
  const metrics = await import(pathToFileURL(path.join(ROOT, "bot-engine/long/metrics.ts")).href);
  const threePointBarrier = longState({
    9: { color: "white", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 12 },
  });
  const fourPointBarrier = longState({
    ...threePointBarrier.points,
    8: { color: "white", count: 1 },
  });

  const threePointScore = metrics.opponentHeadFenceBarrierScore(
    threePointBarrier,
    "white",
  );
  const fourPointScore = metrics.opponentHeadFenceBarrierScore(
    fourPointBarrier,
    "white",
  );

  assert.ok(threePointScore > 0);
  assert.ok(fourPointScore > threePointScore);
});

test("v25 reply analysis covers all four reserved candidates and expands doubles", async () => {
  const { game } = loadBrowserEngine();
  const analysis = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/analysis.ts"),
  ).href);
  const adapterModule = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/nardu-game-adapter.ts"),
  ).href);
  const evaluator = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/evaluator.ts"),
  ).href);
  const adapter = adapterModule.createNarduGameAdapter(game);
  const state = tacticalThreatState();
  const candidates = [];
  const positions = new Set();
  for (const sequence of adapter.legalSequences(state, "dark")) {
    const after = adapter.applySequence(state, sequence, "dark");
    const key = JSON.stringify(after.points);
    if (positions.has(key)) continue;
    positions.add(key);
    candidates.push({ sequence, after, score: 0, features: {} });
    if (candidates.length === 4) break;
  }

  const ranked = analysis.analyzeOpponentReplies(
    adapter,
    "dark",
    candidates,
    evaluator.mergeWeights(),
    analysis.createAnalysisBudget(480),
    { expandDoubles: true },
  );
  const analyzed = ranked.filter(candidate => candidate.tactical);

  assert.equal(candidates.length, 4);
  assert.equal(analyzed.length, 4);
  assert.ok(analyzed.every(candidate => candidate.tactical.doublesExpanded));
  assert.ok(analyzed.every(candidate => candidate.tactical.rolls === 21));
});

test("v25 chooses the robust game-15 move across all rolls instead of hindsight dice", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    4: { color: "white", count: 1 },
    6: { color: "dark", count: 1 },
    7: { color: "dark", count: 2 },
    9: { color: "dark", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "dark", count: 2 },
    12: { color: "dark", count: 5 },
    13: { color: "white", count: 1 },
    16: { color: "dark", count: 1 },
    17: { color: "dark", count: 1 },
    18: { color: "white", count: 1 },
    19: { color: "white", count: 2 },
    20: { color: "white", count: 2 },
    21: { color: "dark", count: 1 },
    23: { color: "dark", count: 1 },
    24: { color: "white", count: 7 },
  }, {
    turn: "white",
    dice: [3, 2],
    rolled: [3, 2],
  });

  const ranked = engine.rank(state, { strategyProfile:'v25' });
  const robust = ranked.find(candidate => (
    candidate.sequence.map(move => `${move.from}:${move.die}`).join("+") === "24:2+22:3"
  ));
  const hindsight = ranked.find(candidate => (
    candidate.sequence.map(move => `${move.from}:${move.die}`).join("+") === "4:3+24:2"
  ));

  assert.equal(ranked[0], robust);
  assert.equal(robust.tactical.rolls, 21);
  assert.equal(hindsight.tactical.rolls, 21);
  assert.ok(robust.tactical.worstImpact > hindsight.tactical.worstImpact);
});

test("v20 only rewards explicitly recorded winning experience", async () => {
  const analysis = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/analysis.ts"),
  ).href);
  const descriptor = {
    contextKey: "route|h0|o2|po0|sz0|tr0|pd2",
    actionKey: "head:flat|entry:gain|trap:flat",
    familyActionKey: "head:flat|entry:gain|trap:flat",
    legacyActionKey: "head:flat|entry:gain|trap:flat",
    phase: "route",
    riskSignal: 1,
  };
  const oldNeutral = analysis.normalizeExperiencePatterns([{
    contextKey: descriptor.contextKey,
    actionKey: descriptor.actionKey,
    samples: 24,
    losses: 0,
  }]);
  const explicitWins = analysis.normalizeExperiencePatterns([{
    contextKey: descriptor.contextKey,
    actionKey: descriptor.actionKey,
    samples: 24,
    losses: 0,
    wins: 24,
    winWeight: 30,
  }]);

  assert.equal(analysis.experienceAdjustment(descriptor, oldNeutral), 0);
  assert.ok(analysis.experienceAdjustment(descriptor, explicitWins) > 0);
});

test("learned profile cannot destabilize the long engine weights", () => {
  let capturedOptions = null;
  let requestedKey = null;
  const context = {
    window: {
      localStorage: {
        getItem(key) {
          requestedKey = key;
          return JSON.stringify({
            headBlock: 1.85,
            headEscape: 2.2,
            routeControl: 1.8,
            preserveHeadLandings: 1.95,
            avoidRush: 1.75,
            avoidTowers: 1.7,
          });
        },
        setItem() {},
      },
      NarduLongBotEngine: {
        plan(_state, options) {
          capturedOptions = options;
          return [{ from: 12, die: 1 }];
        },
      },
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

  context.window.NarduStrongBot.plan(longState({
    12: { color: "dark", count: 15 },
    24: { color: "white", count: 15 },
  }, {
    dice: [1, 2],
    rolled: [1, 2],
  }));

  assert.equal(requestedKey, "narduh-strong-bot-profile-v5");
  assert.ok(capturedOptions);
  const bases = {
    opponentHeadFreedom: 48000,
    headLandingExposure: 62000,
    headRelease: 9800,
    foothold: 4300,
    homeEntry: 145000,
    rushPenalty: 12500,
    trapRisk: 62000,
    escapeGatewayRisk: 800000,
    distribution: 780,
  };
  Object.entries(bases).forEach(([key, base]) => {
    assert.ok(capturedOptions.weights[key] <= base * 1.08 + 0.001, key);
    assert.ok(capturedOptions.weights[key] >= base * 0.96 - 0.001, key);
  });
});

test("endgame plan prioritizes bearing off instead of shuffling home points", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    13: { color: "dark", count: 4 },
    14: { color: "dark", count: 3 },
    15: { color: "dark", count: 2 },
    16: { color: "dark", count: 2 },
    17: { color: "dark", count: 2 },
    18: { color: "dark", count: 2 },
  });

  const legal = game.bestMoveSequences(state, "dark").filter(sequence => sequence.length);
  const maxOff = Math.max(...legal.map(sequence => {
    const next = JSON.parse(JSON.stringify(state));
    sequence.forEach(move => game.applyMove(next, move.from, move.die, { autoEnd: false }));
    return next.off.dark;
  }));
  const plan = engine.plan(state);
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.equal(after.off.dark, maxOff);
});

test("evaluation rewards head support and penalizes trapped checkers", () => {
  const { engine } = loadBrowserEngine();
  const supported = longState({
    12: { color: "dark", count: 8 },
    11: { color: "dark", count: 2 },
    9: { color: "dark", count: 2 },
    7: { color: "dark", count: 2 },
    6: { color: "dark", count: 1 },
    24: { color: "white", count: 15 },
  });
  const trapped = longState({
    12: { color: "dark", count: 8 },
    11: { color: "white", count: 2 },
    10: { color: "white", count: 2 },
    9: { color: "white", count: 2 },
    8: { color: "white", count: 2 },
    7: { color: "white", count: 2 },
    6: { color: "white", count: 2 },
    5: { color: "dark", count: 7 },
  });

  assert.ok(engine.evaluateState(supported, "dark") > engine.evaluateState(trapped, "dark"));
});

test("v25 laggard debt rewards releasing the final head checker without a discontinuity", async () => {
  const metrics = await import(pathToFileURL(path.join(ROOT, "bot-engine/long/metrics.ts")).href);
  const before = longState({
    12: { color: "dark", count: 1 },
    18: { color: "dark", count: 14 },
    24: { color: "white", count: 15 },
  });
  const after = longState({
    7: { color: "dark", count: 1 },
    18: { color: "dark", count: 14 },
    24: { color: "white", count: 15 },
  });

  assert.ok(metrics.laggardRouteDebt(before, "dark") > 0);
  assert.ok(
    metrics.laggardRouteDebt(after, "dark")
      < metrics.laggardRouteDebt(before, "dark"),
  );
});

test("VPD3-MD7P regression escapes the point-six laggard before a developing fence closes", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    3: { color: "white", count: 1 },
    5: { color: "white", count: 1 },
    6: { color: "dark", count: 1 },
    8: { color: "dark", count: 2 },
    12: { color: "dark", count: 4 },
    15: { color: "dark", count: 2 },
    18: { color: "dark", count: 2 },
    20: { color: "dark", count: 2 },
    22: { color: "dark", count: 2 },
    24: { color: "white", count: 12 },
  }, {
    dice: [5, 2],
    rolled: [5, 2],
  });

  engine.plan(state);
  const decision = engine.consumeLastDecision();

  assert.ok(
    decision.selected.moves.some(move => Number(move.from) === 6),
    `expected the point-six checker to move, got ${JSON.stringify({
      selected: decision.selected,
      alternatives: decision.alternatives.slice(0, 8),
    })}`,
  );
  assert.ok(Number(decision.selected.features.fenceClosureDelta) > 0);
  assert.ok(Number(decision.selected.features.developingFenceEscapeAdjustment) > 0);
});

test("evaluation prefers distributed checkers over home towers before the race", () => {
  const { engine } = loadBrowserEngine();
  const balanced = longState({
    12: { color: "dark", count: 3 },
    11: { color: "dark", count: 3 },
    10: { color: "dark", count: 3 },
    9: { color: "dark", count: 3 },
    8: { color: "dark", count: 3 },
    24: { color: "white", count: 15 },
  });
  const rushed = longState({
    12: { color: "dark", count: 11 },
    11: { color: "dark", count: 1 },
    10: { color: "dark", count: 1 },
    9: { color: "dark", count: 1 },
    8: { color: "dark", count: 1 },
    24: { color: "white", count: 15 },
  });

  assert.ok(engine.evaluateState(balanced, "dark") > engine.evaluateState(rushed, "dark"));
});

test("near-home checkers are both entered before home shuffles", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    20: { color: "dark", count: 1 },
    19: { color: "dark", count: 1 },
    18: { color: "dark", count: 2 },
    16: { color: "dark", count: 3 },
    14: { color: "dark", count: 4 },
    13: { color: "dark", count: 4 },
    1: { color: "white", count: 8 },
    2: { color: "white", count: 7 },
  }, {
    dice: [1, 2],
    rolled: [1, 2],
  });

  const legal = game.bestMoveSequences(state, "dark").filter(sequence => sequence.length);
  const maxHomeGain = Math.max(...legal.map(sequence => {
    const next = JSON.parse(JSON.stringify(state));
    sequence.forEach(move => game.applyMove(next, move.from, move.die, { autoEnd: false }));
    return countHome(next, "dark") - countHome(state, "dark");
  }));
  const plan = engine.plan(state);
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.equal(countHome(after, "dark") - countHome(state, "dark"), maxHomeGain);
  assert.equal(maxHomeGain, 2);
});

test("9TCS-H9F9 move 31 enters a checker instead of shuffling inside home", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 2 },
    3: { color: "white", count: 5 },
    4: { color: "white", count: 2 },
    5: { color: "dark", count: 1 },
    6: { color: "white", count: 3 },
    7: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    13: { color: "dark", count: 3 },
    14: { color: "white", count: 1 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    18: { color: "dark", count: 3 },
    22: { color: "dark", count: 2 },
    23: { color: "dark", count: 3 },
    24: { color: "dark", count: 1 },
  }, {
    dice: [1, 5],
    rolled: [1, 5],
  });

  const legal = game.bestMoveSequences(state, "dark").filter(sequence => sequence.length);
  const outsideBefore = countOutsideHome(state, "dark");
  const maxOutsideReduction = Math.max(...legal.map(sequence => {
    const next = JSON.parse(JSON.stringify(state));
    sequence.forEach(move => game.applyMove(next, move.from, move.die, { autoEnd: false }));
    return outsideBefore - countOutsideHome(next, "dark");
  }));

  engine.plan(state, { maxCandidates: 64, timeLimitMs: 3600 });
  const decision = engine.consumeLastDecision();
  assert.equal(maxOutsideReduction, 1);
  assert.equal(decision.selected.features.outsideReduction, maxOutsideReduction);
  assert.equal(decision.selected.features.homeShuffleMoves, 0);
  assert.ok(
    decision.selected.features.homeEntryPriorityAdjustment > 0
      || decision.selected.features.tacticalHomeProgressAdjustment > 0,
  );
  assert.ok(decision.alternatives.some(candidate => candidate.features.homeShuffleMoves > 0));
});

test("9TCS-H9F9 move 32 makes both available home entries", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 2 },
    3: { color: "white", count: 5 },
    4: { color: "white", count: 2 },
    5: { color: "dark", count: 1 },
    6: { color: "white", count: 4 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    13: { color: "dark", count: 4 },
    14: { color: "white", count: 1 },
    15: { color: "white", count: 1 },
    18: { color: "dark", count: 2 },
    21: { color: "dark", count: 1 },
    22: { color: "dark", count: 1 },
    23: { color: "dark", count: 3 },
    24: { color: "dark", count: 1 },
  }, {
    dice: [4, 3],
    rolled: [4, 3],
  });

  const legal = game.bestMoveSequences(state, "dark").filter(sequence => sequence.length);
  const outsideBefore = countOutsideHome(state, "dark");
  const maxOutsideReduction = Math.max(...legal.map(sequence => {
    const next = JSON.parse(JSON.stringify(state));
    sequence.forEach(move => game.applyMove(next, move.from, move.die, { autoEnd: false }));
    return outsideBefore - countOutsideHome(next, "dark");
  }));

  engine.plan(state, { maxCandidates: 64, timeLimitMs: 3600 });
  const decision = engine.consumeLastDecision();
  assert.equal(maxOutsideReduction, 2);
  assert.equal(decision.selected.features.outsideReduction, maxOutsideReduction);
  assert.equal(decision.selected.features.homeShuffleMoves, 0);
});

test("8KSQ-PUEY move 11 compares home entry with the newly reserved fence replies", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    5: { color: "white", count: 1 },
    6: { color: "white", count: 1 },
    7: { color: "dark", count: 1 },
    8: { color: "white", count: 1 },
    9: { color: "dark", count: 2 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 7 },
    17: { color: "dark", count: 1 },
    19: { color: "white", count: 1 },
    20: { color: "white", count: 1 },
    21: { color: "dark", count: 1 },
    22: { color: "white", count: 2 },
    23: { color: "dark", count: 2 },
    24: { color: "white", count: 6 },
  }, {
    dice: [3, 5],
    rolled: [3, 5],
  });

  const ranked = engine.rank(state, { maxCandidates:64 });
  const selected = ranked[0];
  const outside = ranked.find(c => c.sequence.map(m => `${m.from}:${m.die}`).join('+') === '7:3+12:5');
  assert.ok(outside, 'route development remains a legal analyzed alternative');
  assert.equal(outside.features.homeEntryMoves, 0);
  assert.ok(outside.features.unsupportedHomeDebtAfter < selected.features.unsupportedHomeDebtAfter);
  assert.equal(selected.tactical.fenceReplyCoverage, true);
  assert.equal(selected.tactical.rolls, 21);
  assert.equal(selected.tactical.distributionWeight, 36);
  // The old leading-two sampler hid the route alternative's dangerous replies.
  // Entry may win only after comparing both boards with the same fence coverage.
  assert.equal(selected.tactical.plies, 4);
  assert.equal(outside.tactical.plies, 4);
  assert.ok(selected.tactical.recoveryWorst > outside.tactical.recoveryWorst);
  assert.ok(selected.tactical.continuationWorst > outside.tactical.continuationWorst);
  assert.ok(selected.tactical.continuationTailRisk > outside.tactical.continuationTailRisk);

});

test("8KSQ-PUEY move 12 retains outside development after comparing fence replies", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    5: { color: "white", count: 1 },
    6: { color: "white", count: 1 },
    7: { color: "dark", count: 1 },
    8: { color: "white", count: 1 },
    9: { color: "dark", count: 3 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 6 },
    17: { color: "dark", count: 1 },
    18: { color: "dark", count: 1 },
    19: { color: "white", count: 2 },
    20: { color: "white", count: 2 },
    21: { color: "dark", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "dark", count: 1 },
    24: { color: "white", count: 5 },
  }, {
    dice: [1, 6],
    rolled: [1, 6],
  });

  const ranked = engine.rank(state, { maxCandidates:64 });
  const selected = ranked[0];
  const home = ranked.find(c => c.sequence.map(m => `${m.from}:${m.die}`).join('+') === '9:6+17:1');
  assert.ok(home, 'the home shuffle remains in the comparison');
  assert.deepEqual(JSON.parse(JSON.stringify(selected.sequence.map(({from,to,die}) => ({from,to,die})))), [
    { from:9, to:3, die:6 }, { from:3, to:2, die:1 },
  ]);
  assert.equal(selected.features.homeShuffleMoves, 0);
  assert.equal(selected.features.outsidePipGain, 7);
  assert.equal(selected.features.prospectiveFenceExtensionAfter, home.features.prospectiveFenceExtensionAfter);
  assert.equal(selected.features.unsupportedHomeDebtAfter, home.features.unsupportedHomeDebtAfter);
  assert.equal(selected.tactical.fenceReplyCoverage, true);
  assert.equal(selected.tactical.plies, 4);
  assert.equal(home.tactical.plies, 4);
  assert.ok(selected.tactical.expectedEquity > home.tactical.expectedEquity);
  assert.ok(selected.tactical.lowerTailEquity > home.tactical.lowerTailEquity);

});

test("ZQBE-SM3L move 37 distributes the route instead of building a six-checker tower", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    2: { color: "dark", count: 1 },
    3: { color: "white", count: 7 },
    4: { color: "white", count: 1 },
    5: { color: "white", count: 2 },
    6: { color: "white", count: 3 },
    13: { color: "white", count: 1 },
    15: { color: "dark", count: 1 },
    16: { color: "dark", count: 5 },
    17: { color: "dark", count: 3 },
    18: { color: "dark", count: 1 },
    22: { color: "dark", count: 2 },
    23: { color: "dark", count: 2 },
  }, {
    dice: [4, 6],
    rolled: [4, 6],
  });

  engine.plan(state, { maxCandidates: 64, timeLimitMs: 3600 });
  const decision = engine.consumeLastDecision();
  assert.ok(decision.selected.features.maxRouteTowerAfter <= 5);
  assert.ok(decision.selected.features.outsidePipGain >= 9);
  assert.ok(!decision.selected.moves.some(move => move.to === 16));
});

test("ZQBE-SM3L move 39 advances the laggard instead of growing a seven-checker tower", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    2: { color: "dark", count: 1 },
    3: { color: "white", count: 7 },
    4: { color: "white", count: 2 },
    5: { color: "white", count: 1 },
    6: { color: "white", count: 2 },
    14: { color: "dark", count: 1 },
    15: { color: "dark", count: 1 },
    16: { color: "dark", count: 6 },
    17: { color: "dark", count: 3 },
    18: { color: "dark", count: 2 },
    23: { color: "dark", count: 1 },
  }, {
    dice: [4, 3],
    rolled: [4, 3],
    off: { white: 2, dark: 0 },
  });

  engine.plan(state, { maxCandidates: 64, timeLimitMs: 3600 });
  const decision = engine.consumeLastDecision();
  assert.ok(decision.selected.moves.some(move => Number(move.from) === 2));
  assert.ok(!decision.selected.moves.some(move => [16, 17, 18].includes(Number(move.from))));
  const singleCheckerRush = decision.alternatives.find(candidate => (
    candidate.moves.some(move => Number(move.from) === 22 && Number(move.die) === 3)
  ));
  assert.ok(singleCheckerRush);
  assert.ok(
    decision.selected.tactical.recoveryTailRisk > singleCheckerRush.tactical.recoveryTailRisk,
  );
  assert.ok(
    decision.selected.tactical.recoveryExpected > singleCheckerRush.tactical.recoveryExpected,
  );
  assert.equal(decision.selected.features.maxRouteTowerAfter, 6);
  assert.equal(decision.selected.features.outsidePipGain, 7);
  assert.equal(decision.selected.features.strategyProfile, "v26");
});

test("ZQBE-SM3L move 40 keeps advancing outside instead of shuffling inside home", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 2 },
    2: { color: "dark", count: 1 },
    3: { color: "white", count: 7 },
    4: { color: "white", count: 4 },
    14: { color: "dark", count: 1 },
    15: { color: "dark", count: 1 },
    16: { color: "dark", count: 7 },
    17: { color: "dark", count: 3 },
    18: { color: "dark", count: 2 },
  }, {
    dice: [4, 1],
    rolled: [4, 1],
    off: { white: 2, dark: 0 },
  });

  engine.plan(state, { maxCandidates: 64, timeLimitMs: 3600 });
  const decision = engine.consumeLastDecision();
  assert.deepEqual(JSON.parse(JSON.stringify(decision.selected.moves)), [
    { from: 2, to: 22, die: 4 },
    { from: 22, to: 21, die: 1 },
  ]);
  assert.equal(decision.selected.features.homeShuffleMoves, 0);
  assert.equal(decision.selected.features.outsidePipGain, 5);
  assert.equal(decision.selected.features.strategyProfile, "v26");
});

test("48RU-XSRE enters both available checkers instead of shuffling inside home", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 2 },
    2: { color: "white", count: 5 },
    3: { color: "white", count: 1 },
    4: { color: "white", count: 3 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "white", count: 2 },
    13: { color: "dark", count: 1 },
    14: { color: "dark", count: 2 },
    15: { color: "dark", count: 1 },
    18: { color: "dark", count: 2 },
    20: { color: "dark", count: 4 },
    21: { color: "dark", count: 3 },
    22: { color: "dark", count: 1 },
    24: { color: "dark", count: 1 },
  }, {
    dice: [2, 6],
    rolled: [2, 6],
  });

  const ranked = engine.rank(state, {
    strategyProfile: "v21",
    maxCandidates: 64,
    analysisNodeBudget: 480,
  });
  const plan = Array.from(ranked[0].sequence, move => `${move.from}:${move.die}`);

  assert.deepEqual(new Set(plan), new Set(["20:2", "22:6"]));
  assert.equal(ranked[0].features.outsideReduction, 2);
  assert.equal(ranked[0].features.homeShuffleMoves, 0);
  assert.deepEqual(
    new Set(ranked.filter(candidate => candidate.tactical).map(candidate => candidate.tactical.plies)),
    new Set([4]),
  );
});

test("48RU-XSRE preserves the escape gateway instead of helping the opponent extend a fence", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    6: { color: "dark", count: 1 },
    7: { color: "dark", count: 3 },
    8: { color: "dark", count: 1 },
    9: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 10 },
    16: { color: "white", count: 1 },
    19: { color: "white", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "white", count: 1 },
    24: { color: "white", count: 9 },
  }, {
    dice: [2, 3],
    rolled: [2, 3],
  });

  const ranked = engine.rank(state, {
    strategyProfile: "v21",
    maxCandidates: 64,
    analysisNodeBudget: 480,
  });
  const plan = Array.from(ranked[0].sequence, move => `${move.from}:${move.die}`);

  assert.deepEqual(plan, ["12:2", "10:3"]);
  assert.ok(ranked[0].features.fenceClosureDelta > -6);
  assert.ok(ranked[0].features.escapeGatewayDelta >= 0);
  assert.deepEqual(
    new Set(ranked.filter(candidate => candidate.tactical).map(candidate => candidate.tactical.plies)),
    new Set([4]),
  );
});

test("CYPN-CS7P keeps equivalent move orders out of tactical beam slots", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    2: { color: "dark", count: 1 },
    3: { color: "white", count: 1 },
    4: { color: "white", count: 1 },
    5: { color: "white", count: 1 },
    6: { color: "dark", count: 3 },
    7: { color: "dark", count: 4 },
    9: { color: "white", count: 1 },
    12: { color: "dark", count: 5 },
    16: { color: "dark", count: 1 },
    17: { color: "white", count: 1 },
    19: { color: "white", count: 2 },
    20: { color: "white", count: 1 },
    21: { color: "white", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "white", count: 1 },
    24: { color: "white", count: 4 },
  }, {
    dice: [6, 3],
    rolled: [6, 3],
  });

  const ranked = engine.rank(state, {
    strategyProfile: "v25",
    maxCandidates: 64,
    analysisNodeBudget: 480,
  });

  assert.ok(ranked.length >= 1);
  assert.ok(ranked.every(candidate => candidate.tactical));
  assert.deepEqual(
    new Set(ranked.map(candidate => candidate.tactical.plies)),
    new Set([4]),
  );
  const positions = ranked.map(candidate => JSON.stringify({
    points: candidate.after.points,
    off: candidate.after.off,
  }));
  assert.equal(new Set(positions).size, ranked.length);
  assert.equal(ranked.some(candidate => candidate.tactical.equivalentPosition), false);
});

test("PRBV-GYBH turn 11 avoids a five-checker tower behind a developing fence", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    4: { color: "dark", count: 2 },
    6: { color: "dark", count: 1 },
    7: { color: "white", count: 1 },
    8: { color: "dark", count: 1 },
    9: { color: "dark", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 6 },
    13: { color: "white", count: 1 },
    15: { color: "dark", count: 1 },
    16: { color: "white", count: 1 },
    18: { color: "white", count: 1 },
    19: { color: "dark", count: 1 },
    20: { color: "white", count: 1 },
    21: { color: "white", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "dark", count: 2 },
    24: { color: "white", count: 6 },
  }, {
    dice: [5, 5, 5, 5],
    rolled: [5, 5, 5, 5],
  });

  const ranked = engine.rank(state, {
    strategyProfile: "v25",
    maxCandidates: 64,
    analysisNodeBudget: 480,
  });

  assert.ok(ranked.length > 1);
  assert.ok(
    Number(ranked[0].features.maxRouteTowerAfter || 0) <= 4,
    JSON.stringify(ranked[0]),
  );
  assert.ok(
    ranked[0].sequence.filter(move => move.to === 23).length <= 2,
    JSON.stringify(ranked[0].sequence),
  );
});

test("latent-trap distribution cannot override unbounded tactical or total loss", async () => {
  const { prioritizeLatentTrapDistribution } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const state = longState({
    12: { color: "dark", count: 4 },
    24: { color: "white", count: 4 },
  });
  const features = {
    opponentFenceRunBefore: 3,
    trapBefore: 120,
    maxRouteTowerAfter: 5,
    primeScoreGain: 0,
    opponentMoveBlockGain: 0,
    distributionDelta: -10,
    headGain: 0,
    outsideReduction: 0,
    outsidePipGain: 10,
    homeShuffleMoves: 0,
    outsideDevelopmentMoves: 2,
    headLandingBreak: 0,
    fenceClosureDelta: 0,
    escapeGatewayDelta: 0,
  };
  const selected = () => ({
    score: 0,
    features: { ...features },
    tactical: { expectedImpact: 0, worstImpact: 0 },
  });
  const distributed = overrides => ({
    score: -200000000,
    features: {
      ...features,
      maxRouteTowerAfter: 4,
      distributionDelta: 0,
    },
    tactical: { expectedImpact: -30000000, worstImpact: -65000000 },
    ...overrides,
  });

  const withinBounds = selected();
  const acceptable = distributed({});
  assert.equal(
    prioritizeLatentTrapDistribution(state, "dark", [withinBounds, acceptable])[0],
    acceptable,
  );

  const tacticalBound = selected();
  const tacticallyUnbounded = distributed({
    tactical: { expectedImpact: -30000001, worstImpact: -65000000 },
  });
  assert.equal(
    prioritizeLatentTrapDistribution(state, "dark", [tacticalBound, tacticallyUnbounded])[0],
    tacticalBound,
  );

  const totalBound = selected();
  const totallyUnbounded = distributed({ score: -240000001 });
  assert.equal(
    prioritizeLatentTrapDistribution(state, "dark", [totalBound, totallyUnbounded])[0],
    totalBound,
  );
});

test("v19 reserves a fifth-place home entry for reply analysis", async () => {
  const { reserveHomeEntryForTacticalAnalysis } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const state = longState({
    1: { color: "dark", count: 2 },
    3: { color: "white", count: 5 },
    4: { color: "white", count: 2 },
    5: { color: "dark", count: 1 },
    6: { color: "white", count: 3 },
    7: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    13: { color: "dark", count: 3 },
    14: { color: "white", count: 1 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    18: { color: "dark", count: 3 },
    22: { color: "dark", count: 2 },
    23: { color: "dark", count: 3 },
    24: { color: "dark", count: 1 },
  }, {
    dice: [1, 5],
    rolled: [1, 5],
  });
  const candidate = (
    id,
    score,
    outsideReduction,
    homeShuffleMoves,
    experienceAdjustment = 0,
  ) => ({
    id,
    score,
    experienceAdjustment,
    features: {
      outsideReduction,
      homeShuffleMoves,
      trapDelta: 0,
      fenceClosureDelta: 0,
      escapeGatewayDelta: 0,
      maxRouteTowerAfter: 3,
    },
  });
  const ranked = [
    candidate("shuffle-1", 10000000, 0, 1),
    candidate("shuffle-2", 9700000, 0, 1),
    candidate("shuffle-3", 9400000, 0, 1),
    candidate("shuffle-4", 9100000, 0, 1),
    candidate("entry", 8500000, 1, 0),
    candidate("other", 8300000, 0, 0),
  ];

  const reserved = reserveHomeEntryForTacticalAnalysis(state, "dark", ranked, 4);
  assert.equal(reserved.length, ranked.length);
  assert.equal(reserved[3].id, "entry");
  assert.deepEqual(new Set(reserved), new Set(ranked));

  const boundaryEntry = candidate("boundary-entry", 8000000, 1, 0);
  const atBoundary = reserveHomeEntryForTacticalAnalysis(
    state,
    "dark",
    [...ranked.slice(0, 4), boundaryEntry, ranked[5]],
    4,
  );
  assert.equal(atBoundary[3], boundaryEntry);

  const unboundedEntry = candidate("unbounded-entry", 7999999, 1, 0);
  const beyondBoundary = reserveHomeEntryForTacticalAnalysis(
    state,
    "dark",
    [...ranked.slice(0, 4), unboundedEntry, ranked[5]],
    4,
  );
  assert.equal(beyondBoundary[3].id, "shuffle-4");
  assert.equal(beyondBoundary[4], unboundedEntry);

  const { outsideHomeCount } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/metrics.ts"),
  ).href);
  const forcedLateState = longState({
    1: { color: "dark", count: 3 },
    19: { color: "dark", count: 3 },
    13: { color: "dark", count: 9 },
  });
  assert.equal(outsideHomeCount(forcedLateState, "dark"), 6);

  const forcedSelected = candidate("forced-shuffle-1", 10000000, 0, 1);
  const forcedLeading = [
    forcedSelected,
    candidate("forced-shuffle-2", 9700000, 0, 1),
    candidate("forced-shuffle-3", 9400000, 0, 1),
    candidate("forced-shuffle-4", 9100000, 0, 1),
  ];
  const forcedOther = candidate("forced-other", 7900000, 0, 0);
  const reserveForcedEntry = entry => reserveHomeEntryForTacticalAnalysis(
    forcedLateState,
    "dark",
    [...forcedLeading, entry, forcedOther],
    4,
  );

  const forcedScoreBoundary = candidate("forced-score-boundary", 8000000, 1, 0);
  assert.equal(reserveForcedEntry(forcedScoreBoundary)[3], forcedScoreBoundary);

  const forcedScoreBeyond = candidate("forced-score-beyond", 7999999, 1, 0);
  assert.equal(reserveForcedEntry(forcedScoreBeyond)[3].id, "forced-shuffle-4");

  const forcedExperienceBoundary = candidate(
    "forced-experience-boundary",
    8000000,
    1,
    0,
    -500000,
  );
  assert.equal(reserveForcedEntry(forcedExperienceBoundary)[3], forcedExperienceBoundary);

  const forcedExperienceBeyond = candidate(
    "forced-experience-beyond",
    8000000,
    1,
    0,
    -500001,
  );
  assert.equal(
    reserveForcedEntry(forcedExperienceBeyond)[3],
    forcedExperienceBeyond,
    "learned penalties must not remove a safe entry from tactical analysis",
  );
});

test("structural tactical reservation is cleared when a repeated pass loses its proof", async () => {
  const { reserveStructuralIntegrityForTacticalAnalysis } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const state = longState({
    1: { color: "dark", count: 1 },
    24: { color: "white", count: 1 },
  });
  const selected = {
    score: 100,
    features: {
      opponentFenceRunBefore: 4,
      latentFenceExposureBefore: 30,
      latentFenceExposureAfter: 30,
      latentFenceExposureDelta: 0,
      trapDelta: 0,
      escapeGatewayDelta: 0,
      resultSafetyAfter: 0,
    },
  };
  const escape = {
    score: 90,
    features: {
      ...selected.features,
      latentFenceExposureAfter: 0,
      latentFenceExposureDelta: 30,
    },
  };

  reserveStructuralIntegrityForTacticalAnalysis(state, "dark", [selected, escape]);
  assert.equal(escape.features.structuralIntegrityTacticalReservation, 1);

  escape.features.latentFenceExposureAfter = 30;
  escape.features.latentFenceExposureDelta = 0;
  reserveStructuralIntegrityForTacticalAnalysis(state, "dark", [selected, escape]);
  assert.equal(escape.features.structuralIntegrityTacticalReservation, undefined);
});

test("structural tactical reservation survives competing reservations and the continuation cap", async () => {
  const { selectContinuationCandidates } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/analysis.ts"),
  ).href);
  const accumulator = (id, reservation = {}) => ({
    candidate: {
      id,
      score: 100,
      features: { ...reservation },
      tactical: { plies: 3 },
    },
    recoveryFrontiers: [{ value: 0, state: {} }],
  });
  const structural = accumulator("structural", {
    structuralIntegrityTacticalReservation: 1,
  });
  const selected = selectContinuationCandidates([
    accumulator("score-leader"),
    accumulator("home-entry", { homeEntryTacticalReservation: 1 }),
    accumulator("route", { routeContinuityTacticalReservation: 1 }),
    structural,
  ]);

  assert.equal(selected.length, 4);
  assert.ok(selected.includes(structural));
});

test("tactically equivalent block rescue rejects catastrophic deep replies but accepts a bounded one", async () => {
  const { prioritizeTacticallyEquivalentStructure } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const state = longState({
    1: { color: "dark", count: 15 },
    24: { color: "white", count: 15 },
  });
  const completeTactical = overrides => ({
    plies: 4,
    rolls: 21,
    distributionWeight: 36,
    distributionComplete: true,
    doublesExpanded: true,
    recoveryRolls: 21,
    recoveryWeight: 36,
    recoveryDistributionComplete: true,
    continuationRolls: 21,
    continuationWeight: 36,
    continuationDistributionComplete: true,
    continuationModelComplete: true,
    continuationModelKind: "representative-worst-proxy-v1",
    continuationApproximate: false,
    continuationTotalFrontierCount: 2,
    continuationTotalFrontierWeight: 36,
    continuationProxyWeight: 36,
    continuationCoverageComplete: true,
    continuationFrontierCount: 2,
    continuationFrontierWeight: 36,
    continuationWorstRecoveryFrontierWeight: 1,
    continuationRepresentativeFrontierIncluded: true,
    continuationWorstFrontierIncluded: true,
    expectedImpact: 0,
    worstImpact: 0,
    recoveryExpected: 0,
    recoveryWorst: 0,
    recoveryTailRisk: 0,
    continuationExpected: 0,
    continuationWorst: 0,
    continuationTailRisk: 0,
    ...overrides,
  });
  const features = overrides => ({
    resultSafetyAfter: 0,
    headGain: 0,
    outsideReduction: 0,
    outsidePipGain: 0,
    startZoneReduction: 0,
    homeShuffleMoves: 0,
    maxRouteTowerAfter: 1,
    primeRunAfter: 1,
    primeScoreAfter: 0,
    opponentMoveBlockAfter: 0,
    prospectiveFenceInterruptionBreak: 0,
    escapeGatewayDelta: 0,
    fenceClosureDelta: 0,
    latentFenceExposureDelta: 0,
    trapDelta: 0,
    prospectiveFenceExtensionDelta: 0,
    ...overrides,
  });
  const pair = tacticalOverrides => {
    const selected = {
      id: "selected",
      score: 0,
      features: features({}),
      tactical: completeTactical({}),
    };
    const rescue = {
      id: "rescue",
      score: -1000000,
      features: features({ opponentMoveBlockAfter: 112 }),
      tactical: completeTactical(tacticalOverrides),
    };
    return { selected, rescue };
  };

  const catastrophic = pair({
    recoveryWorst: -900000000,
    continuationWorst: -900000000,
  });
  assert.equal(
    prioritizeTacticallyEquivalentStructure(
      state,
      "dark",
      [catastrophic.selected, catastrophic.rescue],
    )[0],
    catastrophic.selected,
  );

  const weak = pair({});
  weak.rescue.features.opponentMoveBlockAfter = 60;
  assert.equal(
    prioritizeTacticallyEquivalentStructure(
      state,
      "dark",
      [weak.selected, weak.rescue],
    )[0],
    weak.selected,
    "a weak block gain cannot purchase a structural override",
  );

  const catastrophicPrime = pair({
    recoveryExpected: 8000000,
    recoveryWorst: 20000000,
    recoveryTailRisk: -900000000,
    continuationExpected: -900000000,
    continuationWorst: -900000000,
    continuationTailRisk: -900000000,
  });
  catastrophicPrime.rescue.features.opponentMoveBlockAfter = 0;
  catastrophicPrime.rescue.features.primeScoreAfter = 100;
  assert.equal(
    prioritizeTacticallyEquivalentStructure(
      state,
      "dark",
      [catastrophicPrime.selected, catastrophicPrime.rescue],
    )[0],
    catastrophicPrime.selected,
    "prime retention cannot hide catastrophic recovery-tail or continuation evidence",
  );

  const boundedPrime = pair({
    recoveryExpected: 8000000,
    recoveryWorst: 20000000,
    recoveryTailRisk: -10000000,
    continuationExpected: -5000000,
    continuationWorst: -10000000,
    continuationTailRisk: -10000000,
  });
  boundedPrime.rescue.features.opponentMoveBlockAfter = 0;
  boundedPrime.rescue.features.primeScoreAfter = 100;
  assert.equal(
    prioritizeTacticallyEquivalentStructure(
      state,
      "dark",
      [boundedPrime.selected, boundedPrime.rescue],
    )[0],
    boundedPrime.rescue,
    "prime retention remains available at every bounded deep-envelope limit",
  );

  const bounded = pair({
    recoveryExpected: -2000000,
    recoveryWorst: -4000000,
    recoveryTailRisk: -3000000,
    continuationExpected: -2000000,
    continuationWorst: -4000000,
    continuationTailRisk: -3000000,
  });
  assert.equal(
    prioritizeTacticallyEquivalentStructure(
      state,
      "dark",
      [bounded.selected, bounded.rescue],
    )[0],
    bounded.rescue,
  );
});

test("four-ply model validity is distinct from exhaustive recovery-frontier coverage", async () => {
  const { hasBoundedFourPlyTactical, hasCompleteFourPlyTactical } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const tactical = {
    plies: 4,
    rolls: 21,
    distributionWeight: 36,
    distributionComplete: true,
    doublesExpanded: true,
    recoveryRolls: 21,
    recoveryWeight: 36,
    recoveryDistributionComplete: true,
    continuationRolls: 21,
    continuationWeight: 36,
    continuationDistributionComplete: true,
    continuationModelComplete: true,
    continuationModelKind: "representative-worst-proxy-v1",
    continuationApproximate: false,
    continuationTotalFrontierCount: 2,
    continuationTotalFrontierWeight: 36,
    continuationProxyWeight: 36,
    continuationCoverageComplete: true,
    continuationFrontierCount: 2,
    continuationFrontierWeight: 36,
    continuationWorstRecoveryFrontierWeight: 1,
    continuationRepresentativeFrontierIncluded: true,
    continuationWorstFrontierIncluded: false,
    expectedImpact: 0,
    worstImpact: 0,
    recoveryExpected: 0,
    recoveryWorst: 0,
    recoveryTailRisk: 0,
    continuationExpected: 0,
    continuationWorst: 0,
    continuationTailRisk: 0,
  };

  assert.equal(hasBoundedFourPlyTactical({ tactical }), false);
  assert.equal(hasCompleteFourPlyTactical({ tactical }), false);
  tactical.continuationWorstFrontierIncluded = true;
  assert.equal(hasBoundedFourPlyTactical({ tactical }), true);
  assert.equal(hasCompleteFourPlyTactical({ tactical }), true);

  tactical.continuationApproximate = true;
  tactical.continuationCoverageComplete = false;
  tactical.continuationFrontierWeight = 3;
  tactical.continuationTotalFrontierCount = 21;
  assert.equal(hasBoundedFourPlyTactical({ tactical }), true);
  assert.equal(hasCompleteFourPlyTactical({ tactical }), false);
  delete tactical.continuationModelKind;
  assert.equal(hasBoundedFourPlyTactical({ tactical }), false);
  tactical.continuationModelKind = "representative-worst-proxy-v1";
  delete tactical.continuationApproximate;
  assert.equal(hasBoundedFourPlyTactical({ tactical }), false);
  tactical.continuationApproximate = false;
  tactical.continuationCoverageComplete = true;
  assert.equal(
    hasBoundedFourPlyTactical({ tactical }),
    false,
    "contradictory coverage flags cannot certify even a bounded model",
  );
});

test("deep fence regression rejects large closure damage at the recovery boundary regardless of utility", async () => {
  const { isDeepFenceSafetyRegression } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const tactical = overrides => ({
    plies: 4,
    rolls: 21,
    distributionWeight: 36,
    distributionComplete: true,
    doublesExpanded: true,
    recoveryRolls: 21,
    recoveryWeight: 36,
    recoveryDistributionComplete: true,
    continuationRolls: 21,
    continuationWeight: 36,
    continuationDistributionComplete: true,
    continuationModelComplete: true,
    continuationModelKind: "representative-worst-proxy-v1",
    continuationApproximate: false,
    continuationTotalFrontierCount: 2,
    continuationTotalFrontierWeight: 36,
    continuationProxyWeight: 36,
    continuationCoverageComplete: true,
    continuationFrontierCount: 2,
    continuationFrontierWeight: 36,
    continuationWorstRecoveryFrontierWeight: 1,
    continuationRepresentativeFrontierIncluded: true,
    continuationWorstFrontierIncluded: true,
    expectedImpact: 0,
    worstImpact: 0,
    recoveryExpected: 0,
    recoveryWorst: 0,
    recoveryTailRisk: 0,
    continuationExpected: 0,
    continuationWorst: 0,
    continuationTailRisk: 0,
    ...overrides,
  });
  const selected = {
    features: {
      trapDelta: 0,
      fenceClosureDelta: 0,
      escapeGatewayDelta: 0,
      latentFenceExposureDelta: 0,
    },
    tactical: tactical({}),
  };
  const candidate = tacticalOverrides => ({
    features: {
      trapDelta: 0,
      fenceClosureDelta: -12.000001,
      escapeGatewayDelta: 0,
      // This deliberately clears the former utility cliff while leaving the
      // defensive closure damage and recovery regression unchanged.
      latentFenceExposureDelta: 10,
    },
    tactical: tactical(tacticalOverrides),
  });

  for (const [metric, tolerance] of [
    ["recoveryExpected", 12000000],
    ["recoveryTailRisk", 12000000],
    ["continuationWorst", 5000000],
    ["continuationTailRisk", 5000000],
  ]) {
    assert.equal(
      isDeepFenceSafetyRegression(candidate({ [metric]: -tolerance - 1 }), selected),
      true,
      `${metric} fails closed immediately beyond its bound`,
    );
    assert.equal(
      isDeepFenceSafetyRegression(candidate({ [metric]: -tolerance }), selected),
      false,
      `${metric} remains allowed exactly at its bound`,
    );
  }
});

test("developing-fence escape promotion is bounded by score and experience", async () => {
  const { isComparableFenceEscape } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const features = {
    trapDelta: 0,
    maxRouteTowerAfter: 4,
    homeShuffleMoves: 0,
    headLandingBreak: 0,
  };
  const selected = {
    score: 0,
    experienceAdjustment: 0,
    features: { ...features },
    tactical: { plies: 4, expectedImpact: 0, worstImpact: 0 },
  };
  const escape = overrides => ({
    // score includes the learned -500k adjustment; the policy-neutral score
    // is exactly the -260M safety boundary.
    score: -260500000,
    experienceAdjustment: -500000,
    features: { ...features },
    tactical: { plies: 4, expectedImpact: -3000000, worstImpact: -30000000 },
    ...overrides,
  });

  assert.equal(isComparableFenceEscape(escape({}), selected), true);
  assert.equal(
    isComparableFenceEscape(escape({}), {
      ...selected,
      score: 300000000,
      features: { ...selected.features, policyPromotionAdjustment: 300000000 },
    }),
    true,
    "an earlier policy promotion must not change a downstream safety gate",
  );
  assert.equal(
    isComparableFenceEscape(escape({ score: -260500001 }), selected),
    false,
  );
  assert.equal(
    isComparableFenceEscape(escape({ experienceAdjustment: -500001 }), selected),
    false,
  );
  assert.equal(
    isComparableFenceEscape(escape({
      features: { ...features, trapDelta: -1 },
    }), selected),
    false,
  );
  assert.equal(
    isComparableFenceEscape(escape({
      tactical: { plies: 3, expectedImpact: -3000000, worstImpact: -30000000 },
    }), selected),
    false,
  );
  assert.equal(
    isComparableFenceEscape(escape({
      tactical: { plies: 4, expectedImpact: -3000001, worstImpact: -30000000 },
    }), selected),
    false,
  );
  assert.equal(
    isComparableFenceEscape(escape({
      tactical: { plies: 4, expectedImpact: -3000000, worstImpact: -30000001 },
    }), selected),
    false,
  );
});

test("trap risk makes the bot escape before improving home points", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    10: { color: "dark", count: 1 },
    18: { color: "dark", count: 3 },
    17: { color: "dark", count: 3 },
    16: { color: "dark", count: 3 },
    15: { color: "dark", count: 3 },
    14: { color: "dark", count: 2 },
    8: { color: "white", count: 2 },
    7: { color: "white", count: 2 },
    6: { color: "white", count: 2 },
    2: { color: "white", count: 9 },
  }, {
    dice: [4, 1],
    rolled: [4, 1],
  });

  const plan = engine.plan(state);
  assert.equal(JSON.stringify(plan), JSON.stringify([{ from: 10, die: 1 }, { from: 9, die: 4 }]));
});

test("head landing anchors are preserved without overriding stronger bounded deep safety", async () => {
  const { engine, game } = loadBrowserEngine();
  const { isDeepFenceSafetyRegression } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  const state = tacticalThreatState();
  const ranked = engine.rank(state);
  const selected = ranked[0];
  const plan = selected.sequence;
  const archivedExact = ranked.find(candidate => (
    candidate.sequence.some(move => move.from === 7 && move.die === 5)
    && candidate.sequence.some(move => move.from === 12 && move.die === 6)
  ));
  assert.ok(archivedExact, "the previously expected exact move remains available");
  assert.ok(!plan.some(move => move.from === 11));
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));
  assert.equal(after.points[11].color, "dark");
  assert.equal(after.points[11].count, state.points[11].count);
  assert.equal(selected.features.headLandingBreak, 0);
  assert.ok(selected.features.headGain >= archivedExact.features.headGain);
  assert.ok(selected.features.outsidePipGain >= archivedExact.features.outsidePipGain);
  // The expanded fence replies can return to the archived exact move. Both
  // legal choices still retain the anchor; old numeric proxy margins no
  // longer describe this new search model.
  const { hasBoundedFourPlyTactical } = await import(pathToFileURL(
    path.join(ROOT, 'bot-engine/long/engine.ts'),
  ).href);
  assert.equal(hasBoundedFourPlyTactical(selected), true);
  assert.equal(selected.tactical.fenceReplyCoverage, true);
  assert.equal(isDeepFenceSafetyRegression(selected, archivedExact), false);

});

test("v14 learned local mistakes materially change tactical ranking", () => {
  const { engine } = loadBrowserEngine();
  const state = tacticalThreatState();
  engine.setExperience([], "tactical-regression");
  const baseline = engine.rank(state, { maxCandidates: 300, timeLimitMs: 3000 });
  const tacticalCandidate = baseline.find(candidate => candidate.tactical?.worstImpact < -4000000);
  const descriptor = tacticalCandidate?.experience;

  assert.ok(tacticalCandidate);
  assert.ok(descriptor?.mistakeSeverity > 0);
  engine.setExperience([{
    contextKey: descriptor.contextKey,
    actionKey: descriptor.actionKey,
    samples: 64,
    losses: 64,
    lossWeight: 64,
    severeLosses: 48,
    signalWeight: 256,
  }], "tactical-regression");

  const learned = engine.rank(state, { maxCandidates: 300, timeLimitMs: 3000 });
  const matching = learned.find(candidate => (
    candidate.experience?.contextKey === descriptor.contextKey
    && candidate.experience?.actionKey === descriptor.actionKey
    && candidate.tactical
  ));
  assert.ok(matching);
  assert.ok(matching.experienceAdjustment < -5000000);
  engine.setExperience([], "tactical-regression");
});

test("v14 does not blame a safe opening action for a later game loss", () => {
  const { engine } = loadBrowserEngine();
  const state = tacticalThreatState();
  const baseline = engine.rank(state, { maxCandidates: 300, timeLimitMs: 3000 });
  const descriptor = baseline[0].experience;

  engine.setExperience([{
    contextKey: descriptor.contextKey,
    actionKey: descriptor.actionKey,
    samples: 48,
    losses: 0,
    lossWeight: 0,
    severeLosses: 0,
    signalWeight: 0,
  }], "safe-opening");

  const learned = engine.rank(state, { maxCandidates: 300, timeLimitMs: 3000 });
  const matching = learned.find(candidate => candidate.experience?.actionKey === descriptor.actionKey);
  assert.ok(matching);
  assert.ok(matching.experienceAdjustment >= 0);
  engine.setExperience([], "safe-opening");
});

test("v14 transfers repeated mistakes across similar strategic contexts", () => {
  const { engine } = loadBrowserEngine();
  const state = tacticalThreatState();
  const baseline = engine.rank(state, { maxCandidates: 300, timeLimitMs: 3000 });
  const candidate = baseline.find(item => item.experience?.familyActionKey);
  const descriptor = candidate.experience;
  const neighboringContext = descriptor.contextKey.replace(
    /\|pd\d+$/,
    descriptor.contextKey.endsWith("|pd0") ? "|pd4" : "|pd0",
  );

  engine.setExperience([{
    contextKey: neighboringContext,
    actionKey: descriptor.familyActionKey,
    samples: 32,
    losses: 22,
    lossWeight: 30,
    severeLosses: 10,
    signalWeight: 74,
  }], "strategic-transfer");

  const learned = engine.rank(state, { maxCandidates: 300, timeLimitMs: 3000 });
  const matching = learned.find(item => (
    item.experience?.familyActionKey === descriptor.familyActionKey
    && item.experience?.contextKey === descriptor.contextKey
  ));
  assert.ok(matching);
  assert.ok(matching.experienceAdjustment < -5000000);
  engine.setExperience([], "strategic-transfer");
});

test("v14 searches four plies through two opponent turns", async () => {
  const { createLongBotEngine } = await import(pathToFileURL(
    path.join(ROOT, "bot-engine/long/engine.ts"),
  ).href);
  let maxSearchDepth = 0;
  const adapter = {
    legalSequences(state, color) {
      const depth = Number(state.searchDepth) || 0;
      if (depth === 0 && color === "dark") {
        return [
          [{ from: 12, to: 11, die: 1 }],
          [{ from: 12, to: 10, die: 2 }],
        ];
      }
      const entry = Object.entries(state.points).find(([, stack]) => stack.color === color);
      if (!entry || depth >= 4) return [];
      const from = Number(entry[0]);
      const to = color === "dark"
        ? (from === 1 ? 24 : from - 1)
        : (from === 24 ? 23 : from - 1);
      return [
        [{ from, to, die: 1 }],
        [{ from, to, die: 2 }],
      ];
    },
    applySequence(state, sequence, color) {
      const next = JSON.parse(JSON.stringify(state));
      sequence.forEach(move => {
        const source = next.points[move.from];
        source.count -= 1;
        if (!source.count) delete next.points[move.from];
        const target = next.points[move.to];
        if (target?.color === color) target.count += 1;
        else next.points[move.to] = { color, count: 1 };
      });
      next.searchDepth = (Number(state.searchDepth) || 0) + 1;
      maxSearchDepth = Math.max(maxSearchDepth, next.searchDepth);
      return next;
    },
  };
  const engine = createLongBotEngine(adapter, { timeLimitMs: 1000 });
  const state = longState({
    12: { color: "dark", count: 15 },
    24: { color: "white", count: 15 },
  }, { dice: [1, 2], rolled: [1, 2], searchDepth: 0 });

  const ranked = engine.rank(state, "dark", { maxCandidates: 8, timeLimitMs: 1000 });
  const deepCandidate = ranked.find(candidate => candidate.tactical?.plies === 4);

  assert.equal(maxSearchDepth, 4);
  assert.ok(deepCandidate);
  assert.ok(deepCandidate.tactical.recoveryRolls > 0);
  assert.ok(deepCandidate.tactical.continuationRolls > 0);
  assert.equal(deepCandidate.tactical.continuationModelComplete, true);
  assert.equal(deepCandidate.tactical.continuationModelKind, "representative-worst-proxy-v1");
  assert.ok(deepCandidate.tactical.continuationFrontierWeight >= 1);
  assert.ok(deepCandidate.tactical.continuationFrontierWeight <= 36);
  assert.equal(deepCandidate.tactical.continuationTotalFrontierWeight, 36);
  assert.equal(deepCandidate.tactical.continuationProxyWeight, 36);
  assert.equal(
    deepCandidate.tactical.continuationCoverageComplete,
    deepCandidate.tactical.continuationFrontierWeight === 36,
  );
  assert.equal(deepCandidate.tactical.continuationRepresentativeFrontierIncluded, true);
  assert.equal(deepCandidate.tactical.continuationWorstFrontierIncluded, true);
});

test("SNUQ-8DQC saves the route instead of entering home and enabling a six-point fence", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    3: { color: "dark", count: 3 },
    4: { color: "dark", count: 1 },
    5: { color: "dark", count: 1 },
    6: { color: "dark", count: 6 },
    8: { color: "white", count: 2 },
    9: { color: "white", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 1 },
    13: { color: "white", count: 1 },
    14: { color: "white", count: 1 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    18: { color: "dark", count: 1 },
    19: { color: "white", count: 1 },
    20: { color: "white", count: 1 },
    21: { color: "dark", count: 1 },
    22: { color: "white", count: 2 },
    23: { color: "white", count: 1 },
    24: { color: "white", count: 1 },
  }, { dice: [1, 3], rolled: [1, 3] });

  const plan = engine.plan(state, { maxCandidates: 64, timeLimitMs: 2400 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.ok(!plan.some(move => move.from === 21));
  assert.ok(Math.max(...Object.values(after.points)
    .filter(stack => stack.color === "dark")
    .map(stack => stack.count)) < 6);
});

test("SU9F-5VFB turn 25 minimizes the tower under the opponent fence", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    4: { color: "dark", count: 1 },
    5: { color: "white", count: 2 },
    6: { color: "white", count: 1 },
    7: { color: "white", count: 1 },
    8: { color: "white", count: 3 },
    9: { color: "white", count: 2 },
    10: { color: "white", count: 1 },
    11: { color: "dark", count: 2 },
    12: { color: "dark", count: 2 },
    13: { color: "white", count: 1 },
    14: { color: "dark", count: 5 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    17: { color: "dark", count: 4 },
    18: { color: "white", count: 1 },
    19: { color: "dark", count: 1 },
  }, { dice: [5, 3], rolled: [5, 3] });
  const towerSize = position => Math.max(...Object.entries(position.points)
    .filter(([point, stack]) => stack.color === "dark" && Number(point) !== 12)
    .map(([, stack]) => Number(stack.count) || 0));
  const legal = game.bestMoveSequences(state, "dark").filter(sequence => sequence.length);
  const minimumTower = Math.min(...legal.map(sequence => {
    const after = JSON.parse(JSON.stringify(state));
    sequence.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));
    return towerSize(after);
  }));
  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 3600 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.equal(towerSize(after), minimumTower);
  assert.ok(towerSize(after) < 7);
});

test("Y9X6-QCC3 move 25 does not add two more checkers to the six-checker tower", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 3 },
    2: { color: "white", count: 1 },
    3: { color: "dark", count: 1 },
    4: { color: "dark", count: 1 },
    5: { color: "dark", count: 1 },
    6: { color: "dark", count: 1 },
    7: { color: "white", count: 1 },
    9: { color: "white", count: 2 },
    10: { color: "white", count: 2 },
    11: { color: "dark", count: 1 },
    13: { color: "white", count: 1 },
    14: { color: "white", count: 1 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    17: { color: "white", count: 2 },
    18: { color: "dark", count: 6 },
    19: { color: "white", count: 1 },
    20: { color: "white", count: 1 },
    21: { color: "white", count: 1 },
    24: { color: "dark", count: 1 },
  }, {
    dice: [6, 6, 6, 6],
    rolled: [6, 6],
  });

  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 3000 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.ok(
    Number(after.points[18]?.count || 0) <= 6,
    "tower on point 18 grew to " + Number(after.points[18]?.count || 0) + ": " + JSON.stringify(plan),
  );
});

test("XP7E-F64Y move 62 blocks another opponent head exit instead of opening one", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    4: { color: "dark", count: 1 },
    6: { color: "dark", count: 1 },
    7: { color: "dark", count: 2 },
    8: { color: "white", count: 1 },
    9: { color: "white", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 7 },
    16: { color: "white", count: 1 },
    17: { color: "dark", count: 2 },
    18: { color: "dark", count: 1 },
    19: { color: "dark", count: 1 },
    24: { color: "white", count: 10 },
  }, {
    dice: [2, 2, 2, 2],
    rolled: [2, 2, 2, 2],
  });

  const plan = engine.plan(state, { maxCandidates: 48, timeLimitMs: 900 });
  assert.equal(JSON.stringify(plan), JSON.stringify([
    { from: 7, die: 2 },
    { from: 5, die: 2 },
    { from: 3, die: 2 },
    { from: 1, die: 2 },
  ]));
  assert.ok(!plan.some(move => move.from === 19));

  const decision = engine.consumeLastDecision();
  assert.match(decision.id, /^lb4-/);
  assert.equal(decision.engineVersion, "long-analytic-v35");
  assert.ok(decision.choiceCount > 1);
  assert.equal(typeof decision.experienceSize, "number");
  assert.equal(decision.selected.moves.length, 4);
  assert.ok(decision.selected.experience);
  assert.ok(decision.alternatives.length > 0);
  assert.equal(engine.consumeLastDecision(), null);
});

test("XP7E-F64Y move 299 enters one checker and advances another outside checker", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    2: { color: "dark", count: 2 },
    3: { color: "dark", count: 1 },
    13: { color: "dark", count: 3 },
    14: { color: "dark", count: 4 },
    15: { color: "dark", count: 2 },
    16: { color: "dark", count: 2 },
    20: { color: "dark", count: 1 },
  }, {
    dice: [3, 4],
    rolled: [3, 4],
    off: { white: 14, dark: 0 },
  });

  const outsideBefore = countOutsideHome(state, "dark");
  const plan = engine.plan(state, { maxCandidates: 48, timeLimitMs: 900 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));
  assert.ok(plan.some(move => move.from === 20));
  assert.equal(countOutsideHome(after, "dark"), outsideBefore - 1);
  assert.ok(!plan.some(move => move.from === 17));
});

test("SX6K-4V5S move 229 preserves the only gateway for trapped checkers", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 2 },
    2: { color: "white", count: 2 },
    3: { color: "white", count: 4 },
    4: { color: "white", count: 1 },
    5: { color: "dark", count: 2 },
    6: { color: "white", count: 3 },
    7: { color: "white", count: 1 },
    8: { color: "white", count: 1 },
    9: { color: "white", count: 1 },
    11: { color: "dark", count: 2 },
    13: { color: "dark", count: 2 },
    14: { color: "dark", count: 2 },
    15: { color: "dark", count: 1 },
    16: { color: "dark", count: 2 },
    17: { color: "dark", count: 2 },
    18: { color: "dark", count: 2 },
  }, {
    dice: [5, 5, 5, 5],
    rolled: [5, 5, 5, 5],
  });

  const plan = engine.plan(state, { maxCandidates: 48, timeLimitMs: 900 });
  assert.equal(plan.filter(move => move.from === 5).length, 1);
  assert.ok(plan.some(move => move.from === 18 && move.die === 5));

  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));
  assert.deepEqual(JSON.parse(JSON.stringify(after.points[5])), { color: "dark", count: 1 });
  assert.equal(after.points[14]?.color, "dark");
  assert.equal(after.points[14]?.count, 3);
});

test("348Z-ELLM move 126 keeps a two-step gateway open for the head", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    2: { color: "white", count: 1 },
    3: { color: "dark", count: 4 },
    4: { color: "dark", count: 2 },
    5: { color: "dark", count: 2 },
    6: { color: "white", count: 1 },
    7: { color: "white", count: 1 },
    9: { color: "white", count: 1 },
    11: { color: "white", count: 2 },
    12: { color: "dark", count: 4 },
    13: { color: "dark", count: 1 },
    14: { color: "dark", count: 2 },
    15: { color: "white", count: 1 },
    17: { color: "white", count: 2 },
    18: { color: "white", count: 1 },
    21: { color: "white", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "white", count: 1 },
    24: { color: "white", count: 1 },
  }, {
    dice: [1, 1, 1, 1],
    rolled: [1, 1, 1, 1],
  });

  const plan = engine.plan(state, { maxCandidates: 48, timeLimitMs: 900 });
  assert.equal(plan.filter(move => move.from === 5).length, 1);

  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));
  assert.deepEqual(JSON.parse(JSON.stringify(after.points[5])), { color: "dark", count: 1 });
  assert.equal(after.points[12]?.count, 4);
});

test("X383-UNU9 move 118 crosses its rear checker before committing another runner home", async () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    7: { color: "white", count: 1 },
    8: { color: "white", count: 1 },
    9: { color: "white", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 5 },
    13: { color: "dark", count: 1 },
    14: { color: "white", count: 2 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    17: { color: "dark", count: 2 },
    18: { color: "dark", count: 5 },
    19: { color: "white", count: 5 },
    23: { color: "dark", count: 1 },
    24: { color: "white", count: 1 },
  }, {
    dice: [4, 1],
    rolled: [4, 1],
  });

  const M = await import(pathToFileURL(path.join(ROOT, 'bot-engine/long/metrics.ts')).href);
  const ranked = engine.rank(state, { maxCandidates:300 });
  const selected = ranked[0];
  const entering = ranked.find(c => c.sequence.some(m => m.from === 22 && m.die === 4));
  assert.ok(entering, 'the maximum-use home entry remains in the comparison');
  assert.equal(selected.features.homeEntryMoves, 0);
  assert.ok(M.contactDefenseProfile(selected.after, 'dark').rear
    < M.contactDefenseProfile(state, 'dark').rear);
  assert.ok(selected.features.unsupportedHomeDebtAfter < entering.features.unsupportedHomeDebtAfter);
  assert.equal(selected.tactical.distributionComplete, true);
  assert.ok(selected.tactical.expectedEquity > entering.tactical.expectedEquity);

});

test("X383-UNU9 move 134 carries the laggard home instead of making a cosmetic home move", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    7: { color: "white", count: 1 },
    8: { color: "white", count: 1 },
    9: { color: "white", count: 2 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    12: { color: "dark", count: 5 },
    13: { color: "dark", count: 2 },
    14: { color: "white", count: 2 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    17: { color: "dark", count: 1 },
    18: { color: "dark", count: 5 },
    19: { color: "white", count: 4 },
    22: { color: "dark", count: 1 },
    24: { color: "white", count: 1 },
  }, {
    dice: [3, 5],
    rolled: [3, 5],
  });

  const outsideBefore = countOutsideHome(state, "dark");
  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 2000 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.equal(countOutsideHome(after, "dark"), outsideBefore - 1);
  assert.ok(!plan.some(move => move.from === 18 && move.die === 5));
});

test("SGHP-V6KP move 22 advances the deepest laggard before entering a nearer checker", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    2: { color: "dark", count: 3 },
    3: { color: "white", count: 1 },
    4: { color: "dark", count: 1 },
    5: { color: "dark", count: 2 },
    6: { color: "dark", count: 1 },
    7: { color: "dark", count: 1 },
    8: { color: "dark", count: 1 },
    9: { color: "white", count: 4 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 2 },
    13: { color: "white", count: 1 },
    14: { color: "white", count: 1 },
    15: { color: "white", count: 1 },
    16: { color: "dark", count: 3 },
    17: { color: "white", count: 1 },
    18: { color: "white", count: 1 },
    19: { color: "white", count: 1 },
    22: { color: "dark", count: 1 },
    23: { color: "dark", count: 1 },
    24: { color: "dark", count: 1 },
  }, {
    dice: [3, 5],
    rolled: [3, 5],
  });

  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 2000 });
  assert.ok(plan.some(move => move.from === 7));
  assert.ok(!plan.some(move => move.from === 24 && move.die === 3));
});

test("v25 preserves an active six-prime while its laggard is not critically trapped", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 3 },
    2: { color: "dark", count: 3 },
    3: { color: "dark", count: 2 },
    4: { color: "white", count: 3 },
    5: { color: "dark", count: 2 },
    6: { color: "dark", count: 1 },
    8: { color: "white", count: 1 },
    10: { color: "white", count: 1 },
    11: { color: "white", count: 1 },
    14: { color: "white", count: 1 },
    15: { color: "dark", count: 1 },
    16: { color: "white", count: 1 },
    17: { color: "white", count: 1 },
    18: { color: "white", count: 2 },
    19: { color: "white", count: 1 },
    20: { color: "white", count: 1 },
    21: { color: "white", count: 1 },
    22: { color: "dark", count: 2 },
    23: { color: "white", count: 1 },
    24: { color: "dark", count: 1 },
  }, {
    turn: "white",
    dice: [5, 2],
    rolled: [5, 2],
  });

  const plan = engine.plan(state, { maxCandidates: 64, analysisNodeBudget: 480 });
  const decision = engine.consumeLastDecision();

  assert.ok(!plan.some(move => move.from === 21));
  assert.equal(decision.selected.tactical.plies, 4);
  assert.equal(decision.selected.tactical.recoveryModelKind, "conditional-single-primary-v1");
  assert.equal(decision.selected.tactical.recoveryConditional, true);
  assert.match(decision.selected.tactical.recoveryPrimaryDiceKey, /^[1-6]:[1-6]$/);
  assert.equal(decision.selected.tactical.recoveryPrimaryFrontierCount, 1);
  assert.equal(decision.selected.tactical.recoveryTotalPrimaryFrontierCount, 21);
  assert.equal(decision.selected.tactical.recoveryPrimaryFrontierWeight,
    decision.selected.tactical.recoveryPrimaryDiceWeight);
  assert.equal(decision.selected.tactical.recoveryTotalPrimaryFrontierWeight, 36);
  assert.match(decision.selected.tactical.continuationRepresentativeDiceKey, /^[1-6]:[1-6]$/);
  assert.match(decision.selected.tactical.continuationWorstRecoveryDiceKey, /^[1-6]:[1-6]$/);
  assert.equal(decision.selected.tactical.continuationRepresentativeProxyWeight
    + decision.selected.tactical.continuationWorstRecoveryProxyWeight, 36);
  ["continuationRepresentativeDiceWeight", "continuationWorstRecoveryDiceWeight"].forEach(key => {
    assert.ok([1, 2].includes(decision.selected.tactical[key]), key);
  });
  assert.equal(decision.selected.features.primeRunBefore, 6);
  assert.equal(decision.selected.features.primeRunAfter, 6);
  assert.ok(
    decision.selected.features.primeScoreAfter
      >= decision.selected.features.primeScoreBefore,
  );
  assert.ok(decision.selected.features.trapBefore < 240);
  assert.equal(decision.selected.features.strategyProfile, "v26");
});

test("late race preserves an active six-prime that traps opposing checkers", () => {
  const { engine } = loadBrowserEngine();
  const positions = [
    {
      dice: [5, 2],
      points: {
        1: { color: "white", count: 1 },
        2: { color: "white", count: 2 },
        3: { color: "white", count: 1 },
        4: { color: "dark", count: 2 },
        5: { color: "white", count: 2 },
        6: { color: "white", count: 3 },
        7: { color: "dark", count: 2 },
        13: { color: "dark", count: 1 },
        14: { color: "dark", count: 1 },
        16: { color: "white", count: 1 },
        17: { color: "white", count: 1 },
        18: { color: "white", count: 1 },
        19: { color: "white", count: 1 },
        20: { color: "white", count: 1 },
        21: { color: "white", count: 1 },
        22: { color: "dark", count: 6 },
        23: { color: "dark", count: 2 },
        24: { color: "dark", count: 1 },
      },
    },
    {
      dice: [5, 3],
      points: {
        1: { color: "white", count: 3 },
        2: { color: "white", count: 2 },
        3: { color: "dark", count: 1 },
        4: { color: "dark", count: 2 },
        5: { color: "white", count: 3 },
        6: { color: "white", count: 1 },
        13: { color: "dark", count: 1 },
        14: { color: "dark", count: 1 },
        15: { color: "white", count: 1 },
        16: { color: "white", count: 1 },
        17: { color: "white", count: 1 },
        18: { color: "white", count: 1 },
        19: { color: "white", count: 1 },
        20: { color: "white", count: 1 },
        21: { color: "dark", count: 1 },
        22: { color: "dark", count: 6 },
        23: { color: "dark", count: 3 },
      },
    },
  ];

  positions.forEach(({ dice, points }) => {
    const state = longState(points, {
      turn: "white",
      dice,
      rolled: dice,
    });
    engine.plan(state);
    const decision = engine.consumeLastDecision();

    assert.equal(decision.selected.features.primeRunBefore, 6);
    assert.equal(decision.selected.features.primeRunAfter, 6);
    assert.ok(decision.selected.features.primeScoreBefore > 0);
    assert.ok(
      decision.selected.features.primeScoreAfter
        >= decision.selected.features.primeScoreBefore * 0.95,
    );
    assert.ok(decision.selected.features.opponentMoveBlockGain > -100);
    assert.ok(!decision.selected.moves.some(move => move.from >= 16 && move.from <= 21));
  });
});

test("late race advances four laggards instead of shuffling a four-prime at home", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 2 },
    2: { color: "white", count: 3 },
    3: { color: "white", count: 3 },
    4: { color: "white", count: 3 },
    13: { color: "dark", count: 1 },
    15: { color: "dark", count: 3 },
    16: { color: "dark", count: 5 },
    17: { color: "white", count: 1 },
    18: { color: "white", count: 1 },
    19: { color: "white", count: 1 },
    20: { color: "white", count: 1 },
    22: { color: "dark", count: 3 },
    23: { color: "dark", count: 3 },
  }, {
    turn: "white",
    dice: [3, 2],
    rolled: [3, 2],
  });

  const plan = engine.plan(state, { maxCandidates: 64, analysisNodeBudget: 480 });
  const decision = engine.consumeLastDecision();

  assert.deepEqual(JSON.parse(JSON.stringify(plan)), [
    { from: 17, die: 3 },
    { from: 19, die: 2 },
  ]);
  assert.equal(decision.selected.features.primeRunBefore, 4);
  assert.equal(decision.selected.features.outsidePipGain, 5);
  assert.equal(decision.selected.features.homeShuffleMoves, 0);
});

test("late race distributes two entries instead of adding to a six-checker tower", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 4 },
    2: { color: "white", count: 2 },
    3: { color: "white", count: 3 },
    5: { color: "white", count: 1 },
    6: { color: "white", count: 4 },
    13: { color: "dark", count: 3 },
    14: { color: "dark", count: 1 },
    15: { color: "dark", count: 3 },
    16: { color: "dark", count: 5 },
    18: { color: "white", count: 1 },
    21: { color: "dark", count: 1 },
    22: { color: "dark", count: 1 },
    23: { color: "dark", count: 1 },
  }, {
    turn: "dark",
    dice: [6, 4],
    rolled: [6, 4],
  });

  const plan = engine.plan(state, { maxCandidates: 64, analysisNodeBudget: 480 });
  const decision = engine.consumeLastDecision();

  assert.deepEqual(
    Array.from(plan, move => `${move.from}:${move.die}`).sort(),
    ["21:4", "23:6"],
  );
  assert.equal(decision.selected.features.outsideReduction, 2);
  assert.equal(decision.selected.features.outsidePipGain, 8);
  assert.equal(decision.selected.features.maxRouteTowerAfter, 5);
});

test("late race clears the last dark checker instead of preserving a weak three-prime", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    2: { color: "dark", count: 1 },
    3: { color: "dark", count: 1 },
    4: { color: "white", count: 5 },
    5: { color: "white", count: 1 },
    6: { color: "dark", count: 1 },
    9: { color: "white", count: 1 },
    10: { color: "white", count: 4 },
    12: { color: "white", count: 1 },
    13: { color: "white", count: 3 },
    14: { color: "dark", count: 1 },
    17: { color: "dark", count: 5 },
    18: { color: "dark", count: 5 },
  }, {
    turn: "dark",
    dice: [2, 4],
    rolled: [2, 4],
  });

  const plan = engine.plan(state, { maxCandidates: 64, analysisNodeBudget: 480 });
  const decision = engine.consumeLastDecision();

  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));
  assert.equal(after.points[1], undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(after.points[19])), {
    color: "dark",
    count: 1,
  });
  assert.equal(decision.selected.features.primeRunBefore, 3);
  assert.equal(decision.selected.features.trapBefore, 0);
  assert.equal(decision.selected.features.opponentFenceRunBefore, 2);
  assert.equal(decision.selected.features.outsidePipGain, 6);
  assert.equal(decision.selected.features.homeShuffleMoves, 0);
  assert.equal(decision.selected.features.maxRouteTowerAfter, 5);
});

test("late race advances the last white route checker through a weak three-prime", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 2 },
    3: { color: "dark", count: 1 },
    4: { color: "white", count: 3 },
    5: { color: "white", count: 4 },
    6: { color: "white", count: 2 },
    13: { color: "dark", count: 5 },
    14: { color: "dark", count: 1 },
    15: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    17: { color: "white", count: 1 },
    18: { color: "dark", count: 2 },
    19: { color: "dark", count: 1 },
    20: { color: "white", count: 1 },
    23: { color: "dark", count: 4 },
    24: { color: "dark", count: 1 },
  }, {
    turn: "white",
    dice: [2, 6],
    rolled: [2, 6],
  });

  const plan = engine.plan(state, { maxCandidates: 64, analysisNodeBudget: 480 });
  const decision = engine.consumeLastDecision();

  assert.deepEqual(JSON.parse(JSON.stringify(plan)), [
    { from: 16, die: 6 },
    { from: 10, die: 2 },
  ]);
  assert.equal(decision.selected.features.primeRunBefore, 3);
  assert.equal(decision.selected.features.trapBefore, 0);
  assert.equal(decision.selected.features.opponentFenceRunBefore, 2);
  assert.equal(decision.selected.features.outsidePipGain, 8);
  assert.equal(decision.selected.features.homeShuffleMoves, 0);
  assert.equal(decision.selected.features.maxRouteTowerAfter, 4);
});

test("TB9N-MS4S move 5 releases the crowded head without opening either barrier", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    6: { color: "dark", count: 1 },
    9: { color: "white", count: 1 },
    12: { color: "dark", count: 12 },
    15: { color: "white", count: 1 },
    19: { color: "white", count: 1 },
    20: { color: "white", count: 1 },
    21: { color: "dark", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "dark", count: 1 },
    24: { color: "white", count: 10 },
  }, {
    dice: [5, 4],
    rolled: [5, 4],
  });

  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 2000 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.deepEqual(JSON.parse(JSON.stringify(after.points[21])), { color: "dark", count: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(after.points[23])), { color: "dark", count: 1 });
  assert.equal(after.points[12]?.count, 11);
});

test("v14 releases the head instead of rushing a lone checker home in 3DAG-EQ52", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 1 },
    11: { color: "dark", count: 1 },
    12: { color: "dark", count: 13 },
    13: { color: "white", count: 1 },
    20: { color: "white", count: 1 },
    24: { color: "white", count: 13 },
  }, { dice: [5, 3], rolled: [5, 3] });

  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 2000 });
  assert.ok(plan.some(move => move.from === 12 && move.die === 5));
  assert.ok(!plan.some(move => move.from === 22 && move.die === 5));
});

test("v14 keeps developing the head in the NCEQ-MBAK Mars position", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    3: { color: "dark", count: 1 },
    8: { color: "white", count: 1 },
    10: { color: "white", count: 1 },
    12: { color: "dark", count: 12 },
    14: { color: "white", count: 1 },
    18: { color: "dark", count: 1 },
    20: { color: "white", count: 1 },
    23: { color: "dark", count: 1 },
    24: { color: "white", count: 11 },
  }, { dice: [5, 4], rolled: [5, 4] });

  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 2000 });
  assert.ok(plan.some(move => move.from === 12 && move.die === 5));
});

test("v15 values a Mars loss above a Koks loss and a Koks win above a Mars win", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 15 },
    24: { color: "white", count: 15 },
  });

  const normalLoss = engine.evaluateState({ ...state, winner: "white", resultType: "normal" }, "dark");
  const marsLoss = engine.evaluateState({ ...state, winner: "white", resultType: "mars" }, "dark");
  const koksLoss = engine.evaluateState({ ...state, winner: "white", resultType: "koks" }, "dark");
  assert.ok(normalLoss > marsLoss);
  assert.ok(marsLoss > koksLoss);

  const normalWin = engine.evaluateState({ ...state, winner: "dark", resultType: "normal" }, "dark");
  const marsWin = engine.evaluateState({ ...state, winner: "dark", resultType: "mars" }, "dark");
  const koksWin = engine.evaluateState({ ...state, winner: "dark", resultType: "koks" }, "dark");
  assert.ok(koksWin > marsWin);
  assert.ok(marsWin > normalWin);
});

test("v15 clears the last start-zone checker when that changes Koks to Mars", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 4 },
    4: { color: "dark", count: 1 },
    5: { color: "white", count: 1 },
    10: { color: "dark", count: 1 },
    15: { color: "dark", count: 1 },
    18: { color: "dark", count: 1 },
    21: { color: "dark", count: 3 },
    23: { color: "dark", count: 2 },
    24: { color: "dark", count: 2 },
  }, {
    dice: [6, 6, 6, 6],
    rolled: [6, 6, 6, 6],
    off: { white: 14, dark: 0 },
  });

  const plan = engine.plan(state, { maxCandidates: 128, timeLimitMs: 3000 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.equal(game.resultTypeFor({ ...state, off: { white: 15, dark: 0 } }, "white"), "koks");
  assert.ok(plan.some(move => move.from === 10 && move.die === 6), JSON.stringify(plan));
  assert.equal(countStartZone(after, "dark"), 0);
  assert.equal(game.resultTypeFor({ ...after, off: { white: 15, dark: 0 } }, "white"), "mars");
});

test("N7C6-M3SL final bot turn clears both Koks checkers with 1:5", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    4: { color: "dark", count: 1 },
    6: { color: "dark", count: 2 },
    7: { color: "dark", count: 1 },
    10: { color: "dark", count: 1 },
    13: { color: "dark", count: 3 },
    14: { color: "dark", count: 2 },
    15: { color: "dark", count: 3 },
    18: { color: "dark", count: 1 },
    24: { color: "dark", count: 1 },
  }, {
    dice: [1, 5],
    rolled: [1, 5],
    off: { white: 14, dark: 0 },
  });

  const plan = engine.plan(state, { maxCandidates: 128, timeLimitMs: 3000 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.deepEqual(JSON.parse(JSON.stringify(plan)), [
    { from: 7, die: 1 },
    { from: 10, die: 5 },
  ]);
  assert.equal(countStartZone(after, "dark"), 0);
  assert.equal(game.resultTypeFor({ ...after, off: { white: 15, dark: 0 } }, "white"), "mars");
});

test("WCVN-9VRM roll 27 releases the head under a five-point fence", () => {
  const { engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "white", count: 1 },
    2: { color: "white", count: 1 },
    3: { color: "white", count: 1 },
    4: { color: "white", count: 1 },
    5: { color: "white", count: 1 },
    6: { color: "dark", count: 2 },
    7: { color: "white", count: 2 },
    8: { color: "white", count: 2 },
    9: { color: "white", count: 1 },
    10: { color: "white", count: 2 },
    11: { color: "white", count: 2 },
    12: { color: "dark", count: 5 },
    13: { color: "white", count: 1 },
    14: { color: "dark", count: 4 },
    15: { color: "dark", count: 2 },
    17: { color: "dark", count: 2 },
  }, {
    dice: [6, 6, 6, 6],
    rolled: [6, 6, 6, 6],
  });

  const plan = engine.plan(state, { maxCandidates: 128, timeLimitMs: 3000 });
  assert.ok(plan.some(move => move.from === 12), JSON.stringify(plan));
});

test("v14 only compares reply-analyzed candidates when analysis is available", () => {
  const { engine } = loadBrowserEngine();
  engine.setExperience([], "analysis-comparability");
  const ranked = engine.rank(tacticalThreatState(), { maxCandidates: 128, timeLimitMs: 3000 });

  assert.ok(ranked.length >= 2);
  assert.ok(ranked[0].tactical, JSON.stringify(ranked[0].sequence));
  assert.ok(ranked.every(candidate => candidate.tactical));
});

test("v14 experience corrects but cannot overpower immediate position analysis", () => {
  const { engine } = loadBrowserEngine();
  const state = tacticalThreatState();
  engine.setExperience([], "bounded-experience");
  const baseline = engine.rank(state, { maxCandidates: 128, timeLimitMs: 3000 });
  const descriptor = baseline[0].experience;
  engine.setExperience([{
    contextKey: descriptor.contextKey,
    actionKey: descriptor.actionKey,
    samples: 200,
    losses: 200,
    lossWeight: 800,
    severeLosses: 200,
    signalWeight: 1000,
  }], "bounded-experience");

  const learned = engine.rank(state, { maxCandidates: 128, timeLimitMs: 3000 });
  const matching = learned.find(candidate => candidate.experience?.actionKey === descriptor.actionKey);
  assert.ok(matching);
  assert.ok(matching.experienceAdjustment <= -5000000);
  assert.ok(matching.experienceAdjustment >= -18000000);
  engine.setExperience([], "bounded-experience");
});

test("shared long-bot experience is exposed by a read-only aggregate RPC", () => {
  const schema = fs.readFileSync(path.join(ROOT, "supabase/schema.sql"), "utf8");
  const durability = fs.readFileSync(path.join(ROOT, "supabase/bot-training-durability.sql"), "utf8");
  const client = fs.readFileSync(path.join(ROOT, "rooms-client.js"), "utf8");
  const controller = fs.readFileSync(path.join(ROOT, "game-controller.js"), "utf8");

  assert.match(schema, /get_long_bot_experience_patterns\(\s*p_player_name text default null/);
  assert.match(schema, /winner <> bot_color/);
  assert.match(schema, /harm_signal >= 1\.1/);
  assert.match(schema, /'creditVersion', 8/);
  assert.match(schema, /'wins', wins/);
  assert.match(schema, /'winWeight', win_weight/);
  assert.match(schema, /'lossWeight', loss_weight/);
  assert.match(schema, /familyActionKey/);
  assert.match(schema, /engine_version in \('long-analytic-v29', 'long-analytic-v30', 'long-analytic-v31', 'long-analytic-v32', 'long-analytic-v33', 'long-analytic-v34'\)/);
  assert.match(schema, /Guest bot game must match the finished room snapshot/);
  assert.match(schema, /rooms_archive_finished_bot_training/);
  assert.match(schema, /archive_finished_bot_training_game/);
  assert.match(controller, /botGameFinalizePromise/);
  assert.match(client, /setExperience\(patterns, "server"\)/);
  assert.match(client, /p_player_name: resolvedPlayerName \|\| null/);
  assert.match(controller, /ensureAutoProgressAfterExperience/);
  assert.match(client, /narduh-long-bot-server-experience-v15/);
  assert.match(durability, /begin;/);
  assert.match(durability, /rooms_archive_finished_bot_training/);
  assert.match(durability, /on conflict \(room_code\) do update/);
  assert.match(durability, /commit;/);
});

test("U3DQ-PGZX move 11 keeps the point that prevents a head-built fence", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    2: { color: "dark", count: 1 },
    4: { color: "dark", count: 1 },
    5: { color: "dark", count: 1 },
    6: { color: "dark", count: 3 },
    7: { color: "white", count: 1 },
    8: { color: "white", count: 1 },
    9: { color: "dark", count: 2 },
    11: { color: "dark", count: 1 },
    12: { color: "dark", count: 5 },
    17: { color: "white", count: 1 },
    18: { color: "dark", count: 1 },
    19: { color: "white", count: 2 },
    20: { color: "white", count: 1 },
    21: { color: "white", count: 1 },
    22: { color: "white", count: 1 },
    23: { color: "white", count: 2 },
    24: { color: "white", count: 5 },
  }, {
    dice: [4, 5],
    rolled: [4, 5],
  });

  const plan = engine.plan(state, { maxCandidates: 300, timeLimitMs: 2000 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.deepEqual(JSON.parse(JSON.stringify(after.points[18])), { color: "dark", count: 1 });
  assert.ok(!plan.some(move => move.from === 18));
});

test("v19 search is deterministic and bounded by analyzed nodes instead of wall time", () => {
  const { engine } = loadBrowserEngine();
  const source = [
    fs.readFileSync(path.join(ROOT, "bot-engine/long/engine.ts"), "utf8"),
    fs.readFileSync(path.join(ROOT, "bot-engine/long/analysis.ts"), "utf8"),
  ].join("\n");
  assert.doesNotMatch(source, /Date\.now\(\)/);

  const state = tacticalThreatState();
  const options = { maxCandidates: 64, analysisNodeBudget: 1150 };
  const plans = Array.from({ length: 4 }, () => engine.plan(
    JSON.parse(JSON.stringify(state)),
    options,
  ));
  plans.slice(1).forEach(plan => assert.deepEqual(
    JSON.parse(JSON.stringify(plan)),
    JSON.parse(JSON.stringify(plans[0])),
  ));

  const decision = engine.consumeLastDecision();
  assert.equal(decision.selected.features.analysisNodeBudget, 1150);
  assert.ok(decision.selected.features.analysisNodesUsed <= 1150);
});

test("the current hard profile retains a useful last-head anchor while using both dice", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    1: { color: "dark", count: 2 },
    2: { color: "dark", count: 1 },
    3: { color: "white", count: 1 },
    4: { color: "white", count: 3 },
    5: { color: "white", count: 1 },
    6: { color: "dark", count: 1 },
    7: { color: "white", count: 1 },
    8: { color: "dark", count: 1 },
    9: { color: "dark", count: 4 },
    11: { color: "dark", count: 1 },
    12: { color: "dark", count: 1 },
    13: { color: "white", count: 1 },
    16: { color: "white", count: 1 },
    17: { color: "dark", count: 1 },
    18: { color: "white", count: 3 },
    19: { color: "dark", count: 1 },
    20: { color: "dark", count: 1 },
    21: { color: "white", count: 1 },
    22: { color: "white", count: 2 },
    23: { color: "dark", count: 1 },
    24: { color: "white", count: 1 },
  }, {
    dice: [3, 5],
    rolled: [3, 5],
  });

  const plan = engine.plan(state, { maxCandidates: 64, analysisNodeBudget: 1150 });
  assert.equal(plan.some(move => move.from === 12), false, JSON.stringify(plan));
  assert.equal(plan.length, 2, 'retention must still consume the maximum legal dice');
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));
  assert.equal(after.points[12]?.count || 0, 1);
  assert.equal(game.hasAnyMoves(after), false);
});

test("v19 five-game regression enters four outside checkers before a home shuffle", () => {
  const { game, engine } = loadBrowserEngine();
  const state = longState({
    2: { color: "white", count: 1 },
    3: { color: "white", count: 2 },
    4: { color: "white", count: 4 },
    5: { color: "white", count: 3 },
    6: { color: "white", count: 4 },
    10: { color: "white", count: 1 },
    13: { color: "dark", count: 1 },
    15: { color: "dark", count: 1 },
    16: { color: "dark", count: 6 },
    17: { color: "dark", count: 2 },
    20: { color: "dark", count: 2 },
    21: { color: "dark", count: 3 },
  }, {
    dice: [3, 3, 3, 3],
    rolled: [3, 3, 3, 3],
  });

  const outsideBefore = countOutsideHome(state, "dark");
  const plan = engine.plan(state, { maxCandidates: 64, analysisNodeBudget: 1150 });
  const after = JSON.parse(JSON.stringify(state));
  plan.forEach(move => game.applyMove(after, move.from, move.die, { autoEnd: false }));

  assert.equal(countOutsideHome(after, "dark"), outsideBefore - 4);
  assert.ok(!plan.some(move => move.from === 16), JSON.stringify(plan));
});

function countHome(state, color) {
  const path = color === "white"
    ? [24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
    : [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13];
  return Object.entries(state.points || {}).reduce((total, [point, data]) => {
    if (data.color !== color) return total;
    const pos = path.indexOf(Number(point));
    return total + (pos >= 18 && pos <= 23 ? data.count : 0);
  }, state.off?.[color] || 0);
}

function countOutsideHome(state, color) {
  return 15 - countHome(state, color);
}

function countStartZone(state, color) {
  const start = color === "white"
    ? [24, 23, 22, 21, 20, 19]
    : [12, 11, 10, 9, 8, 7];
  return start.reduce((total, point) => {
    const stack = state.points?.[point];
    return total + (stack?.color === color ? stack.count : 0);
  }, 0);
}
