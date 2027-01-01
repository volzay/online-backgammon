const test = require('node:test');
const assert = require('node:assert/strict');
const { rules } = require('../lib/fair-dice-rules');
const { lemFinal } = require('./fixtures/long-bot-board-learning-rooms.json');
const replay = require('../match-review-replay');
const openingTurn = require('../opening-turn');
const cube = require('../doubling-cube');

const build = game => replay.build(game, { rules });
const game = (variant, ...history) => ({ variant, history: history.reverse() });
const opening = { opening: true, openingMove: true, host: 5, guest: 1, winnerColor: 'white' };
const legacy = { opening: true, winnerColor: 'white' };
const roll = (color, roll) => ({ color, roll });
const move = (color, from, to, die, extra) => ({ color, from, to, die, ...extra });
const resign = { resign: true, color: 'dark', winnerColor: 'white' };

function short() {
  return game('short', opening,
    move('white', 24, 23, 1), move('white', 13, 8, 5),
    roll('dark', '6:2'), move('dark', 17, 23, 6, { hit: true, hitColor: 'white' }), move('dark', 1, 3, 2),
    roll('white', '2:3'), move('white', 25, 23, 2, { hit: true, hitColor: 'dark' }), move('white', 23, 20, 3),
    roll('dark', '6:6'),
    roll('white', '1:1'), move('white', 8, 7, 1), move('white', 7, 6, 1), move('white', 6, 5, 1), move('white', 5, 4, 1),
    resign);
}

test('replays a complete archived long game through the final bear-off without altering the ledger', () => {
  const saved = structuredClone(lemFinal);
  const review = build(lemFinal);
  assert.deepEqual(lemFinal, saved);
  assert.equal(review.issue, null);
  assert.equal(review.complete, true);
  assert.equal(review.turns.length, 85);
  assert.deepEqual(review.initial.points, structuredClone(rules.initialState('long').points));
  assert.deepEqual(review.final.off, lemFinal.off);
  assert.deepEqual(review.final.points, lemFinal.points);
  assert.equal(review.final.winner, lemFinal.winner);
  const last = review.turns.at(-1);
  assert.equal(last.moves.at(-1).to, 0);
  assert.equal(last.moves.at(-1).bearOff, true);
  assert.equal(last.after.phase, 'over');
  for (const [i, turn] of review.turns.entries()) {
    assert.equal(turn.number, i + 1);
    assert.equal(turn.color, turn.before.turn);
    assert.equal(turn.before.phase, 'move');
    assert.equal(turn.complete, true);
    assert.deepEqual(turn.before.history, []);
    assert.deepEqual(turn.after.points, review.turns[i + 1]?.before.points || review.final.points);
  }
});

test('long opening double allows two checkers off the head, keeps the full roll, and ends the blocked turn', () => {
  const row = game('long', legacy, roll('white', '6:6'), move('white', 24, 18, 6), move('white', 24, 18, 6), resign);
  const { turns, issue } = build(row);
  assert.equal(issue, null);
  assert.deepEqual(turns[0].before.dice, [6, 6, 6, 6]);
  assert.equal(turns[0].after.points[24].count, 13);
  assert.equal(turns[0].after.points[18].count, 2);
  assert.equal(turns[0].complete, true);
  assert.equal(turns[0].pass, false);
  assert.equal(turns[0].after.firstMoveDone.white, true);
});

test('reuses the opening roll once, handles both hits, return from the bar, forced pass and doubles', () => {
  const row = { ...short(), openingDiceMode: openingTurn.MODE };
  const { turns, events, final, issue } = build(row);
  assert.equal(issue, null);
  assert.equal(turns.length, 5);
  assert.equal(turns[0].opening, true);
  assert.deepEqual(turns[0].dice, [5, 1]);
  assert.equal(turns[1].moves[0].hit, true);
  assert.deepEqual(turns[1].after.bar, { white: 1, dark: 0 });
  assert.equal(turns[2].moves[0].from, 25);
  assert.equal(turns[2].moves[0].hit, true);
  assert.deepEqual(turns[2].after.bar, { white: 0, dark: 1 });
  assert.equal(turns[3].pass, true);
  assert.deepEqual(turns[3].before.points, turns[3].after.points);
  assert.equal(turns[4].moves.length, 4);
  assert.equal(events[0].type, 'resign');
  assert.equal(events[0].turn, turns.length + 1);
  assert.equal(final.winner, 'white');
  assert.equal(final.phase, 'over');
});

test('a dark opening keeps the archived dice order even when the higher die was played first', () => {
  const row = game('short', { ...opening, host: 2, guest: 5, winnerColor: 'dark' },
    move('dark', 12, 17, 5), move('dark', 1, 3, 2), { resign: true, color: 'white', winnerColor: 'dark' });
  const result = build(row);
  assert.equal(result.issue, null);
  assert.deepEqual(result.turns[0].dice, [2, 5]);
  assert.equal(result.turns[0].color, 'dark');
  assert.equal(result.turns[0].after.turn, 'white');
});

test('cube events restore the stake and owner without becoming checker turns', () => {
  const row = game('short', legacy,
    { cubeAction: 'offer', color: 'white', value: 2 },
    { cubeAction: 'take', color: 'dark', value: 2 },
    roll('white', '6:1'), move('white', 24, 18, 6), move('white', 8, 7, 1),
    { cubeAction: 'offer', color: 'dark', value: 4 },
    { cubeAction: 'drop', color: 'white', value: 2, winnerColor: 'dark' });
  row.mode = 'remote';
  row.cubeMode = cube.MODE;
  row.cube = { value: 2, owner: 'dark' };
  const { final, turns, events, issue } = build(row);
  assert.equal(issue, null);
  assert.deepEqual(events.map(e => [e.type, e.turn, e.value]), [
    ['offer', 1, 2], ['take', 1, 2], ['offer', 2, 4], ['drop', 2, 2],
  ]);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].before.cube.owner, 'dark');
  assert.equal(turns[0].before.cube.value, 2);
  assert.equal(turns[0].after.cube.pending, null);
  assert.equal(final.winner, 'dark');
  assert.equal(final.cube.pending, null);
  row.history[0].value = 4;
  assert.equal(build(row).issue, 'invalid-history');
});

test('legacy room finals recover the full award only from a matching previous game', () => {
  const previous = { roomCode: 'TEST-ROOM', variant: 'short', finishedAt: 100,
    matchScore: { white: 1, dark: 2, target: 3, recordedWinner: 'white' } };
  const row = { ...game('short', legacy, { resign: true, gameResign: true, color: 'white' }),
    roomCode: previous.roomCode, startedAt: 101, winner: 'dark', resultType: 'mars',
    matchScore: { white: 1, dark: 3, target: 3, recordedWinner: 'dark' } };
  const restored = replay.withFullScore(row, previous);
  assert.equal(restored.matchScore.dark, 4);
  assert.equal(row.matchScore.dark, 3);
  assert.equal(build(restored).initial.matchScore.dark, 2);
  assert.equal(replay.withFullScore(restored, previous), restored);
  for (const other of [null, { ...previous, roomCode: 'OTHER' }, { ...previous, finishedAt: 102 },
    { ...previous, matchScore: { ...previous.matchScore, white: 0 } },
    { ...previous, matchScore: { ...previous.matchScore, white: 3 } }]) {
    assert.equal(replay.withFullScore(row, other), row);
  }
  const timeout = { ...row, history: [{ timeout: true, matchTimeout: true }] };
  assert.equal(replay.withFullScore(timeout, previous), timeout);
});

test('rejects a cube offer in a Crawford game and allows a post-Crawford offer', () => {
  const row = game('short', legacy,
    { cubeAction: 'offer', color: 'white', value: 2 },
    { cubeAction: 'drop', color: 'dark', value: 1, winnerColor: 'white' });
  row.cubeMode = cube.MODE;
  row.winner = 'white';
  row.matchScore = { target: 5, dark: 4, white: 3, recordedWinner: 'white' };
  row.cube = { value: 1, owner: null, crawford: true, crawfordUsed: true };
  assert.equal(build(row).issue, 'invalid-history');
  row.cube.crawford = false;
  const result = build(row);
  assert.equal(result.issue, null);
  assert.equal(result.initial.matchScore.white, 2);
  assert.equal(result.final.winner, 'white');
});

test('a remote offer can interrupt a turn, and the interrupted roll is never labelled a pass', () => {
  const row = game('short', opening,
    { cubeAction: 'offer', color: 'dark', value: 2 },
    { cubeAction: 'drop', color: 'white', value: 1, winnerColor: 'dark' });
  const result = build({ ...row, mode: 'remote' });
  assert.equal(result.issue, null);
  assert.equal(result.turns[0].complete, false);
  assert.equal(result.turns[0].pass, false);
  assert.deepEqual(result.events.map(event => event.turn), [2, 2]);
  assert.equal(result.final.winner, 'dark');
  assert.equal(build({ ...row, mode: 'bot' }).issue, 'invalid-history');
});

test('marks unknown or partial records, retaining only positions that could be reconstructed', () => {
  assert.equal(build({}).issue, 'no-history');
  assert.equal(build(game('short', roll('white', '5:1'))).issue, 'missing-opening');
  assert.equal(build(game('short', legacy)).issue, 'unfinished');
  assert.equal(build(game('short', opening, roll('dark', '1:2'))).issue, 'incomplete-turn');
  assert.equal(build(game('short', opening, move('white', 24, 22, 1))).issue, 'invalid-history');
  assert.equal(build(game('long', legacy, roll('white', '2:7'))).issue, 'invalid-history');
  assert.equal(build(game('short', opening, { cubeAction: null })).issue, 'invalid-history');
  const tail = build(game('short', opening, move('white', 24, 23, 1)));
  assert.equal(tail.issue, 'incomplete-turn');
  assert.equal(tail.turns[0].complete, false);
  assert.equal(tail.final.points[23].count, 1);
  const forged = short();
  forged.history.find(e => e.hit).hit = false;
  const partial = build(forged);
  assert.equal(partial.issue, 'invalid-history');
  assert.equal(partial.turns.length, 2);
  assert.deepEqual(partial.final, partial.turns[1].after);
  assert.equal(build({ ...short(), winner: 'dark' }).issue, 'final-mismatch');
  assert.equal(build({ ...short(), points: {} }).issue, 'final-mismatch');
  assert.equal(build({ ...short(), score: { off: { white: 15 } } }).issue, 'final-mismatch');
});

test('retains a partial checker turn on concession, timeout or disconnect without inventing moves', () => {
  for (const reason of ['resign', 'leave', 'timeout', 'networkLoss']) {
    const row = game('short', opening, move('white', 24, 23, 1), { [reason]: true, color: 'white', winnerColor: 'dark' });
    const result = build(row);
    assert.equal(result.issue, null);
    assert.equal(result.turns[0].complete, false);
    assert.equal(result.turns[0].moves.length, 1);
    assert.equal(result.final.winner, 'dark');
    assert.equal(result.events[0].type, reason);
  }
});

test('infers older missing variants only when one legal reconstruction matches', () => {
  assert.equal(build({ history: short().history, winner: 'white' }).variant, 'short');
  assert.equal(build({ history: lemFinal.history, winner: lemFinal.winner }).variant, 'long');
  assert.equal(build({ history: [resign, legacy] }).issue, 'unknown-variant');
  assert.equal(build({ score: { finalState: short() } }).issue, null);
  assert.equal(build({ final_state: short() }).issue, null);
  assert.equal(build({ variant: 'long', final_state: short() }).issue, 'invalid-history');
});

test('asynchronous replay agrees with synchronous replay and can be cancelled', async () => {
  const row = short();
  assert.deepEqual(await replay.buildAsync(row, { rules }), build(row));
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(replay.buildAsync(row, { rules, signal: ctl.signal }), { name: 'AbortError' });
});
