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
  function clockOptions(variant, target) {
    if (variant !== 'long' && variant !== 'short') return [];
    if (target === 3) return [120, 180];
    if (target === 5) return variant === 'long' ? [300, 600] : [300];
    if (target === 7) return [840];
    if (target === 9 && variant === 'short') return [1080];
    return [];
  }

  // A delay clock, not a cumulative per-turn bonus. The stored balance is
  // measured at 'at'. Reading the clock never changes the signed position.
  const DELAY_MS = 8000;
  function clockView(state, nowMs) {
    const clock = state?.matchClock;
    if (!clock?.seconds) return null;
    const { white, dark, active, delayMs, at } = clock;
    const result = { white, dark, active, delayMs, expired: false };
    if (!active) return result;
    const elapsed = Math.max(0, nowMs - at);
    result.delayMs = Math.max(0, delayMs - elapsed);
    result[active] = Math.max(0, clock[active] - Math.max(0, elapsed - delayMs));
    result.expired = !result.delayMs && result[active] === 0;
    return result;
  }

  function clockPlayer(state) {
    if (!state || state.winner || !['roll', 'move'].includes(state.phase)) return null;
    return state.cube?.pending?.to || (colors.includes(state.turn) ? state.turn : null);
  }

  function matchFinished(state) {
    const score = state?.matchScore;
    return score?.target > 0 && Math.max(score.white, score.dark) >= score.target;
  }

  function syncMatchClock(previous, next, nowMs, seconds) {
    if (!seconds) { delete next.matchClock; return false; }
    if (!Number.isSafeInteger(nowMs) || !clockOptions(next.variant, next.matchScore.target).includes(seconds))
      throw new Error('Invalid match clock');
    const fresh = !previous?.matchClock || (previous.phase === 'over'
      && next.phase === 'opening' && matchFinished(previous));
    const view = fresh ? { white: seconds * 1000, dark: seconds * 1000, active: null }
      : clockView(previous, nowMs);
    if (view.expired) {
      // Discard any move that arrived at or after the deadline.
      const color = view.active, winner = other(color);
      const finishedAt = previous.matchClock.at + previous.matchClock.delayMs + previous.matchClock[color];
      const event = { timeout: true, matchTimeout: true, color, winnerColor: winner, at: new Date(finishedAt).toISOString() };
      if (next !== previous) {
        for (const key of Object.keys(next)) delete next[key];
        Object.assign(next, JSON.parse(JSON.stringify(previous)));
      }
      Object.assign(next, { phase: 'over', winner, resultType: null, finishedAt, dice: [], rolled: [] });
      if (next.cube) next.cube.pending = null;
      next.history.unshift(event);
      recordScore(next);
    }
    const active = clockPlayer(next);
    next.matchClock = {
      seconds, white: view.white, dark: view.dark, active,
      delayMs: !active ? 0 : active === view.active ? view.delayMs : DELAY_MS,
      at: fresh ? nowMs : Math.max(previous.matchClock.at, nowMs),
    };
    return Boolean(view.expired);
  }

  // Online matches follow 3.3.3: score the position at resignation,
  // without projecting any rolls or unplayed moves (exception to 50.7).
  function resignationType(state, loser, rules) {
    if (state.off[loser] > 0) return null;
    return state.variant === 'short' ? rules.resultTypeFor(state, other(loser)) : 'mars';
  }

  function betweenGames(state) {
    if (!state?.winner || !(state.matchScore?.target > 0)) return false;
    const final = { ...state, matchScore: { ...state.matchScore } };
    recordScore(final);
    return !matchFinished(final);
  }

  function points(state) {
    if (!state?.winner) return 0;
    const terminal = state.history?.[0];
    const score = state.matchScore;
    const limited = score?.target > 0;
    if (limited && (terminal?.matchResign || terminal?.matchTimeout || terminal?.matchForfeit)) {
      return score.recordedWinner === state.winner ? score.target : Math.max(0, score.target - score[state.winner]);
    }
    if (!uses(state) && !limited) return 1;
    const conceded = terminal && (terminal.cubeAction === 'drop' || (terminal.resign && !terminal.gameResign)
      || terminal.leave || terminal.timeout || terminal.networkLoss);
    const type = limited && state.variant === 'long' && state.resultType === 'koks' ? 'mars' : state.resultType;
    const multiplier = conceded ? 1 : type === 'koks' ? 3 : type === 'mars' ? 2 : 1;
    return (uses(state) ? state.cube.value : 1) * multiplier;
  }

  function recordScore(state) {
    const { winner, matchScore: score } = state;
    if (!winner || score.recordedWinner === winner) return;
    score[winner] += points(state);
    if (score.target > 0) score[winner] = Math.min(score[winner], score.target);
    score.recordedWinner = winner;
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
  return { MODE, uses, initial, initialize, assert, canOffer, apply, points, winEstimate, botAction,
    clockOptions, clockView, clockPlayer, syncMatchClock, recordScore, matchFinished, betweenGames, resignationType };
});
