'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadRuntime, afterPositionKey, applyLegalSequence } = require('../scripts/generate-long-bot-shadow-replay');
const { liveOptions } = require('../scripts/long-bot-board-model-worker');
const { game, engine } = loadRuntime();

function board(turn, dark, white, dice) {
  const state = Object.assign(game.initialState('long'), {
    phase:'move', turn, points:{}, firstMoveDone:{dark:true, white:true}, dice, rolled:[...dice],
  });
  for (const [color, stacks] of Object.entries({ dark, white })) {
    for (const [point, count] of Object.entries(stacks)) state.points[point] = { color, count };
  }
  return state;
}
const target = board('dark', {9:1,10:1,12:12,23:1}, {16:1,20:1,21:1,24:12}, [1,6]);

// A white example and a dark target have a different race balance (pd4 vs
// pd2). The old action matcher cannot reach the target. The two positions
// nevertheless admit the same idea of extending a blockade.
function example() {
  const state = board('white', {6:1,12:9,22:5}, {7:1,18:1,20:1,24:12}, [3,1]);
  const baselineMoves = [{from:24,to:21,die:3},{from:21,to:20,die:1}];
  const preferredMoves = [{from:18,to:15,die:3},{from:24,to:23,die:1}];
  const describe = moves => {
    assert.ok(applyLegalSequence(game, state, moves));
    return engine.describeSequence(state, moves, liveOptions(state)).experience;
  };
  const base = describe(baselineMoves), proposed = describe(preferredMoves);
  // Synthetic server receipt. Tests of the native screening worker are separate.
  const receipt = {
    policyImplementationId:engine.policyImplementationId,
    sourceFingerprint:'c'.repeat(64), runtimeDigest:'a'.repeat(64),
  };
  return {
    ...receipt, creditVersion:10, evidenceSchema:'long-server-board-model-pattern-v1',
    trustDomain:'nardu/server-long-bot-board-model/v1', reviewerVersion:'long-board-model-review-v1',
    scoreSemantics:'heuristic-turn-equity-v1', outcomeUsed:false, terminalOutcomeConfirmed:false,
    samples:1, losses:0, wins:0, aggregateId:'b'.repeat(64),
    positionKey:engine.boardLessonPositionKey(state), contextKey:base.contextKey,
    actionKey:base.actionKey, preferredActionKey:proposed.actionKey, baselineMoves, preferredMoves,
    utilityGain:.1, equityGain:.1, diceOutcomes:21, diceWeight:36,
    baseline:{utility:0, expectedEquity:0, lowerTailEquity:0, selfEvaluation:0, opponentEvaluation:0},
    recommended:{utility:.1, expectedEquity:.1, lowerTailEquity:.1, selfEvaluation:0, opponentEvaluation:0},
    screening:{...receipt, schema:'long-native-terminal-regression-screen-v1', complete:true,
      accepted:true, comparison:1, sampleCount:1, terminalOutcomeConfirmed:false,
      sameFutureDice:true, color:'white'},
  };
}

test('a different board and colour can use an independently rescored blockade idea', () => {
  const lesson = example();
  function rank(session, patterns) {
    engine.beginExperienceSession(session);
    engine.setExperience(patterns, 'server');
    assert.equal(engine.freezeExperience().size, patterns.length);
    return engine.rank(target, liveOptions(target))[0];
  }
  const cold = rank('cold', []), warm = rank('warm', [lesson]);
  assert.match(lesson.contextKey, /\|pd4\|/);
  assert.match(cold.experience.contextKey, /\|pd2\|/);
  assert.notEqual(afterPositionKey(cold.after), afterPositionKey(warm.after));
  assert.equal(afterPositionKey(applyLegalSequence(game, target, warm.sequence)), afterPositionKey(warm.after));
  assert.equal(warm.features.experienceChangedDecision, 1);
  assert.equal(warm.features.boardModelLessonTransferred, 1);
  assert.equal(warm.boardModelLesson.contextDistance, null);
  assert.equal(warm.boardModelLesson.independentSources, 1);
  assert.ok(warm.boardModelLesson.transferGoals.includes('extend-prime'));
  assert.ok(warm.features.boardModelLessonUtilityGain >= .025);
  assert.equal(warm.tactical.plies, 4);
  assert.equal(warm.tactical.rolls, 21);
  assert.equal(warm.tactical.distributionWeight, 36);
  assert.ok(warm.features.boardModelTransferCompared <= 2);
  assert.ok(warm.features.boardModelLessonAnalysisNodesUsed <= warm.features.boardModelLessonAnalysisNodeBudget);
  assert.ok(warm.features.boardModelLessonAnalysisNodeBudget <= 336);
  const stale = rank('stale', [{...lesson, screening:{...lesson.screening, sameFutureDice:false}}]);
  assert.equal(afterPositionKey(cold.after), afterPositionKey(stale.after));
});

test('nearby defences require corroboration of the same goal from independent games', async () => {
  const { transferDistance, transferSupport } = await import('../bot-engine/long/engine.ts');
  const current = 'cd1:r3s3b1a0e2d1';
  assert.equal(transferDistance(current, current), 0);
  assert.equal(transferDistance(current, 'cd1:r2s3b0a0e2d1'), 2);
  for (const other of [null, 'cd1:r3s3b1a1e2d1', 'cd1:r1s3b1a0e2d1', 'cd1:r2s2b0a0e2d1']) {
    assert.equal(transferDistance(current, other), Infinity);
  }
  const item = (id, game, goal='extend-prime') => ({
    distance:1, near:Infinity, contrasts:[], goals:[goal],
    lesson:{aggregateId:id, sourceFingerprint:game},
  });
  const a = item('a', 'one'), b = item('b', 'one');
  const support = examples => transferSupport(examples, ['extend-prime','restrict-replies'], new Map(), new Map());
  assert.equal(support([a,b]).length, 0);
  assert.equal(support([a,item('c','two','restrict-replies')]).length, 0);
  assert.equal(support([a,b,item('d','two')]).length, 2);
  assert.equal(support([{...a,distance:0}]).length, 1);
});

test('invalid game evidence cannot create a new tactical goal', async () => {
  const { screenedPlanGoals } = await import('../bot-engine/long/engine.ts');
  const { createNarduGameAdapter } = await import('../bot-engine/long/nardu-game-adapter.ts');
  const adapter = createNarduGameAdapter(game, {generatedSequenceFastPath:true});
  const l = example();
  const goals = (lesson, phase='head-development') => screenedPlanGoals(lesson, adapter, phase);
  assert.ok(goals(l).length);
  assert.deepEqual(goals(l,'route'), []);
  assert.deepEqual(goals(l,'bearoff'), []);
  assert.deepEqual(goals({...l, screening:{...l.screening,color:'dark'}}), []);
  assert.deepEqual(goals({...l, baselineMoves:[{from:2,to:1,die:1},l.baselineMoves[1]]}), []);
  assert.deepEqual(goals({...l, sourceFingerprint:''}), []);
  const key = JSON.parse(l.positionKey);
  key[6] = [1,1,1,1];
  assert.deepEqual(goals({...l, positionKey:JSON.stringify(key)}), []);
  assert.deepEqual(goals({...l, preferredMoves:l.preferredMoves.slice(0,1),
    baselineMoves:l.baselineMoves.slice(0,1)}), []);
  assert.deepEqual(goals({...l, preferredMoves:l.baselineMoves}), []);
});

test('a general attack lesson must have a target and must preserve a critical escape', async () => {
  const { preservesTransferredPlan } = await import('../bot-engine/long/engine.ts');
  const support = [{ matches:0, shared:['restrict-replies'] }];
  const current = board('dark', {6:1,8:1,12:12,19:1}, {17:1,18:2,24:12}, [3,1]);
  const row = { after:board('dark', {3:1,8:1,11:1,12:11,19:1}, {17:1,18:2,24:12}, [3,1]) };
  assert.equal(preservesTransferredPlan(current, 'dark', row, {after:current}, support), false);
  const blocked = board('dark', {12:14,6:1}, {11:3,10:3,9:3,8:3,7:3}, [2,3]);
  const keep = {after:blocked, features:{outsideReduction:0}};
  const leave = {after:board('dark', {12:14,1:1}, {11:3,10:3,9:3,8:3,7:3}, [2,3]),
    features:{outsideReduction:0}};
  const direct = [{ matches:1, shared:[] }];
  assert.equal(preservesTransferredPlan(blocked, 'dark', keep, keep, direct), true);
  assert.equal(preservesTransferredPlan(blocked, 'dark', leave, keep, direct), false);
  assert.equal(preservesTransferredPlan(blocked, 'dark', keep,
    {...keep, features:{outsideReduction:1}}, direct), false);
});

test('a longer row outside contact does not imply pressure', async () => {
  const { transferGoals } = await import('../bot-engine/long/engine.ts');
  const base = {run:2, pressure:8, blocked:4, gates:1, start:5, gateway:6};
  assert.deepEqual(transferGoals(base, {...base, run:3}), []);
  assert.deepEqual(transferGoals(base, {...base, gates:2, blocked:6}), ['close-exit']);
  assert.deepEqual(transferGoals(base, {...base, start:4, gateway:5}), ['escape-rear']);
});
