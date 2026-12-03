/* Shared, deterministic doubling rules. No dice generation or board policy. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NarduCube = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const MODE = 'doubling-cube-v1';
  const other = color => color === 'white' ? 'dark' : 'white';
  const colors = ['white', 'dark'];
  const uses = state => state?.cubeMode === MODE;
  const opponentTurn = (state, color) => state?.mode === 'remote' && (state.diceRollMode ?? 'auto') === 'auto'
    && colors.includes(state.turn) && state.turn !== color && ['roll', 'move'].includes(state.phase);
  const oneAway = score => score.target > 0 && colors.some(color => score[color] === score.target - 1);
  function initial(score, previous = null) {
    const reset = !score.white && !score.dark;
    const used = !reset && Boolean(previous?.cube?.crawfordUsed || previous?.cube?.crawford);
    const crawford = !used && oneAway(score);
    return { value: 1, owner: null, pending: null, crawford, crawfordUsed: used || crawford };
  }
  function initialize(state, previous = null) {
    state.cubeMode = MODE;
    state.cube = initial(state.matchScore, previous);
    return state;
  }
  function assert(state) {
    if (!uses(state)) {
      if (state.cubeMode !== undefined || state.cube !== undefined) throw new Error('Unknown doubling cube mode');
      return;
    }
    const c = state.cube;
    if (!c || ![1,2,4,8,16,32,64].includes(c.value) || !(c.owner === null || colors.includes(c.owner))
      || typeof c.crawford !== 'boolean' || typeof c.crawfordUsed !== 'boolean'
      || (c.value === 1 && c.owner !== null) || (c.value > 1 && c.owner === null)
      || (c.crawford && (!c.crawfordUsed || c.value !== 1))) throw new Error('Invalid doubling cube');
    if (c.pending !== null && (!c.pending || !colors.includes(c.pending.by)
      || c.pending.to !== other(c.pending.by) || c.pending.value !== c.value * 2
      || c.pending.value > 64 || c.crawford
      || (!(c.pending.by === state.turn && state.phase === 'roll') && !opponentTurn(state, c.pending.by))))
      throw new Error('Invalid doubling offer');
  }
  function canOffer(state, color) {
    const c = state?.cube;
    return uses(state) && colors.includes(color)
      && ((state.turn === color && state.phase === 'roll' && !state.dice.length) || opponentTurn(state, color))
      && !state.winner && c && !c.pending && !c.crawford && c.value < 64
      && (c.owner === null || c.owner === color)
      && (state.matchScore.target < 0 || state.matchScore[color] + c.value < state.matchScore.target);
  }
  function apply(state, action, color, at = new Date().toISOString()) {
    assert(state);
    if (!uses(state) || state.winner) throw new Error('Doubling cube unavailable');
    const c = state.cube;
    const event = { cubeAction: action, color, value: c.value, at };
    if (action === 'offer') {
      if (!canOffer(state, color)) throw new Error('Cannot offer the cube now');
      c.pending = { by: color, to: other(color), value: c.value * 2 };
      event.value = c.pending.value;
    } else {
      if (!c.pending || c.pending.to !== color) throw new Error('Only the recipient may answer the cube');
      if (action === 'take') { c.value = c.pending.value; c.owner = color; event.value = c.value; }
      else if (action === 'drop') {
        state.winner = c.pending.by;
        event.winnerColor = state.winner;
        state.phase = 'over'; state.resultType = null; state.dice = []; state.rolled = [];
      } else throw new Error('Unknown cube action');
      c.pending = null;
    }
    state.history.unshift(event);
    return event;
  }
  function points(state) {
    if (!state?.winner) return 0;
    if (!uses(state)) return 1;
    const terminal = state.history?.[0];
    const conceded = terminal && (terminal.cubeAction === 'drop' || terminal.resign || terminal.leave || terminal.timeout || terminal.networkLoss);
    const multiplier = conceded ? 1 : state.resultType === 'koks' ? 3 : state.resultType === 'mars' ? 2 : 1;
    return state.cube.value * multiplier;
  }
  // Deliberately separate from checker selection. Cube decisions do not change
  // the certified move engine or its learned board evaluations.
  function winEstimate(state, color, rules) {
    const opponent = other(color), mine = rules.pipsFor(state, color), theirs = rules.pipsFor(state, opponent);
    const spread = Math.max(12, Math.sqrt(mine + theirs) * 2.5);
    return 1 / (1 + Math.exp(-(theirs - mine) / spread));
  }
  function botAction(state, color, rules) {
    if (!uses(state) || state.winner) return null;
    const chance = winEstimate(state, color, rules);
    if (state.cube.pending?.to === color) {
      const takeWinsMatch = state.matchScore.target > 0 && state.matchScore[color] + state.cube.pending.value >= state.matchScore.target;
      return chance >= (takeWinsMatch ? .22 : .25) ? 'take' : 'drop';
    }
    // Only offer in a race; contact and blocking need a dedicated cube model.
    const race = rules.pathFor(color, state).every((point, index) => !state.points[point] || state.points[point].color !== color
      || rules.pathFor(color, state).slice(index + 1).every(p => state.points[p]?.color !== other(color)));
    return race && chance >= .74 && chance <= .92 && canOffer(state, color) ? 'offer' : null;
  }
  return { MODE, uses, initial, initialize, assert, canOffer, apply, points, winEstimate, botAction };
});
