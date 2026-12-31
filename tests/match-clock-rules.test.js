'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../doubling-cube');
const { rules } = require('../lib/fair-dice-rules');
const copy = s => JSON.parse(JSON.stringify(s));
const start = 1700000000000;

function game(variant = 'short', phase = 'roll') {
  const s = copy(rules.initialState(variant));
  Object.assign(s, { mode: 'hotseat', phase, turn: phase === 'opening' ? null : 'white', startedAt: start });
  s.matchScore.target = 3;
  return s;
}

function step(previous, ms, changes) {
  const next = Object.assign(copy(previous), changes);
  assert.equal(C.syncMatchClock(previous, next, start + ms, 120), false);
  return next;
}

test('only supported clocks can start, and disabling them removes the countdown', () => {
  const s = game('long');
  for (const [target, seconds] of [[-1, 120], [3, 300], [5, 120], [9, 1080]]) {
    s.matchScore.target = target;
    assert.throws(() => C.syncMatchClock(null, s, start, seconds), /Invalid match clock/);
  }
  s.matchScore.target = 5;
  C.syncMatchClock(null, s, start, 600);
  assert.equal(s.matchClock.white, 600000);
  assert.equal(C.syncMatchClock(s, s, start + 999999, 0), false);
  assert.equal(C.clockView(s, start), null);
});

for (const variant of ['long', 'short']) {
  test(variant + ' opening is free and the 8-second delay is never banked across turns', () => {
    const opening = game(variant, 'opening');
    C.syncMatchClock(null, opening, start, 120);
    assert.equal(C.clockView(opening, start + 180000).active, null);
    const a = step(opening, 180000, { phase: 'roll', turn: 'white' });
    const b = step(a, 182000, { turn: 'dark' });
    const c = step(b, 183000, { turn: 'white' });
    const snapshot = copy(c);
    assert.equal(C.clockView(c, start + 190999).delayMs, 1);
    assert.equal(C.clockView(c, start + 191000).white, 120000);
    assert.deepEqual(C.clockView(c, start + 191001),
      { white: 119999, dark: 120000, active: 'white', delayMs: 0, expired: false });
    assert.deepEqual(c, snapshot);
  });

  test(variant + ' undo, an older timestamp and repeated saves cannot refund time', () => {
    const before = game(variant);
    C.syncMatchClock(null, before, start, 120);
    const rolled = copy(before);
    rules.applyRoll(rolled, [3, 1]);
    const active = step(before, 2000, rolled);
    const after = copy(active);
    const move = rules.bestMoveSequences(after, 'white')[0][0];
    assert.ok(rules.applyMove(after, move.from, move.die, { autoEnd: false }));
    const moved = step(active, 5000, after);
    const undone = step(moved, 7000, rolled);
    assert.equal(undone.matchClock.delayMs, 1000);
    const saved = step(undone, 13000);
    const stale = step(saved, 10000);
    assert.equal(stale.matchClock.white, 115000);
    assert.equal(C.clockView(stale, start + 14000).white, 114000);
  });

  test(variant + ' unspent balances carry across games and the next opening is free', () => {
    const s = game(variant);
    C.syncMatchClock(null, s, start, 120);
    const dark = step(s, 11000, { turn: 'dark' });
    const over = step(dark, 24000, { phase: 'over', winner: 'white' });
    C.recordScore(over);
    assert.equal(C.matchFinished(over), false);
    const next = game(variant, 'opening');
    next.matchScore.white = 1;
    C.syncMatchClock(over, next, start + 27000, 120);
    const resume = step(next, 300000, { phase: 'move', turn: 'dark' });
    assert.deepEqual(C.clockView(resume, start + 300000),
      { white: 117000, dark: 115000, active: 'dark', delayMs: 8000, expired: false });
  });
}

test('an offered cube charges the recipient until the answer, then the active player again', () => {
  const s = C.initialize(game());
  C.syncMatchClock(null, s, start, 120);
  const offer = copy(s);
  C.apply(offer, 'offer', 'white');
  const waiting = step(s, 11000, offer);
  assert.equal(waiting.matchClock.active, 'dark');
  assert.equal(waiting.matchClock.white, 117000);
  for (const action of ['take', 'drop']) {
    const answer = copy(waiting);
    C.apply(answer, action, 'dark');
    const result = step(waiting, 24000, answer);
    assert.equal(result.matchClock.dark, 115000);
    assert.equal(result.matchClock.active, action === 'take' ? 'white' : null);
  }
});

test('an opponent offering during an automatic turn does not reset the mover’s delay', () => {
  const s = C.initialize(game());
  Object.assign(s, { mode: 'remote', diceRollMode: 'auto' });
  rules.applyRoll(s, [3, 2]);
  C.syncMatchClock(null, s, start, 120);
  const offer = copy(s);
  C.apply(offer, 'offer', 'dark');
  const waiting = step(s, 6000, offer);
  assert.equal(waiting.matchClock.delayMs, 2000);
  const answer = copy(waiting);
  C.apply(answer, 'take', 'white');
  const accepted = step(waiting, 9000, answer);
  assert.equal(accepted.matchClock.white, 119000);
  assert.equal(accepted.matchClock.delayMs, 0);
});

test('expiry at the deadline discards a late winning move, settles once, then a new match resets', () => {
  const s = game();
  Object.assign(s.matchScore, { white: 2, dark: 1 });
  C.syncMatchClock(null, s, start, 120);
  const saved = step(s, 17000);
  const deadline = start + 128000;
  assert.equal(C.clockView(saved, deadline - 1).expired, false);
  for (const arrived of [deadline, deadline + 45000]) {
    const late = copy(saved);
    Object.assign(late, { phase: 'over', winner: 'white', points: {}, resultType: 'mars' });
    C.recordScore(late);
    assert.equal(C.syncMatchClock(saved, late, arrived, 120), true);
    assert.deepEqual(late.points, saved.points);
    assert.equal(late.finishedAt, deadline);
    assert.equal(late.winner, 'dark');
    assert.equal(late.history[0].matchTimeout, true);
    assert.equal(late.matchClock.active, null);
    assert.equal(late.matchClock.white, 0);
    assert.equal(C.matchFinished(late), true);
    assert.equal(C.syncMatchClock(late, late, arrived + 1, 120), false);
    assert.equal(late.history.length, 1);
    assert.deepEqual(late.matchScore, { target: 3, white: 2, dark: 3, recordedWinner: 'dark' });
    const restart = game('short', 'opening');
    C.syncMatchClock(late, restart, arrived + 10000, 120);
    assert.deepEqual(C.clockView(restart, arrived + 11000),
      { white: 120000, dark: 120000, active: null, delayMs: 0, expired: false });
  }
});

test('time runs out for the cube recipient even when it is the other player’s turn', () => {
  const s = C.initialize(game());
  C.apply(s, 'offer', 'white');
  C.syncMatchClock(null, s, start, 120);
  assert.equal(C.syncMatchClock(s, s, start + 128000, 120), true);
  assert.equal(s.cube.pending, null);
  assert.equal(s.winner, 'white');
  assert.equal(s.history[0].color, 'dark');
  assert.equal(s.matchScore.white, 3);
});

test('a game resignation pays the stake times the penalty, capped at the target, only once', () => {
  for (const factor of [1, 2]) for (const [resultType, penalty] of [[null, 1], ['mars', 2], ['koks', 3]]) {
    const s = game();
    if (factor === 2) {
      C.initialize(s);
      C.apply(s, 'offer', 'white');
      C.apply(s, 'take', 'dark');
    }
    Object.assign(s, { phase: 'over', winner: 'dark', resultType });
    s.history.unshift({ resign: true, gameResign: true, color: 'white', winnerColor: 'dark' });
    assert.equal(C.points(s), factor * penalty);
    C.recordScore(s);
    C.recordScore(s);
    assert.equal(s.matchScore.dark, Math.min(3, factor * penalty));
    assert.equal(C.matchFinished(s), factor * penalty >= 3);
  }
});

test('a whole-match resignation awards the target regardless of the previous score and cube', () => {
  const s = C.initialize(game('long'));
  Object.assign(s.matchScore, { white: 1, dark: 2, target: 7 });
  C.apply(s, 'offer', 'white');
  C.apply(s, 'take', 'dark');
  Object.assign(s, { phase: 'over', winner: 'white' });
  s.history.unshift({ resign: true, matchResign: true, color: 'dark', winnerColor: 'white' });
  C.recordScore(s);
  assert.equal(s.matchScore.white, 7);
  assert.equal(s.matchScore.dark, 2);
  assert.equal(C.matchFinished(s), true);
});

test('checking whether to start another game counts an unrecorded result once and leaves state intact', () => {
  for (const variant of ['long', 'short']) {
    const s = game(variant);
    Object.assign(s, { phase: 'over', winner: 'white', resultType: 'koks' });
    const snapshot = copy(s);
    assert.equal(C.betweenGames(s), variant === 'long');
    assert.deepEqual(s, snapshot);
    C.recordScore(s);
    assert.equal(s.matchScore.white, variant === 'long' ? 2 : 3);
    assert.equal(C.betweenGames(s), variant === 'long');
    s.matchScore.target = -1;
    assert.equal(C.betweenGames(s), false);
  }
});

for (const variant of ['long', 'short']) {
  test(variant + ' online resignation uses actual bear-offs even if any roll would avoid mars', () => {
    const s = game(variant);
    s.mode = 'remote';
    s.points = { 1: { color: 'white', count: 15 }, 12: { color: 'dark', count: 15 } };
    assert.equal(C.resignationType(s, 'white', rules), 'mars');
    rules.applyRoll(s, [6, 1]);
    assert.equal(C.resignationType(s, 'white', rules), 'mars');
    assert.ok(rules.applyMove(s, 1, 6, { autoEnd: false }));
    assert.equal(s.off.white, 1);
    assert.equal(C.resignationType(s, 'white', rules), null);
  });
  test(variant + ' resignation with a checker still in the opponent’s home', () => {
    const s = game(variant);
    s.mode = 'remote';
    s.points = { 1: { color: 'white', count: 14 }, 12: { color: 'dark', count: 15 }, 19: { color: 'white', count: 1 } };
    rules.applyRoll(s, [6, 2]);
    const snapshot = copy(s);
    assert.equal(C.resignationType(s, 'white', rules), variant === 'short' ? 'koks' : 'mars');
    assert.deepEqual(copy(s), snapshot);
    if (variant === 'short') {
      delete s.points[19];
      s.bar.white++;
      assert.equal(C.resignationType(s, 'white', rules), 'koks');
    }
  });
}
