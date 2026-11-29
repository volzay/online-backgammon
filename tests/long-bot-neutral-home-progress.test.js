const test = require('node:test');
const assert = require('node:assert/strict');
const modules = Promise.all(['metrics', 'engine'].map(name => import(`../bot-engine/long/${name}.ts`)));

// Independent route geometry: a rear group still faces a fence, but the
// opponent's first quarter is empty and cannot threaten the forward bridge.
function position() {
  const points = {};
  for (const [color, stacks] of Object.entries({
    dark:{ 10:3, 8:3, 2:2, 22:3, 20:1, 18:3 },
    white:{ 7:3, 6:3, 5:3, 17:3, 13:3 },
  })) for (const [point, count] of Object.entries(stacks)) points[point] = { color, count };
  return { variant:'long', points, turn:'dark', off:{ dark:0, white:0 } };
}
function rotate(state) {
  return { ...state, turn:'white', points:Object.fromEntries(Object.entries(state.points)
    .map(([p, s]) => [(Number(p) + 11) % 24 + 1,
      { ...s, color:s.color === 'dark' ? 'white' : 'dark' }])) };
}
function candidate(entry = 0) {
  const features = Object.fromEntries(['headGain', 'startZoneReduction', 'resultSafetyAfter',
    'primeRunAfter', 'primeScoreAfter', 'opponentMoveBlockAfter', 'trapDelta',
    'fenceClosureDelta', 'escapeGatewayDelta', 'latentFenceExposureDelta',
    'prospectiveFenceExtensionDelta', 'headAnchorValueAfter', 'homeShuffleMoves',
    'unsupportedHomeDebtAfter', 'headLandingBreak', 'laggardDebtDelta', 'maxRouteTowerAfter'].map(k => [k, 0]));
  Object.assign(features, { outsideReduction:entry, homeEntryMoves:entry,
    pipGain:4, outsidePipGain:4 - entry });
  const tactical = { decisionModel:'heuristic-turn-equity-v1', distributionComplete:true,
    rolls:21, distributionWeight:36, doublesExpanded:true, plies:2, adaptiveUtility:0,
    expectedEquity:0, lowerTailEquity:0, upperTailEquity:0, worstEquity:0 };
  return { features, tactical, score:entry ? 5 : 10 };
}

for (const mirrored of [false, true]) {
  const color = mirrored ? 'white' : 'dark';
  test(`bridge defense expires only after the enemy has passed it for ${color}`, async () => {
    const [M] = await modules;
    let state = position();
    if (mirrored) state = rotate(state);
    const before = M.contactDefenseProfile(state, color);
    assert.ok(before.rear > 5 && M.opponentFenceRun(state, color) >= 2);
    assert.equal(before.unsupportedHomeDebt, 0);
    const from = mirrored ? 5 : 17, to = mirrored ? 11 : 23;
    state.points[from].count--;
    state.points[to] = { color:mirrored ? 'dark' : 'white', count:1 };
    assert.ok(M.contactDefenseProfile(state, color).unsupportedHomeDebt > 0);
  });

  test(`equal-pip home entry reserves a comparison and wins only with complete noninferior replies for ${color}`, async () => {
    const [, E] = await modules;
    const state = mirrored ? rotate(position()) : position();
    const baseline = candidate(), entry = candidate(1), other = candidate();
    baseline.positionKey = 'baseline'; entry.positionKey = 'entry'; other.positionKey = 'other';
    assert.equal(E.isNeutralHomeProgress(state, color, entry, baseline), true,
      'spending part of the same roll inside home must not count as lost progress');
    const reserved = E.reserveNeutralHomeProgress(state, color, [baseline, other], [entry], 2);
    assert.deepEqual(reserved, [baseline, entry]);
    assert.equal(E.prioritizeNeutralHomeProgress(state, color, [baseline, entry])[0], entry);
    for (const [field, value] of [['distributionComplete', false], ['lowerTailEquity', -0.01],
      ['expectedEquity', -0.01], ['worstEquity', -0.01], ['plies', 4]]) {
      const b = candidate(), c = candidate(1); c.tactical[field] = value;
      assert.equal(E.prioritizeNeutralHomeProgress(state, color, [b, c])[0], b, field);
    }
    for (const field of ['primeRunAfter', 'opponentMoveBlockAfter', 'escapeGatewayDelta', 'pipGain', 'laggardDebtDelta']) {
      const b = candidate(), c = candidate(1); c.features[field] = b.features[field] - 1;
      assert.equal(E.isNeutralHomeProgress(state, color, c, b), false, field);
    }
    const crowded = candidate(1); crowded.features.maxRouteTowerAfter = 7;
    const distributed = candidate(); distributed.features.maxRouteTowerAfter = 6;
    assert.equal(E.isNeutralHomeProgress(state, color, crowded, distributed), false);
    const b = candidate(), c = candidate(1); b.after = state; c.after = state;
    assert.equal(E.preservesContactDefense(state, color, b, c), false,
      'model advice cannot undo structurally safe home progress');
  });
}

test('partial-prime rewards distinguish one tail checker from the remaining army', async () => {
  const [M] = await modules;
  const state = { points:{ 23:{ color:'white', count:1 }, 22:{ color:'dark', count:1 },
    21:{ color:'dark', count:1 }, 20:{ color:'dark', count:1 }, 19:{ color:'dark', count:1 },
    10:{ color:'white', count:14 } } };
  assert.equal(M.blockingPrimeTargetFraction(state, 'dark'), 1 / 15);
  state.points[23].count = 14; state.points[10].count = 1;
  assert.equal(M.blockingPrimeTargetFraction(state, 'dark'), 14 / 15);
  delete state.points[10]; state.points[23].count = 1;
  assert.equal(M.blockingPrimeTargetFraction(state, 'dark'), 1,
    'blocking the final remaining checker remains valuable');
});
