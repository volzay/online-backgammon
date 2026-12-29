const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const script = source('match-review-analysis.js');
const game = vm.runInNewContext(source('game.js'), { window: {} });
const url = 'https://example.test/online-backgammon/match-review-analysis.js?v=test';

// Use the unmodified browser bundles in separate page/worker contexts. This
// also catches accidental page globals or an unversioned worker dependency.
function analyzer() {
  const imports = [];
  class Worker {
    constructor(src) {
      assert.equal(src, url);
      const worker = vm.createContext({ URL, structuredClone, location: new URL(src) });
      worker.self = worker;
      worker.importScripts = asset => {
        const name = new URL(asset).pathname.split('/').pop();
        assert.equal(asset, new URL(name + '?v=test', src).href);
        imports.push(name);
        vm.runInContext(source(name), worker);
      };
      worker.postMessage = data => this.onmessage({ data: structuredClone(data) });
      vm.runInContext(script, worker);
      this.thread = worker;
    }
    postMessage(data) {
      const copy = structuredClone(data);
      queueMicrotask(() => this.thread?.onmessage({ data: copy }));
    }
    terminate() {
      this.thread = null;
    }
  }
  const page = { document: { currentScript: { src: url } }, window: {}, Worker, setTimeout, clearTimeout, DOMException };
  vm.runInNewContext(script, page);
  return { client: page.window.NarduMatchReviewAnalysis.create(), imports };
}

function roll(variant, dice, turn = 'white') {
  const state = game.initialState(variant);
  state.turn = turn;
  game.applyRoll(state, dice);
  return state;
}

function frame(before, moves = game.bestMoveSequences(before)[0]) {
  const after = structuredClone(before);
  for (const move of moves) assert.equal(game.applyMove(after, move.from, move.die, { autoEnd: false }), true);
  return { before, moves, after };
}

function board(state) {
  return JSON.stringify([state.points, state.off, state.bar]);
}

test('match review scores distinct legal boards only and restores the actual move order', async () => {
  const { client, imports } = analyzer();
  const state = roll('short', [6, 1]);
  state.cube = { value: 2, owner: 'dark' };
  const sequences = game.bestMoveSequences(state);
  const boards = sequences.map(moves => board(frame(state, moves).after));
  const otherOrder = boards.findIndex((key, index) => boards.indexOf(key) < index);
  assert.ok(otherOrder > 0);
  const actual = frame(state, sequences[otherOrder]);
  const copy = JSON.stringify(actual);
  const result = await client.analyze(actual);
  assert.equal(JSON.stringify(actual), copy);
  assert.equal(result.status, 'ok');
  assert.equal(result.total, new Set(boards).size);
  assert.equal(result.evaluated, result.total);
  assert.equal(result.complete, true);
  assert.equal(result.best.rank, 1);
  assert.equal(result.best.loss, 0);
  assert.equal(result.alternatives.length, 3);
  assert.deepEqual(result.played.moves, structuredClone(actual.moves));
  const seen = new Set();
  for (const row of [result.played, ...result.alternatives]) {
    const key = board(row.after);
    assert.ok(!seen.has(key) && boards.includes(key));
    seen.add(key);
    assert.equal(key, board(frame(state, row.moves).after));
    assert.equal(row.loss, result.best.score - row.score);
    assert.deepEqual(row.after.cube, state.cube);
    assert.equal(row.pips, game.pipsFor(row.after, state.turn));
    assert.ok(row.rank >= 1 && row.rank <= result.total);
  }
  const first = await client.analyze(frame(state, sequences[boards.indexOf(boards[otherOrder])]));
  assert.equal(first.played.score, result.played.score);
  assert.deepEqual(imports, ['game.js', 'short-bot-engine.js']);
  client.destroy();
});

test('match review handles long forced moves, blocked short turns, hits, the bar and game end', async () => {
  const { client, imports } = analyzer();
  const forced = await client.analyze(frame(roll('long', [6, 1])));
  assert.equal(forced.status, 'forced');
  assert.equal(forced.played.rank, 1);
  assert.equal(forced.alternatives.length, 0);
  assert.deepEqual(imports, ['game.js', 'long-bot-engine.js']);

  const blocked = roll('short', [1, 2], 'dark');
  blocked.bar.dark = 1;
  blocked.points = { 1: { color: 'white', count: 2 }, 2: { color: 'white', count: 13 }, 7: { color: 'dark', count: 14 } };
  const pass = await client.analyze(frame(blocked));
  assert.equal(pass.status, 'pass');
  assert.equal(pass.total, 0);
  assert.equal(pass.best, null);
  blocked.points[1].count = 1;
  blocked.points[2].count++;
  const hit = await client.analyze(frame(blocked));
  assert.equal(hit.played.moves[0].from, -1);
  assert.equal(hit.played.hits, 1);
  assert.equal(hit.played.after.bar.dark, 0);
  assert.equal(hit.played.after.bar.white, 1);
  assert.equal(hit.played.blots, 1);
  assert.equal(hit.played.prime, 1);

  const last = roll('long', [1, 1, 1, 1]);
  last.off.white = 14;
  last.points = { 1: { color: 'white', count: 1 }, 12: { color: 'dark', count: 15 } };
  const won = await client.analyze(frame(last));
  assert.equal(won.played.borneOff, 1);
  assert.equal(won.played.pips, 0);
  assert.equal(won.played.after.winner, 'white');
  assert.deepEqual(imports, ['game.js', 'long-bot-engine.js', 'short-bot-engine.js']);
  client.destroy();
});

test('match review cancels stale work and rejects incomplete or inconsistent turns', async () => {
  const { client } = analyzer();
  const turn = frame(roll('short', [2, 2, 2, 2]));
  const stale = client.analyze(turn);
  const current = client.analyze(turn);
  await assert.rejects(stale, { name: 'AbortError' });
  assert.equal((await current).total, 75);
  await assert.rejects(client.analyze({ ...turn, complete: false }), /Incomplete turn/);
  await assert.rejects(client.analyze({ ...turn, moves: [] }), /Unrecognized turn/);
  await assert.rejects(client.analyze({ ...turn, after: turn.before }), /Position mismatch/);
  const pending = client.analyze(turn);
  client.destroy();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(client.analyze(turn), /closed/);
});

function position(variant, turn, dice, mine, theirs, onBar = 0) {
  const state = roll(variant, dice, turn);
  state.points = {};
  state.bar[turn] = onBar;
  for (const [color, points] of [[turn, mine], [game.opponentOf(turn), theirs]]) {
    state.off[color] = 15 - points.length - state.bar[color];
    state.firstMoveDone[color] = true;
    for (const point of points) {
      state.points[point] ||= { color, count: 0 };
      state.points[point].count++;
    }
  }
  return state;
}

// Slow independent oracle: play out every legal sequence with the canonical
// rules, and read the actual pip differences from the resulting boards.
function referenceLuck(before, opening = false) {
  const side = before.turn, other = game.opponentOf(side);
  const spread = board => game.pipsFor(board, other) - game.pipsFor(board, side);
  let gain, total = 0, count = 0;
  for (let a = 1; a <= 6; a++) {
    for (let b = 1; b <= 6; b++) {
      if (opening && a === b) continue;
      const state = structuredClone(before);
      game.applyRoll(state, a === b ? [a, a, a, a] : [a, b]);
      const best = Math.max(...game.bestMoveSequences(state).map(sequence =>
        spread(frame(state, sequence).after) - spread(state)));
      if (a === before.dice[0] && b === before.dice[1]) gain = best;
      total += best;
      count++;
    }
  }
  const expected = total / count;
  return { gain, expected, delta: gain - expected };
}

test('pip luck uses 30 opening outcomes and skips unconfirmed opening modes', async () => {
  const { client } = analyzer();
  const turn = { ...frame(roll('long', [6, 1])), opening: true };
  assert.equal((await client.analyze(turn)).luck, null);
  turn.before.openingDiceMode = 'opening-dice-v1';
  const { luck } = await client.analyze(turn);
  assert.deepEqual(luck, referenceLuck(turn.before, true));
  assert.deepEqual(luck, { gain: 7, expected: 7, delta: 0 });
  const reply = roll('long', [3, 3, 3, 3], 'dark');
  reply.openingDiceMode = 'opening-dice-v1';
  const result = await client.analyze({ ...frame(reply), opening: false });
  assert.deepEqual(result.luck, referenceLuck(reply));
  client.destroy();
});

test('pip luck agrees with the full rules on hits, forced higher dice, passes, fences and bearing off', async () => {
  const { client } = analyzer();
  const hit = position('short', 'white', [1, 2], [6, 7], [5, 22]);
  const avoid = game.bestMoveSequences(hit).find(seq => seq.every(move => !move.hit));
  assert.ok(avoid);
  const actual = await client.analyze(frame(hit, avoid));
  assert.equal(actual.played.hits, 0);
  assert.equal(actual.luck.gain, 8);
  assert.deepEqual(actual.luck, referenceLuck(hit));

  const higher = position('short', 'dark', [1, 2], [], [1, 3, 3], 1);
  const forced = await client.analyze(frame(higher));
  assert.equal(forced.luck.gain, 2); // Lower die would hit, but only the higher die is legal.
  assert.deepEqual(forced.luck, referenceLuck(higher));
  const blocked = position('short', 'white', [2, 1], [], [23, 23, 24, 24], 1);
  const pass = await client.analyze(frame(blocked));
  assert.equal(pass.status, 'pass');
  assert.equal(pass.luck.gain, 0);
  assert.ok(pass.luck.delta < 0);
  assert.deepEqual(pass.luck, referenceLuck(blocked));

  const fence = position('long', 'white', [1, 5], [10, 9, 8, 7, 6, 6], Array(15).fill(12));
  // A sixth consecutive point ahead of all 15 opposing checkers is illegal.
  assert.ok(!game.legalNextMoves(fence).some(move => move.from === 6 && move.to === 5));
  // Other legal lines can still use every die at face value, including doubles.
  const active = (await client.analyze(frame(fence))).luck;
  assert.equal(active.gain, 6);
  assert.equal(active.expected, 49 / 6);
  const last = position('long', 'dark', [6, 6, 6, 6], [14], [6]);
  const win = await client.analyze(frame(last));
  assert.equal(win.luck.gain, 2);
  assert.deepEqual(win.luck, referenceLuck(last));
  client.destroy();
});
