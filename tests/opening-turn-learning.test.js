'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Opening = require('../opening-turn');
const T = require('../scripts/long-bot-board-model-worker');
const L = require('../scripts/long-bot-training-library');
const H = require('../scripts/generate-long-bot-shadow-replay');
const clone = value => JSON.parse(JSON.stringify(value));

function completeGame(reuse) {
  const runtime = H.loadRuntime(), game = runtime.game, state = game.initialState('long');
  if (reuse) Opening.initialize(state);
  game.decideOpeningRoll(state, { color:'white', die:6 }, { color:'dark', die:1 });
  if (reuse) state.history[0].openingMove = true;
  Opening.start(state, game);
  let turns = 0;
  const pairs = [[6,5], [3,4], [1,2], [2,5], [6,1]];
  while (!state.winner && turns < 300) {
    if (state.phase === 'roll') {
      const pair = pairs[turns % pairs.length];
      game.applyRoll(state, pair);
      state.history.unshift({ color:state.turn, roll:pair.join(':') });
    }
    const moves = game.bestMoveSequences(state, state.turn)[0] || [];
    for (const move of moves) assert(game.applyMove(state, move.from, move.die, { autoEnd:false }));
    turns++;
    if (!state.winner) game.endTurn(state);
  }
  assert(state.winner, 'synthetic game must reach a terminal result');
  return { state, turns, runtime };
}

for (const reuse of [true, false]) {
  test(`${reuse ? 'opening-pair' : 'legacy'} complete archive replays into every training turn without rewriting its history`, () => {
    const { state, turns, runtime } = completeGame(reuse), before = clone(state);
    const botColor = state.winner === 'white' ? 'dark' : 'white';
    const all = T.replayFinishedHistory(state, botColor, runtime, { allowWins:true, includeOpponent:true });
    assert.equal(all.length, turns);
    if (reuse) {
      assert.deepEqual(all[0].state.dice, [6, 1]);
      assert.equal(all[0].state.turn, 'white');
      const view = Opening.forTurnAnalysis(state);
      assert.equal(view.history.length, state.history.length + 1);
      const i = view.history.findIndex(event => event.opening);
      assert.equal(view.history[i-1].roll, '6:1');
      assert.equal(view.history[i-1].fairDiceProof, undefined, 'analysis must not fabricate a signed roll');
    }
    const classified = L.classify({ difficulty:'hard', bot_color:botColor, winner:state.winner, final_state:state, decisions:[] });
    assert.equal(classified.classificationStatus, 'ready');
    assert.equal(classified.classification.historyVerified, true);
    assert.equal(classified.turns.length, turns);
    assert.deepEqual(clone(state), before);
  });
}
