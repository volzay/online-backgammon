const assert = require("node:assert/strict");
const test = require("node:test");

const simulator = require("../scripts/simulate-short-bot-regression");

function archivedState(runtime, { points, bar, off, dice }) {
  const state = runtime.game.initialState("short");
  state.points = JSON.parse(JSON.stringify(points));
  state.bar = { white: 0, dark: 0, ...bar };
  state.off = { white: 0, dark: 0, ...off };
  state.turn = "dark";
  state.phase = "move";
  state.dice = [...dice];
  state.rolled = [...dice];
  state.turnMoves = [];
  state.winner = null;
  return state;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function analyze(runtime, state) {
  const request = runtime.engine.prepareWildbgRequest(state);
  return runtime.wildbgAnalyzer.analyze(
    request.board,
    request.die1,
    request.die2,
    request.isOnePointer,
  );
}

function rawTopPlan(runtime, state, analysis) {
  const plan = runtime.engine.planFromWildbgAnalysis(state, {
    ...analysis,
    moves: [analysis.moves[0]],
  });
  runtime.engine.consumeLastDecision();
  return plain(plan);
}

const XUC3_BOT5 = {
  dice: [6, 1],
  points: {
    1: { color: "white", count: 2 },
    4: { color: "white", count: 2 },
    5: { color: "dark", count: 1 },
    6: { color: "white", count: 4 },
    8: { color: "white", count: 4 },
    12: { color: "dark", count: 5 },
    13: { color: "white", count: 3 },
    17: { color: "dark", count: 4 },
    19: { color: "dark", count: 3 },
    20: { color: "dark", count: 2 },
  },
};

const XUC3_BOT7 = {
  dice: [2, 5],
  points: {
    1: { color: "white", count: 2 },
    2: { color: "white", count: 2 },
    4: { color: "white", count: 3 },
    5: { color: "dark", count: 1 },
    6: { color: "white", count: 2 },
    8: { color: "white", count: 4 },
    12: { color: "dark", count: 2 },
    13: { color: "white", count: 2 },
    16: { color: "dark", count: 2 },
    17: { color: "dark", count: 1 },
    18: { color: "dark", count: 2 },
    19: { color: "dark", count: 3 },
    20: { color: "dark", count: 2 },
    21: { color: "dark", count: 2 },
  },
};

const XUC3_BOT10 = {
  dice: [6, 3],
  bar: { dark: 1 },
  off: { white: 3 },
  points: {
    1: { color: "white", count: 2 },
    2: { color: "white", count: 3 },
    3: { color: "white", count: 2 },
    4: { color: "white", count: 2 },
    5: { color: "white", count: 3 },
    16: { color: "dark", count: 2 },
    17: { color: "dark", count: 3 },
    18: { color: "dark", count: 2 },
    19: { color: "dark", count: 2 },
    20: { color: "dark", count: 2 },
    21: { color: "dark", count: 2 },
    22: { color: "dark", count: 1 },
  },
};

const XUC3_BOT16 = {
  dice: [3, 5],
  off: { white: 14, dark: 3 },
  points: {
    1: { color: "white", count: 1 },
    19: { color: "dark", count: 4 },
    20: { color: "dark", count: 1 },
    21: { color: "dark", count: 3 },
    22: { color: "dark", count: 1 },
    23: { color: "dark", count: 2 },
    24: { color: "dark", count: 1 },
  },
};

function lessonFor(runtime, state, analysis, target) {
  const request = runtime.engine.prepareWildbgRequest(state);
  return { schema: 'short-reply-36-v1', modelSha256: runtime.engine.modelSha256,
    id: 'a'.repeat(64), board: Array.from(request.board), dice: [request.die1, request.die2],
    positionKey: runtime.engine.positionKey(request.board, state.dice),
    baselinePosition: Array.from(analysis.moves[0].position), chosenPosition: Array.from(analysis.moves[target].position),
    baselineReplyEquity: -0.5, chosenReplyEquity: -0.45,
    sourceSamples: 1, diceOutcomes: 21, diceWeight: 36 };
}

test("XUC3 BOT5 requires complete matched reply evidence before overriding the neural move", () => {
  const runtime = simulator.loadRuntime();
  const state = archivedState(runtime, XUC3_BOT5);
  const analysis = analyze(runtime, state);
  assert.deepEqual(plain(runtime.engine.plan(state)), rawTopPlan(runtime,state,analysis));
  runtime.engine.consumeLastDecision();
  const lesson = lessonFor(runtime,state,analysis,6);
  runtime.engine.setVerifiedLessons([{...lesson,diceWeight:35}]);
  assert.deepEqual(plain(runtime.engine.plan(state)), rawTopPlan(runtime,state,analysis));
  runtime.engine.consumeLastDecision();
  runtime.engine.setVerifiedLessons([lesson]);
  const plan = plain(runtime.engine.plan(state));
  const decision = runtime.engine.consumeLastDecision();
  assert.deepEqual(plan,[{from:5,die:6},{from:11,die:1}]);
  assert.equal(decision.engine.choiceReason,'verified-reply-experience');
  assert.equal(decision.engine.selectedRank,6);
  assert.equal(decision.engine.replyEvidence.diceWeight,36);
  assert.ok(decision.engine.replyEvidence.gain>=0.005);
});

test("XUC3-2ZA5 BOT7 does not overfit the rear-checker rescue policy", () => {
  const runtime = simulator.loadRuntime();
  const state = archivedState(runtime, XUC3_BOT7);
  const analysis = analyze(runtime, state);
  const top = [{ from: 12, die: 2 }, { from: 12, die: 5 }];

  assert.deepEqual(rawTopPlan(runtime, state, analysis), top);
  assert.deepEqual(plain(runtime.engine.plan(state)), top);

  const decision = runtime.engine.consumeLastDecision();
  assert.equal(decision.engine.choiceReason, "wildbg-top");
  assert.equal(decision.engine.originalRank, 0);
  assert.equal(decision.engine.selectedRank, 0);
  assert.equal(decision.engine.candidateCount, 46);
});

test("uncausal game-outcome counts cannot override a near-equity WildBG choice", () => {
  const runtime = simulator.loadRuntime();
  const state = archivedState(runtime, XUC3_BOT7);
  const analysis = plain(analyze(runtime, state));

  analysis.moves[1].equity = analysis.moves[0].equity - 0.005;
  analysis.moves[1].score = analysis.moves[1].equity;
  assert.deepEqual(
    plain(runtime.engine.planFromWildbgAnalysis(state, analysis)),
    [{ from: 12, die: 2 }, { from: 12, die: 5 }],
    "without learned evidence the frozen WildBG top move must win the near tie",
  );
  const baseline = runtime.engine.consumeLastDecision();
  const topExperience = baseline.selected.experience;
  const learnedExperience = baseline.alternatives[0].experience;
  assert.equal(baseline.alternatives[0].wildbgRank, 1);

  runtime.engine.setExperience([{
    ...topExperience,
    samples: 64,
    wins: 0,
    losses: 64,
    winWeight: 0,
    lossWeight: 64,
  }, {
    ...learnedExperience,
    samples: 64,
    wins: 64,
    losses: 0,
    winWeight: 64,
    lossWeight: 0,
  }], "xuc3-regression");

  assert.deepEqual(plain(runtime.engine.planFromWildbgAnalysis(state, analysis)),
    [{from:12,die:2},{from:12,die:5}]);
  const learned = runtime.engine.consumeLastDecision();
  assert.equal(learned.engine.choiceReason,'wildbg-top');
  assert.equal(learned.engine.experienceApplied,false);
  assert.equal(learned.experienceSize,2);

});

test("XUC3 BOT10 preserves the neural plan until a complete position-matched lesson is available", () => {
  const runtime=simulator.loadRuntime();
  const state=archivedState(runtime,XUC3_BOT10);
  const analysis=analyze(runtime,state);
  assert.deepEqual(plain(runtime.engine.plan(state)),rawTopPlan(runtime,state,analysis));
  runtime.engine.consumeLastDecision();
  const lesson=lessonFor(runtime,state,analysis,1);
  for(const invalid of [{...lesson,modelSha256:'0'.repeat(64)},
    {...lesson,chosenReplyEquity:-0.6}, {...lesson,positionKey:lesson.positionKey+'changed'}]) {
    assert.equal(runtime.engine.setVerifiedLessons([invalid]),0);
  }
  runtime.engine.setVerifiedLessons([lesson]);
  assert.deepEqual(plain(runtime.engine.plan(state)),[{from:-1,die:6},{from:17,die:3}]);
  const decision=runtime.engine.consumeLastDecision();
  assert.equal(decision.engine.choiceReason,'verified-reply-experience');
  assert.equal(decision.selected.features.madeGain,0);
});

test("XUC3-2ZA5 BOT16 bears off two checkers when WildBG equities are tied", () => {
  const runtime = simulator.loadRuntime();
  const state = archivedState(runtime, XUC3_BOT16);
  const analysis = analyze(runtime, state);

  assert.deepEqual(
    rawTopPlan(runtime, state, analysis),
    [{ from: 19, die: 3 }, { from: 19, die: 5 }],
    "the saturated WildBG top move must reproduce the archived home shuffle",
  );
  const plan = runtime.engine.plan(state);
  assert.deepEqual(
    plain(plan),
    [{ from: 20, die: 5 }, { from: 22, die: 3 }],
  );

  const decision = runtime.engine.consumeLastDecision();
  assert.equal(decision.engine.choiceReason, "equal-equity-bearoff");
  assert.equal(decision.engine.policyPhase, "bearoff");
  assert.equal(decision.engine.originalRank, 0);
  assert.equal(decision.engine.selectedRank, 2);
  assert.equal(decision.engine.originalEquity, decision.engine.equity);
  assert.equal(decision.selected.features.offGain, 2);
  assert.equal(decision.selected.features.homeShuffleMoves, 0);

  const after = plain(state);
  simulator.applyPlan(runtime.game, after, plan, "hard bot");
  assert.equal(after.off.dark, 5);
});
