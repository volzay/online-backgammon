// Versioned opening-to-first-turn flow. Checker rules and archived games keep
// their existing primitive transitions; new rounds reuse the issued opening pair.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NarduOpeningTurn = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const MODE = 'opening-dice-v1';

  function usesOpeningDice(state) {
    return state?.openingDiceMode === MODE;
  }

  function initialize(state) {
    if (!state || !['opening', 'waiting'].includes(state.phase) || state.history?.length || state.openingRoll) {
      throw new Error('Opening mode requires a fresh round.');
    }
    state.openingDiceMode = MODE;
    return state;
  }

  function openingDice(state) {
    const opening = state?.openingRoll;
    const pair = [opening?.host?.die, opening?.guest?.die];
    if (!pair.every(n => Number.isInteger(n) && n >= 1 && n <= 6)
      || pair[0] === pair[1]
      || opening.host.color === opening.guest.color
      || !['white', 'dark'].includes(opening.host.color)
      || !['white', 'dark'].includes(opening.guest.color)
      || opening.winnerColor !== (pair[0] > pair[1] ? opening.host.color : opening.guest.color)) {
      throw new Error('Invalid opening dice.');
    }
    return pair;
  }

  function start(state, game) {
    if (!state || state.phase !== 'opening-result' || state.winner) return false;
    if (state.openingDiceMode !== undefined && !usesOpeningDice(state)) throw new Error('Unknown opening dice mode.');
    const pair = usesOpeningDice(state) ? openingDice(state) : null;
    if (!game.startOpeningTurn(state)) return false;
    if (pair) game.applyRoll(state, pair);
    return true;
  }

  function isOpeningTurn(state) {
    if (!usesOpeningDice(state) || state.phase !== 'move'
      || state.turn !== state.openingRoll?.winnerColor || state.firstMoveDone?.[state.turn] !== false
      || state.history?.some(event => typeof event.roll === 'string')) return false;
    try {
      const pair = openingDice(state);
      return Array.isArray(state.rolled) && state.rolled.length === 2
        && state.rolled.every((die, index) => die === pair[index]);
    } catch { return false; }
  }

  // Legacy analysis readers expect a turn-start roll record. Supply a private
  // dice-only view; never attach a synthetic proof or persist this view as the
  // actual game history. The original opening receipt stays unchanged.
  function forTurnAnalysis(state) {
    if (state.openingDiceMode !== undefined && !usesOpeningDice(state)) throw new Error('Unknown opening dice mode.');
    if (!usesOpeningDice(state) || !state.history?.some(event => event.opening)) return state;
    const pair = openingDice(state);
    let count = 0;
    const history = state.history.flatMap(event => {
      if (!event.opening) return [event];
      if (++count !== 1 || event.openingMove !== true || event.host !== pair[0]
        || event.guest !== pair[1] || event.winnerColor !== state.openingRoll.winnerColor) {
        throw new Error('Invalid opening history.');
      }
      return [{ color:event.winnerColor, roll:pair.join(':') }, event];
    });
    return { ...state, history };
  }

  return Object.freeze({ MODE, initialize, usesOpeningDice, openingDice, start, isOpeningTurn, forTurnAnalysis });
}));
