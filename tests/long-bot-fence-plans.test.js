const test = require('node:test');
const assert = require('node:assert/strict');
const { readRuntimeSnapshot } = require('../scripts/simulate-long-bot-regression');
const { createRuntimeFactory } = require('../scripts/compare-long-bot-experience');

const factory = createRuntimeFactory(readRuntimeSnapshot());
const options = {
  strategyProfile: 'v26', maxCandidates: 64, analysisNodeBudget: 480,
  weights: {
    opponentHeadFreedom: 48000, headLandingExposure: 62000, headRelease: 9800,
    foothold: 4300, homeEntry: 145000, rushPenalty: 12500, trapRisk: 62000,
    escapeGatewayRisk: 800000, distribution: 780,
  },
};

function choose(dice, dark, white) {
  const { game, engine } = factory();
  const s = game.initialState('long');
  Object.assign(s, { turn: 'dark', phase: 'move', rolled: dice, dice, points: {},
    firstMoveDone: { dark: true, white: true } });
  for (const [color, stacks] of Object.entries({ dark, white })) {
    assert.equal(Object.values(stacks).reduce((a, b) => a + b), 15);
    for (const [point, count] of Object.entries(stacks)) {
      assert.equal(s.points[point], undefined);
      s.points[point] = { color, count };
    }
  }
  const [chosen] = engine.rank(s, options);
  assert.equal(chosen.features.experienceChangedDecision, 0);
  assert.equal(chosen.tactical.distributionWeight, 36);
  assert.equal(chosen.tactical.plies, 4);
  assert.ok(chosen.features.analysisNodesUsed <= options.analysisNodeBudget);
  assert.ok(chosen.tactical.continuationFenceWeight >= 0
    && chosen.tactical.continuationFenceWeight <= 36);
  return { chosen, game, s };
}

test('EBLC-TNT3 #11 compares an early attack even with eleven checkers on the head', () => {
  const { chosen } = choose([1, 5], { 3:1, 12:11, 22:1, 23:2 },
    { 6:1, 8:1, 18:1, 19:2, 24:10 });
  assert.equal(chosen.features.fencePlanAttack, 1);
  for (const point of [23, 22, 21]) assert.equal(chosen.after.points[point].color, 'dark');
});

test('X2FM-RHP8 #13 keeps the block on point two and fills the gap on three', () => {
  const { chosen } = choose([3, 5], { 1:1, 2:1, 4:1, 6:1, 10:1, 12:10 },
    { 5:1, 8:1, 9:1, 18:1, 22:1, 23:1, 24:9 });
  assert.equal(chosen.features.fencePlanAttack, 1);
  for (const point of [1, 2, 3, 4]) assert.equal(chosen.after.points[point].color, 'dark');
  assert.equal(chosen.tactical.fenceClosureWeight, 0);
});

test('X2FM-RHP8 #33 protects the internal gap against all 36 weighted replies', async () => {
  const { fenceLanes, fenceReplyLevel } = await import('../bot-engine/long/analysis.ts');
  const { chosen, game } = choose([3, 4], { 2:5, 6:1, 9:2, 12:5, 15:1, 20:1 },
    { 1:1, 4:2, 5:1, 7:2, 8:2, 10:1, 11:1, 18:1, 21:1, 22:1, 23:1, 24:1 });
  assert.equal(chosen.features.fencePlanDefense, 1);
  assert.equal(chosen.after.points[6].color, 'dark');
  assert.equal(chosen.tactical.fenceClosureWeight, 0);
  // Recreate the historical 6→2, 12→9 instead of 6→2, 9→6.
  const old = structuredClone(chosen.after);
  delete old.points[6];
  old.points[9].count += 2;
  old.points[12].count--;
  const lanes = fenceLanes(old, 'dark').filter(lane => !lane.held);
  let weight = 0;
  for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) {
    const dice = a === b ? [a,a,a,a] : [a,b];
    const state = { ...old, dice, rolled: dice, turn: 'white', turnMoves: [] };
    const replies = game.bestMoveSequences(state, 'white');
    if (fenceReplyLevel(state, 'white', lanes, replies) === 6) weight += a === b ? 1 : 2;
  }
  assert.equal(weight, 14);
});

test('WEXL-89V3 #14 prevents the immediate four-point extension at 21', () => {
  const { chosen } = choose([4, 6], { 5:1, 6:1, 7:1, 9:2, 12:9, 15:1 },
    { 3:1, 8:1, 10:1, 16:1, 19:1, 20:1, 23:1, 24:8 });
  assert.equal(chosen.after.points[21].color, 'dark');
});

test('WEXL-89V3 #20 keeps the escape rule from giving away point four', () => {
  const { chosen } = choose([3, 5], { 1:1, 6:2, 7:2, 9:1, 12:7, 15:1, 23:1 },
    { 3:1, 8:1, 10:2, 18:2, 19:1, 20:1, 21:1, 22:1, 24:5 });
  assert.equal(chosen.after.points[4].color, 'dark');
  assert.equal(chosen.after.points[9].color, 'dark');
});

test('a closing move must leave its source occupied and the lane must block a runner', async () => {
  const { fenceLanes, fenceReplyLevel } = await import('../bot-engine/long/analysis.ts');
  for (const color of ['white', 'dark']) {
    const attacker = color === 'dark' ? 'white' : 'dark';
    const p = i => color === 'dark' ? i : i + 12;
    const points = { [p(9)]: { color, count:1 } };
    for (const i of [4,5,6,7,8]) points[p(i)] = { color:attacker, count:1 };
    const lanes = fenceLanes({ points }, color).filter(lane => !lane.held);
    const moves = [[{ from:p(4), to:p(3) }]];
    assert.notEqual(fenceReplyLevel({ points }, attacker, lanes, moves), 6);
    points[p(4)].count++;
    assert.equal(fenceReplyLevel({ points }, attacker, lanes, moves), 6);
    delete points[p(9)];
    assert.deepEqual(fenceLanes({ points }, color), []);
  }
});
