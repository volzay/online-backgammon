/* Replay the archived moves in chronological order through the game's rules.
   Do not generate any rolls or copy the receipt ledger into board snapshots. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root, require('./opening-turn'), require('./doubling-cube'));
  } else root.NarduMatchReplay = factory(root, root.NarduOpeningTurn, root.NarduCube);
})(typeof window !== 'undefined' ? window : globalThis, function (root, opening, cube) {
  'use strict';
  const colors = ['white', 'dark'];
  const endings = ['resign', 'leave', 'networkLoss', 'timeout', 'adminClosed'];
  const isDie = die => Number.isInteger(die) && die >= 1 && die <= 6;
  const snapshot = state => JSON.parse(JSON.stringify({ ...state, history: [] }));
  const target = to => to === 'снято' || to === 'bearoff' ? 0 : to;
  const empty = (variant, issue) => ({ variant, turns: [], events: [], initial: null, final: null, complete: false, issue });

  function pair(value) {
    const dice = typeof value === 'string' && /^[1-6]:[1-6]$/.test(value) ? value.split(':').map(Number) : value;
    if (!Array.isArray(dice) || !isDie(dice[0]) || !isDie(dice[1])) return null;
    if (dice.length === 2 || dice.length === 4 && dice[0] === dice[1] && dice[1] === dice[2] && dice[2] === dice[3]) return dice.slice(0, 2);
    return null;
  }

  // Older archives stopped the winning total at the target. Restore the
  // overflow for display only when the room supplies the preceding score.
  function withFullScore(game, previous) {
    const { winner, matchScore: score } = game;
    const before = previous?.matchScore;
    const loser = winner === 'white' ? 'dark' : 'white';
    if (!before || !(score?.target > 0) || !colors.includes(winner)
      || score.recordedWinner !== winner || score[winner] !== score.target
      || !game.roomCode || previous.roomCode !== game.roomCode || previous.variant !== game.variant
      || !(Number(previous.finishedAt) < Number(game.startedAt))
      || (cube.uses(game) && !Number.isInteger(game.cube?.value))
      || before.target !== score.target || cube.matchFinished(previous)
      || before[loser] !== score[loser] || !Number.isInteger(before[winner])) return game;
    const completed = { ...game, matchScore: { ...before, recordedWinner: null } };
    cube.recordScore(completed);
    return completed.matchScore[winner] > score.target ? completed : game;
  }

  function startState(game, variant, rules) {
    const state = rules.initialState(variant);
    state.startedAt = game.startedAt || 1;
    state.mode = game.mode || 'remote';
    state.diceRollMode = game.diceRollMode || 'auto';
    const score = game.matchScore;
    state.matchScore = { white: score?.white || 0, dark: score?.dark || 0, target: score?.target || -1, recordedWinner: null };
    // A saved match score may already include points for this game.
    if (colors.includes(game.winner) && score?.recordedWinner === game.winner) {
      const earned = cube.uses(game) && !game.cube ? 1 : cube.points(game);
      state.matchScore[game.winner] = Math.max(0, state.matchScore[game.winner] - earned);
    }
    if (game.cube || game.cubeMode || game.history.some(item => item.cubeAction !== undefined)) {
      cube.initialize(state, game.cube?.crawfordUsed && !game.cube.crawford ? game : null);
    }
    return state;
  }

  function sameResult(game, state) {
    if (game.winner && game.winner !== state.winner) return false;
    for (const key of ['off', 'bar']) {
      if (game[key] && colors.some(c => (game[key][c] ?? 0) !== state[key][c])) return false;
    }
    if (game.points) {
      const points = Object.keys(game.points).filter(p => game.points[p]?.count !== 0);
      if (points.length !== Object.keys(state.points).length || points.some(p =>
        !state.points[p] || game.points[p]?.count !== state.points[p].count || game.points[p].color !== state.points[p].color)) return false;
    }
    return !game.cube || (game.cube.value === state.cube?.value && game.cube.owner === state.cube?.owner);
  }

  function* reconstruct(game, variant, rules) {
    const state = startState(game, variant, rules);
    const result = empty(variant, null);
    result.initial = snapshot(state);
    const { turns, events } = result;
    let active = null;
    let opened = false;

    function stop(issue) {
      result.issue = issue;
      result.final = issue ? turns.at(-1)?.after || result.initial : snapshot(state);
      result.complete = !issue;
      return result;
    }

    function start(dice, at) {
      const [a, b] = dice;
      rules.applyRoll(state, a === b ? [a, a, a, a] : dice);
      active = { number: turns.length + 1, color: state.turn, dice, moves: [], at,
        opening: !turns.length, before: snapshot(state) };
    }

    function canFinish() {
      return state.winner || !state.dice.length || !rules.hasAnyMoves(state);
    }

    function finish(interrupted = false) {
      if (!active) return true;
      const complete = Boolean(canFinish());
      if (!complete && !interrupted) return false;
      if (complete && !state.winner) rules.endTurn(state);
      turns.push({ ...active, complete, pass: complete && active.moves.length === 0, after: snapshot(state) });
      active = null;
      return true;
    }

    for (let i = game.history.length - 1; i >= 0; i--) {
      yield;
      const event = game.history[i];
      const { color } = event;
      const at = event.at ?? null;
      if (event.waiting === true && !opened) continue;
      const end = endings.find(name => event[name] === true);
      const kinds = [event.opening === true, event.roll !== undefined, event.from !== undefined,
        event.cubeAction !== undefined, event.pass === true, ...endings.map(name => event[name] === true)];
      if (state.winner || kinds.filter(Boolean).length !== 1) return stop('invalid-history');
      if (event.opening === true) {
        if (opened || !colors.includes(event.winnerColor)) return stop('invalid-history');
        opened = true;
        state.turn = event.winnerColor;
        state.phase = 'roll';
        const dice = pair([event.host, event.guest]);
        // Early archives recorded only the winner of the opening contest.
        if (event.host !== undefined || event.guest !== undefined || event.openingMove) {
          if (!dice || dice[0] === dice[1] || (dice[0] > dice[1] ? 'white' : 'dark') !== state.turn) {
            return stop('invalid-history');
          }
          state.openingRoll = { host: { color: 'white', die: dice[0] }, guest: { color: 'dark', die: dice[1] },
            winnerColor: state.turn, rerolls: event.rerolls || 0, at };
        }
        if (event.openingMove === true) {
          state.openingDiceMode = opening.MODE;
          start(dice, at);
        } else if (game.openingDiceMode) return stop('invalid-history');
        continue;
      }
      if (!opened && event.openingMove === true && event.roll !== undefined && colors.includes(color)) {
        opened = true;
        state.turn = color;
        state.phase = 'roll';
      }
      if (!opened && !end) return stop('missing-opening');
      if (end) {
        if (i !== 0 || (end !== 'adminClosed' && (!colors.includes(color)
          || event.winnerColor && event.winnerColor !== rules.opponentOf(color)))) return stop('invalid-history');
        finish(true);
        const turn = turns.length + 1;
        const before = snapshot(state);
        state.winner = end === 'adminClosed' ? null : rules.opponentOf(color);
        state.phase = 'over';
        state.dice = [];
        state.rolled = [];
        if (state.cube) state.cube.pending = null;
        events.push({ type: end, color, at, turn, before, after: snapshot(state) });
        continue;
      }
      if (event.cubeAction !== undefined) {
        // Automatic rolls allow an offer during the other side's turn.
        // Leave playable dice intact, but close an exhausted turn before
        // applying the next offer so its stake attaches to the right turn.
        if (event.cubeAction === 'offer' && !state.cube?.pending) finish();
        const before = snapshot(state);
        let change;
        try { change = cube.apply(state, event.cubeAction, color, at); }
        catch { return stop('invalid-history'); }
        if (change.value !== event.value || (event.winnerColor && event.winnerColor !== state.winner)) return stop('invalid-history');
        // The list inserts comments before the next recorded roll.
        events.push({ type: change.cubeAction, color, at, turn: turns.length + (active ? 2 : 1),
          value: change.value, before, after: snapshot(state) });
        if (state.winner && active) {
          // A mid-turn drop clears dice. It is not a forced pass.
          turns.push({ ...active, complete: false, pass: false, after: before });
          active = null;
        }
        continue;
      }
      if (state.cube?.pending) return stop('invalid-history');
      if (event.roll !== undefined) {
        if (!finish()) return stop('incomplete-turn');
        const dice = pair(event.roll);
        if (!dice || state.turn !== color || (turns.length && event.openingMove)) return stop('invalid-history');
        start(dice, at);
        continue;
      }
      if (!active || color !== active.color) return stop('invalid-history');
      if (event.pass) {
        if (active.moves.length || !finish()) return stop('invalid-history');
        continue;
      }
      const { from, die } = event;
      const to = target(event.to);
      if (!Number.isInteger(from) || !isDie(die) || !state.dice.includes(die)
        || rules.moveTo(color, from, die, state) !== to || !rules.applyMove(state, from, die, { autoEnd: false })) {
        return stop('invalid-history');
      }
      // applyMove also accepts a destination as input. Insist that it actually
      // spent the recorded die, even when two dice can bear off one checker.
      const move = state.history[0];
      if (move.die !== die || target(move.to) !== to
        || event.hit !== undefined && event.hit !== move.hit
        || event.hitColor !== undefined && event.hitColor !== move.hitColor) return stop('invalid-history');
      active.moves.push({ from, to, die, hit: move.hit, bearOff: to === 0 });
    }
    finish(true);
    if (turns.at(-1)?.complete === false && !state.winner) return stop('incomplete-turn');
    if (!state.winner || state.cube?.pending) return stop('unfinished');
    return stop(sameResult(game, state) ? null : 'final-mismatch');
  }

  function* read(row, rules) {
    const data = row?.final_state || row?.score?.finalState || {};
    const history = row?.history?.length ? row.history : data.history;
    const variant = row?.variant || data.variant || null;
    if (!Array.isArray(history) || !history.length) return empty(variant, 'no-history');
    if (history.length > 5000 || history.some(e => !e || typeof e !== 'object' || Array.isArray(e))) {
      return empty(variant, 'invalid-history');
    }
    const game = { ...row, ...data, history, off: data.off || row.off || row.score?.off };
    const types = new Set([row.variant, data.variant, ...history.map(e => e.fairDiceProof?.request?.variant)].filter(Boolean));
    if (types.size > 1 || game.openingDiceMode && game.openingDiceMode !== opening.MODE
      || game.cubeMode && game.cubeMode !== cube.MODE) return empty(variant, 'invalid-history');
    if (row.winner && data.winner && row.winner !== data.winner) return empty(variant, 'final-mismatch');
    if (types.size) {
      const [type] = types;
      return ['long', 'short'].includes(type) ? yield* reconstruct(game, type, rules) : empty(null, 'unknown-variant');
    }
    // Older rating entries have no variant or final board. Infer the game
    // only when the complete ledger has exactly one legal interpretation.
    const long = yield* reconstruct(game, 'long', rules);
    const short = yield* reconstruct(game, 'short', rules);
    if (long.complete !== short.complete) return long.complete ? long : short;
    return empty(null, 'unknown-variant');
  }

  function build(row, { rules = root.NarduGame } = {}) {
    const it = read(row, rules);
    let next;
    do { next = it.next(); } while (!next.done);
    return next.value;
  }

  async function buildAsync(row, { signal, rules = root.NarduGame } = {}) {
    const it = read(row, rules);
    let since = Date.now();
    while (true) {
      if (signal?.aborted) throw signal.reason || Object.assign(new Error('Cancelled'), { name: 'AbortError' });
      const step = it.next();
      if (step.done) return step.value;
      if (Date.now() - since >= 12) {
        await new Promise(resolve => setTimeout(resolve, 0));
        since = Date.now();
      }
    }
  }

  return Object.freeze({ build, buildAsync, withFullScore });
});
