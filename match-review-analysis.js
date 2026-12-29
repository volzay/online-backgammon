// The same versioned asset installs a lightweight client on the review page
// and runs the rules + static evaluator in a dedicated classic worker.
(function () {
  'use strict';

  if (typeof document !== 'undefined') {
    const script = document.currentScript.src;
    window.NarduMatchReviewAnalysis = { create };
    return;

    function create() {
      let worker, pending, closed = false;

      function stop(error) {
        worker?.terminate();
        worker = null;
        if (pending) {
          clearTimeout(pending.timer);
          pending.reject(error);
          pending = null;
        }
      }

      function cancel() {
        if (pending) stop(new DOMException('Analysis cancelled', 'AbortError'));
      }

      function start() {
        const thread = new Worker(script);
        thread.onmessage = ({ data }) => {
          if (worker !== thread || !pending) return;
          clearTimeout(pending.timer);
          if (data.result) pending.resolve(data.result);
          else pending.reject(new Error(data.error));
          pending = null;
        };
        thread.onmessageerror = thread.onerror = () => {
          if (worker === thread) stop(new Error('Analysis unavailable'));
        };
        return thread;
      }

      return {
        async analyze(frame) {
          if (closed) throw new Error('Review closed');
          cancel();
          if (!frame?.before || !frame.after || frame.complete === false) throw new Error('Incomplete turn');
          worker ||= start();
          return new Promise((resolve, reject) => {
            pending = { resolve, reject, timer: setTimeout(() => stop(new Error('Analysis timeout')), 20000) };
            try {
              // No player profiles, archived future rolls or experience are needed.
              const { variant, points, bar, off, dice, turn, phase, firstMoveDone } = frame.before;
              const { cube } = frame.after;
              worker.postMessage({
                opening: frame.opening,
                before: { variant, points, bar, off, dice, turn, phase, firstMoveDone,
                  openingDiceMode: frame.before.openingDiceMode },
                moves: frame.moves,
                after: {
                  points: frame.after.points, bar: frame.after.bar, off: frame.after.off,
                  cube: cube && { value: cube.value, owner: cube.owner },
                },
              });
            } catch (error) {
              stop(error);
            }
          });
        },
        cancel,
        destroy() {
          closed = true;
          cancel();
          stop();
        },
      };
    }
  }

  self.window = self;
  self.onmessage = ({ data }) => {
    try {
      const variant = data.before.variant;
      if (!['long', 'short'].includes(variant)) throw new Error('Invalid variant');
      if (!self.NarduGame) load('game.js');
      if (variant === 'long' && !self.NarduLongBotEngine) load('long-bot-engine.js');
      if (variant === 'short' && !self.NarduShortBotEngine) load('short-bot-engine.js');
      self.postMessage({ result: analyze(data) });
    } catch (error) {
      self.postMessage({ error: error.message || 'Analysis unavailable' });
    }
  };

  function load(file) {
    const asset = new URL(file, self.location.href);
    asset.search = self.location.search;
    importScripts(asset.href);
  }

  // Distinct move orders can end on one board. The net checker changes and
  // the set of hit points identify that board relative to this fixed start.
  function positionKey(sequence) {
    const delta = new Int8Array(27); // -1 and 25 are the two bar points, 0 is off.
    let hits = 0;
    for (const move of sequence) {
      delta[move.from + 1]--;
      delta[move.to + 1]++;
      if (move.hit) hits |= 1 << move.to;
    }
    return delta.join(',') + ':' + hits;
  }

  function matches(sequence, moves) {
    return sequence.length === moves.length && sequence.every(({ from, to, die }, i) =>
      from === moves[i].from && to === moves[i].to && die === moves[i].die);
  }

  function sameBoard(a, b) {
    for (const side of ['white', 'dark']) {
      if (a.bar[side] !== b.bar[side] || a.off[side] !== b.off[side]) return false;
    }
    for (let point = 1; point <= 24; point++) {
      if (a.points[point]?.color !== b.points[point]?.color
        || a.points[point]?.count !== b.points[point]?.count) return false;
    }
    return true;
  }

  // Next-roll tempo only. Maximize the improvement in pip difference among
  // legal plays, independently of the played line or either bot's evaluation.
  function pipLuck(state, opening) {
    if (opening && (state.openingDiceMode !== 'opening-dice-v1' || state.dice[0] === state.dice[1])) return null;
    const game = self.NarduGame;
    const { turn, variant } = state;
    const other = game.opponentOf(turn);
    const path = game.pathFor(turn, state);
    const board = {
      ...state, points: { ...state.points }, bar: { ...state.bar }, off: { ...state.off }, turnMoves: [],
    };
    const { points, bar, off } = board;
    const memo = new Map();
    const pass = { used: 0, gain: 0 };
    // A hit sends the opposing checker to the 25-pip bar. Its additional
    // distance is one plus the point index along the opponent's route.
    const hitGain = Array(25).fill(0);
    if (variant === 'short') {
      game.pathFor(other, state).forEach((p, index) => {
        if (points[p]?.color === other && points[p].count === 1) hitGain[p] = index + 1;
      });
    }
    const allHits = hitGain.reduce((sum, pips) => sum + pips, 0);

    function search(dice, left, availableHits) {
      // Only doubles can transpose after two or three moves. Head usage
      // follows from the count remaining on the head, which cannot refill.
      let key;
      if (board.rolled.length === 4 && left <= 2) {
        key = left + ':' + bar[turn] + ':' + path.map(p => {
          const stack = points[p];
          return !stack ? 0 : stack.color === turn ? stack.count : -stack.count;
        }).join(',');
        if (memo.has(key)) return memo.get(key);
      }
      // Equivalent dice produce identical single steps. Keep the full
      // original roll in board.rolled for the special long opening doubles.
      board.dice = dice;
      const limit = (dice.length === 2 ? dice[0] + dice[1] : dice[0] * left) + availableHits;
      let best = pass;
      for (const move of game.legalNextMoves(board)) {
        const { from, to, die } = move;
        const source = points[from], target = points[to];
        const hit = target?.color === other ? hitGain[to] : 0;
        const distance = move.bearOff ? 24 - game.pathPos(turn, from, board) : die;
        let next = pass;
        if (left > 1) {
          // Save and restore only the two touched stacks. legalNextMoves
          // enforces bar entry, bearing off, head limits and forbidden primes.
          if (!source) bar[turn]--;
          else if (source.count === 1) delete points[from];
          else points[from] = { color: turn, count: source.count - 1 };
          if (move.bearOff) off[turn]++;
          else points[to] = { color: turn, count: target?.color === turn ? target.count + 1 : 1 };
          if (hit) bar[other]++;
          board.turnMoves.push(move);
          next = search(dice.length === 2 ? [dice[1 - move.dieIndex]] : dice, left - 1, availableHits - hit);
          board.turnMoves.pop();
          if (hit) bar[other]--;
          if (move.bearOff) off[turn]--;
          else if (target) points[to] = target;
          else delete points[to];
          if (source) points[from] = source;
          else bar[turn]++;
        }

        // Match bestMoveSequences: maximum number of playable dice first,
        // then the higher die when only one can be played, then our metric.
        const used = next.used + 1, gain = distance + hit + next.gain;
        if (used > best.used || (used === best.used &&
          (used === 1 && die !== best.die ? die > best.die : gain > best.gain))) {
          best = { used, die, gain };
          if (used === left && gain === limit) break;
        }
      }
      if (key) memo.set(key, best);
      return best;
    }

    let total = 0, gain = 0;
    for (let a = 1; a <= 6; a++) {
      for (let b = 1; b <= a; b++) {
        const double = a === b;
        if (double && opening) continue;
        memo.clear();
        board.rolled = double ? [a, a, a, a] : [a, b];
        const result = search(double ? [a] : board.rolled, board.rolled.length, allHits);
        total += result.gain * (double ? 1 : 2);
        if (a === Math.max(...state.dice) && b === Math.min(...state.dice)) gain = result.gain;
      }
    }
    const expected = total / (opening ? 30 : 36);
    return { gain, expected, delta: gain - expected };
  }

  function analyze({ before, moves, after, opening }) {
    const game = self.NarduGame;
    const { turn, variant, dice } = before;
    if (!['white', 'dark'].includes(turn) || before.phase !== 'move'
      || !Array.isArray(dice) || ![2, 4].includes(dice.length)
      || dice.some(die => !Number.isInteger(die) || die < 1 || die > 6)
      || (dice.length === 4 ? dice.some(die => die !== dice[0]) : dice[0] === dice[1])) {
      throw new Error('Invalid roll');
    }

    const state = { ...game.initialState(variant), ...before, rolled: dice.slice() };
    const unique = new Map();
    let played;
    for (const sequence of game.bestMoveSequences(state, turn)) {
      const key = positionKey(sequence);
      if (!unique.has(key)) unique.set(key, { moves: sequence });
      if (matches(sequence, moves)) played = unique.get(key);
    }
    if (!played) throw new Error('Unrecognized turn');
    if (!moves.length) {
      if (!sameBoard(state, after)) throw new Error('Pass changed the board');
      return { status: 'pass', luck: pipLuck(state, opening), total: 0, evaluated: 0, complete: true, played: null, best: null, alternatives: [] };
    }

    // All candidates receive the same depth of analysis. Never compare a
    // searched score to a static one or infer a win probability from a score.
    const short = variant === 'short';
    const rows = [...unique.values()];
    for (const row of rows) {
      const evaluation = short
        ? self.NarduShortBotEngine.describeSequence(state, row.moves)
        : self.NarduLongBotEngine.reviewSequenceStatic(state, row.moves);
      if (!Number.isFinite(evaluation?.score)) throw new Error('Missing evaluation');
      row.score = evaluation.score;
    }
    rows.sort((a, b) => b.score - a.score);
    let rank = 1;
    rows.forEach((row, i) => {
      if (i && row.score !== rows[i - 1].score) rank = i + 1;
      row.rank = rank;
      row.loss = rows[0].score - row.score;
    });

    const opponent = game.opponentOf(turn);
    function preview(row) {
      const sequence = row === played ? moves : row.moves;
      const board = structuredClone(state);
      for (const move of sequence) {
        if (!game.applyMove(board, move.from, move.die, { autoEnd: false })) throw new Error('Invalid preview');
      }
      let blots = 0, prime = 0, run = 0;
      for (const point of game.pathFor(opponent, board)) {
        const stack = board.points[point];
        const count = stack?.color === turn ? stack.count : 0;
        if (short && count === 1) blots++;
        run = count >= (short ? 2 : 1) ? run + 1 : 0;
        prime = Math.max(run, prime);
      }
      return {
        ...row, moves: sequence, after: { ...board, cube: after.cube },
        hits: board.bar[opponent] - state.bar[opponent],
        borneOff: board.off[turn] - state.off[turn],
        pips: game.pipsFor(board, turn), blots, prime,
      };
    }

    const actual = preview(played);
    if (!sameBoard(actual.after, after)) throw new Error('Position mismatch');
    const alternatives = rows.filter(row => row !== played).slice(0, 3).map(preview);
    return {
      status: rows.length === 1 ? 'forced' : 'ok',
      luck: pipLuck(state, opening),
      total: rows.length, evaluated: rows.length, complete: true, played: actual,
      best: actual.rank === 1 ? actual : alternatives[0], alternatives,
    };
  }
})();
