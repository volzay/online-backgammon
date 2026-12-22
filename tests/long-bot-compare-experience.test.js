const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readRuntimeSnapshot } = require('../scripts/simulate-long-bot-regression');
const {
  aggregate, comparePair, createRuntimeFactory, readExperience,
} = require('../scripts/compare-long-bot-experience');

test('experience comparison distinguishes moves, totals and paired wins', () => {
  const results = aggregate([
    { warm: 3, cold: 0, changed: true, decisions: 45, changedDecisions: 2 },
    { warm: 0, cold: 1, changed: true, decisions: 38, changedDecisions: 1 },
    { warm: 1, cold: 2, changed: true, decisions: 42, changedDecisions: 1 },
    { warm: 0, cold: 0, changed: false, decisions: 45, changedDecisions: 0 },
  ]);
  assert.deepEqual(results, {
    pairs: 4, withExperience: { wins: 2, points: 4 }, withoutExperience: { wins: 2, points: 3 },
    changedPairs: 3, winsOnlyWith: 1, winsOnlyWithout: 1, decisions: 170, changedDecisions: 4,
  });
});

test('journal import strips unrelated data and rejects mixed cohorts and incompatible lessons', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'long-compare-'));
  const file = path.join(dir, 'journal.jsonl');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = fingerprint => JSON.stringify({
    code: 'ignored', experience: { fingerprint, patterns: [{ creditVersion: 10 }] },
  });
  fs.writeFileSync(file, [record('a'), record('b')].join('\n'));
  assert.throws(() => readExperience(file), /Mixed/);
  fs.writeFileSync(file, [record('a'), record('a'), '{"archive":"ignored"}'].join('\n'));
  const input = readExperience(file);
  assert.deepEqual(input, { fingerprint: 'a', patterns: [{ creditVersion: 10 }] });
  const create = createRuntimeFactory(readRuntimeSnapshot());
  assert.throws(() => create(input), /not accepted/);
  assert.throws(() => create({ patterns: [], fingerprint: 'mismatch' }), /mismatch/);
});

test('independent dispatchers replay the same seeded complete game when both sets are empty', () => {
  const factory = createRuntimeFactory(readRuntimeSnapshot());
  const instances = [];
  const tapes = [];
  const result = comparePair(input => {
    const runtime = factory(input);
    instances.push(runtime.engine);
    // A race near bear-off keeps the test fast while using the production
    // opening, plans, roll streams, legal moves and terminal adjudication.
    const { game } = runtime;
    const start = game.initialState;
    game.initialState = variant => ({
      ...start(variant), off: { dark: 10, white: 10 },
      points: { 13: { color: 'dark', count: 5 }, 1: { color: 'white', count: 5 } },
      firstMoveDone: { white: true, dark: true },
    });
    const tape = [];
    tapes.push(tape);
    const plan = runtime.hardBot.plan;
    runtime.hardBot.plan = (state, options) => {
      tape.push([state.turn, ...state.rolled]);
      return plan(state, options);
    };
    return runtime;
  }, { patterns: [] }, 20261222, 1);
  assert.equal(new Set(instances).size, 4);
  assert.ok(tapes[0].length > 1 && tapes[1].length > 1);
  assert.deepEqual(tapes[0], tapes[2]);
  assert.deepEqual(tapes[1], tapes[3]);
  assert.equal(result.changed, false);
  assert.equal(result.warm, result.cold);
  assert.equal(result.decisions, tapes[0].length);
  assert.equal(result.changedDecisions, 0);
});
