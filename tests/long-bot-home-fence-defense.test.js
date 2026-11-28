const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const modules = Promise.all(['metrics', 'analysis', 'evaluator', 'nardu-game-adapter']
  .map(name => import(`../bot-engine/long/${name}.ts`)));

const context = { window:{} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../game.js'), 'utf8'), context);
const game = context.window.NarduGame;
function position(dark, white, dice = [2, 1]) {
  const state = game.initialState('long');
  state.points = Object.fromEntries([
    ...Object.entries(dark).map(([p, count]) => [p, { color:'dark', count }]),
    ...Object.entries(white).map(([p, count]) => [p, { color:'white', count }]),
  ]);
  Object.assign(state, { turn:'white', phase:'move', dice:[...dice], rolled:[...dice],
    firstMoveDone:{ white:true, dark:true }, headPlayedThisTurn:{ white:false, dark:false } });
  return state;
}
function rotate(state) {
  const result = JSON.parse(JSON.stringify(state));
  result.points = Object.fromEntries(Object.entries(result.points).map(([p, stack]) => [
    (Number(p) + 11) % 24 + 1,
    { ...stack, color:stack.color === 'white' ? 'dark' : 'white' },
  ]));
  result.turn = result.turn === 'white' ? 'dark' : 'white';
  return result;
}
const key = state => JSON.stringify(Object.entries(state.points)
  .sort(([a], [b]) => Number(a) - Number(b)));

for (const mirrored of [false, true]) {
  const defender = mirrored ? 'white' : 'dark';
  test(`fence reservation keeps a legal six-point closure beyond the leading replies for ${defender}`, async () => {
    const [M, A, V, N] = await modules;
    let state = position({ 12:8, 3:6, 15:1 }, { 24:9, 13:1, 6:1, 7:1, 8:1, 9:1, 10:1 });
    if (mirrored) state = rotate(state);
    const adapter = N.createNarduGameAdapter(game, { generatedSequenceFastPath:true });
    const legal = game.bestMoveSequences(state, state.turn);
    const boards = new Map();
    for (const sequence of legal) {
      const after = adapter.applySequence(state, sequence, state.turn);
      if (!boards.has(key(after))) boards.set(key(after), { sequence, after });
    }
    const all = [...boards.values()];
    const closing = all.find(x => M.opponentFenceRun(x.after, defender) === 6);
    const ordinary = all.filter(x => M.opponentFenceRun(x.after, defender) < 6).slice(0, 2);
    assert.ok(closing && ordinary.length === 2, 'fixture must offer distinct complete legal choices');
    const pool = [...ordinary.map(x => x.sequence), closing.sequence];
    const leading = A.sampledSequenceResults(adapter, state, state.turn, pool, 2, { preferLeading:true });
    assert.equal(leading.some(x => key(x.after) === key(closing.after)), false);
    assert.equal(A.hasFenceReplyThreat(state, defender), true);
    const reserved = A.sampledSequenceResults(adapter, state, state.turn, pool, 2, {
      preferLeading:true, fenceDefender:defender, weights:V.mergeWeights(),
    });
    assert.equal(reserved.length, 2);
    assert.equal(key(reserved[0].after), key(closing.after));
    assert.equal(new Set(reserved.map(x => key(x.after))).size, 2);
    for (const x of reserved) {
      const checked = JSON.parse(JSON.stringify(state));
      for (const move of x.sequence) assert.equal(game.applyMove(checked, move.from, move.die, { autoEnd:false }), true);
      assert.equal(key(checked), key(x.after));
    }
  });

  test(`home commitment remains exposed after head release for ${defender}`, async () => {
    const [M] = await modules;
    let state = position({ 12:6, 10:3, 8:2, 22:1, 18:3 }, { 24:9, 11:1, 7:1, 6:1, 5:1, 4:1, 1:1 });
    if (mirrored) state = rotate(state);
    assert.ok(M.headCheckers(state, defender) < 10);
    assert.ok(M.contactDefenseProfile(state, defender).unsupportedHomeDebt > 0);
    const from = mirrored ? 24 : 12, to = mirrored ? 22 : 10;
    state.points[to].count += state.points[from].count;
    delete state.points[from];
    assert.equal(M.headCheckers(state, defender), 0);
    assert.ok(M.contactDefenseProfile(state, defender).unsupportedHomeDebt > 0,
      'releasing the head must not pretend the rear army has crossed the fence');
  });
}

test('developed route support and a finished crossing permit home progress', async () => {
  const [M, A] = await modules;
  const supported = position({ 10:7, 8:2, 22:1, 21:1, 20:1, 18:3 },
    { 24:9, 11:1, 7:1, 6:1, 5:1, 4:1, 1:1 });
  assert.equal(M.contactDefenseProfile(supported, 'dark').bridge, 3);
  assert.equal(M.contactDefenseProfile(supported, 'dark').unsupportedHomeDebt, 0);
  const race = position({ 13:15 }, { 1:15 });
  assert.equal(M.contactDefenseProfile(race, 'dark').unsupportedHomeDebt, 0);
  assert.equal(A.hasFenceReplyThreat(race, 'dark'), false);
});

test('unreserved reply sampling retains its established leading order', async () => {
  const [, A] = await modules;
  const state = position({ 13:15 }, { 1:15 });
  const sequences = [[{ id:1 }], [{ id:2 }], [{ id:3 }]];
  const adapter = { applySequence:(_s, sequence) => ({ points:{ [sequence[0].id]:{ color:'white', count:1 } }, off:{ white:0, dark:0 } }) };
  assert.deepEqual(A.sampledSequenceResults(adapter, state, 'white', sequences, 2,
    { preferLeading:true }).map(x => x.sequence[0].id), [1, 2]);
});

test('live leaf evaluation carries future fence exposure and unsupported commitment through the search', async () => {
  const [M, , V] = await modules;
  const state = position({ 12:6, 10:3, 8:2, 22:1, 18:3 },
    { 24:9, 11:1, 7:1, 6:1, 5:1, 4:1, 1:1 });
  const weights = V.mergeWeights();
  const penalty = M.prospectiveFenceExtensionRisk(state, 'dark') * weights.trapRisk
    + M.contactDefenseProfile(state, 'dark').unsupportedHomeDebt * weights.escapeGatewayRisk * 24;
  assert.ok(penalty > 0);
  assert.equal(V.evaluateState(state, 'dark', weights, true),
    V.evaluateState(state, 'dark', weights, false) - penalty);
  const race = position({ 13:15 }, { 1:15 });
  assert.equal(V.evaluateState(race, 'dark', weights, true), V.evaluateState(race, 'dark', weights, false));
});

test('counterplay cannot promote an extra unsupported home entry over its defensive baseline', async () => {
  const { prioritizeAdaptiveCounterplay } = await import('../bot-engine/long/engine.ts');
  const state = position({ 12:6, 10:3, 8:2, 22:1, 18:3 },
    { 24:9, 11:1, 7:1, 6:1, 5:1, 4:1, 1:1 });
  const tactical = { decisionModel:'heuristic-turn-equity-v1', distributionComplete:true,
    rolls:21, distributionWeight:36, doublesExpanded:true, plies:2,
    adaptiveUtility:0, expectedEquity:0, lowerTailEquity:0, upperTailEquity:0, worstEquity:0 };
  const baseline = { after:state, score:10, features:{ homeEntryMoves:0, unsupportedHomeDebtAfter:1,
    resultSafetyAfter:0, missedKoksRescue:0 }, tactical };
  const attackState = structuredClone(state);
  attackState.points[12].count--; attackState.points[10].count++;
  const attack = { after:attackState, score:5, features:{ ...baseline.features,
    homeEntryMoves:1, unsupportedHomeDebtAfter:2 },
    tactical:{ ...tactical, adaptiveUtility:0.1, expectedEquity:0.1 } };
  const rank = () => prioritizeAdaptiveCounterplay(state, 'dark', [baseline, attack],
    [baseline, attack], { mode:'counterplay' });
  assert.equal(rank()[0], baseline);
  attack.features.unsupportedHomeDebtAfter = 1;
  assert.equal(rank()[0], attack, 'supported home progress remains admissible after reply comparison');
});

test('an isolated enemy point does not activate the developing-fence leaf penalty', async () => {
  const [M, , V] = await modules;
  const fixture = require('./fixtures/long-bot-board-learning-rooms.json');
  const state = fixture.positions.find(p => p.room === 'LEM5-RES8').state;
  assert.equal(M.opponentFenceRun(state, 'dark'), 1);
  assert.ok(M.prospectiveFenceExtensionRisk(state, 'dark') > 0);
  assert.equal(M.contactDefenseProfile(state, 'dark').unsupportedHomeDebt, 0);
  assert.equal(V.evaluateState(state, 'dark', V.mergeWeights(), true), V.evaluateState(state, 'dark', V.mergeWeights(), false));
});
