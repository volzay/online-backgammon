'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHash } = require('node:crypto');
const FairDice = require('../fair-dice.js');
const { rules, validateTransition } = require('../lib/fair-dice-rules.js');
const { createFairDiceService } = require('../lib/fair-dice-service.js');
const { commitmentFor } = require('../experiments/system-dice/protocol.js');

const CODE = 'SAFE-RQME';
const GAME = 'eb9acac4-7621-4106-976f-08dd288b6585';
const REQUEST = 'ca2a6463-c2ba-4a9b-a0f0-000000000001';
const KEY = '01'.repeat(32);
const SEED = 'ab'.repeat(32);
const CLIENT = 'cd'.repeat(32);
const clone = value => JSON.parse(JSON.stringify(value));
const fault = (code = '42501', status = 403) => Object.assign(new Error('private credentials'), { code, status });

class MemoryStore {
  constructor({ variant = 'long', derivation } = {}) {
    this.derivation = derivation;
    this.state = Object.assign(clone(rules.initialState(variant)), {
      mode: 'remote', roomCode: CODE, startedAt: 1789689600000,
      fairDice: { protocol: FairDice.SYSTEM_PROTOCOL, required: true, gameId: GAME },
    });
    this.version = 0;
    this.record = null;
    this.validated = new WeakSet();
    this.allocations = 0;
    this.accepts = 0;
    this.proofCommits = 0;
    this.bot = false;
    this.status = 'joined';
    this.protocol = FairDice.SYSTEM_PROTOCOL;
  }
  hash() { return createHash('sha256').update(JSON.stringify(this.state)).digest('hex'); }
  async getRoom(code, headers) {
    if (code !== CODE || headers.authorization === 'Bearer stranger.test') throw fault();
    if (!headers.authorization && headers['x-guest-proof'] !== 'guest-proof-valid') throw fault();
    this.validated.add(headers);
    const dark = headers.authorization === 'Bearer dark.test';
    return { roomCode: CODE, gameId: GAME, variant: this.state.variant, version: this.version,
      fairDiceRequired: true, fairDiceProtocol: this.protocol, serverPositionHash: this.hash(),
      status: this.status, state: clone(this.state), serverNowMs: Date.now(),
      actor: { actorColor: dark ? 'dark' : 'white', ownsHost: !dark, bot: this.bot },
      pending: this.record && !this.record.cancelled && !this.record.consumed
        ? { request: clone(this.record.request), proof: clone(this.record.proof), clientSeed: this.record.clientSeed } : null };
  }
  async reserve(code, intent, headers) {
    assert.equal(this.validated.has(headers), true);
    if (this.record) return clone(this.record.request);
    this.allocations += 1;
    const context = { gameId: GAME, nonce: 1, roomCode: code, variant: this.state.variant, label: intent.label,
      color: intent.color, positionHash: intent.positionHash };
    const request = { id: REQUEST, roomCode: code, gameId: GAME, nonce: 1,
      label: intent.label, color: intent.color, variant: this.state.variant, commitment: commitmentFor(context, SEED),
      createdAt: '2026-09-18T00:00:00.000Z', positionHash: intent.positionHash };
    if (this.derivation) request.derivation = this.derivation;
    this.record = { request, protocol: FairDice.SYSTEM_PROTOCOL, privateSeed: SEED,
      clientSeed: null, proof: null, cancelled: false, consumed: false };
    return clone(request);
  }
  async getRequest(id) { if (id !== this.record?.request.id) throw fault('P0002', 404); return clone(this.record); }
  async acceptClientSeed(id, seed, headers) {
    assert.equal(this.validated.has(headers), true);
    assert.equal(id, this.record.request.id);
    this.accepts += 1;
    if (!this.record.clientSeed) this.record.clientSeed = seed;
    return clone(this.record);
  }
  async commitProof(id, proof) {
    assert.equal(id, this.record.request.id);
    assert.equal(this.record.clientSeed, proof.commitReveal.clientSeed, 'seed must be durable before reveal');
    if (!this.record.proof) { this.record.proof = clone(proof); this.proofCommits += 1; }
    else assert.deepEqual(this.record.proof, proof);
    return clone(this.record.proof);
  }
  async listPending() { return this.record ? [clone(this.record)] : []; }
  async commitState(code, state, version, headers) {
    assert.equal(this.validated.has(headers), true);
    assert.equal(version, this.version);
    if (this.record) this.record.consumed = true;
    this.state = clone(state);
    this.version += 1;
    return { ok: true, state: clone(state), version: this.version, gameId: GAME };
  }
  async resetFairGame() { throw new Error('not used'); }
}

function harness(t, store = new MemoryStore(), onTiming) {
  let sourceCalls = 0;
  const service = createFairDiceService({ store, signingKey: KEY, onTiming,
    fetchImpl: async () => { sourceCalls += 1; throw new Error('unexpected beacon'); } });
  async function request(route, body, auth = 'white', method = 'POST') {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.url = '/fair-dice/v1' + route;
    req.method = method;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { 'content-type': 'application/json', ...(auth === 'guest'
      ? { 'x-guest-id': 'guest-id-valid', 'x-guest-proof': 'guest-proof-valid' }
      : { authorization: 'Bearer ' + auth + '.test' }) };
    const headers = {};
    const response = { statusCode: 0, writableEnded: false, destroyed: false,
      setHeader(name, value) { headers[name] = value; },
      end(text) { this.body = text ? JSON.parse(text) : null; this.writableEnded = true; } };
    await service.handler(req, response);
    assert.equal(headers['cache-control'], 'no-store', route);
    return { status: response.statusCode, data: response.body, headers };
  }
  t.after(() => service.close());
  return { service, store, request, get sourceCalls() { return sourceCalls; } };
}

async function reserve(h, label = 'opening', color = 'none') {
  const result = await h.request('/reserve', { code: CODE, label, color });
  assert.equal(result.status, 202, JSON.stringify(result.data));
  return result.data.receipt;
}
function challenge(receipt, clientSeed = CLIENT) {
  return { code: CODE, requestId: receipt.request.id, requestHash: receipt.requestHash, clientSeed };
}

test('system reservation signs commitment before a client challenge and never exposes the server seed', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  assert.equal(FairDice.verifyReservation(receipt, h.service.publicKey), true);
  assert.equal(JSON.stringify(receipt).includes(SEED), false);
  assert.equal(h.sourceCalls, 0);
  assert.equal(h.service.pendingJobs, 0);
  assert.equal(h.store.proofCommits, 0);
  const pending = await h.request('/result', { code: CODE, requestId: REQUEST });
  assert.equal(pending.status, 202);
  assert.equal(JSON.stringify(pending).includes(SEED), false);
  assert.equal(await h.service.resumePending(), 0);
});

test('health keeps the legacy protocol and advertises both supported verifiers without private material', async t => {
  const h = harness(t);
  const result = await h.request('/health', {}, 'white', 'GET');
  assert.equal(result.status, 200);
  assert.equal(result.data.protocol, FairDice.PROTOCOL);
  assert.deepEqual(result.data.supportedProtocols, [FairDice.PROTOCOL, FairDice.SYSTEM_PROTOCOL]);
  assert.equal(result.data.publicKey, h.service.publicKey);
  assert.equal(JSON.stringify(result).includes(KEY), false);
});

test('reserve exposes only the accepted first client seed for reconnect, never its private server contribution', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  await h.request('/challenge', challenge(receipt));
  const result = await h.request('/reserve', { code: CODE, label: 'opening', color: 'none' });
  assert.equal(result.data.clientSeed, CLIENT);
  assert.equal(JSON.stringify(result).includes(SEED), false);
  assert.equal(h.store.allocations, 1);
});

test('authenticated challenge returns a verified fixed-seed proof without external source calls', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  const result = await h.request('/challenge', challenge(receipt));
  assert.equal(result.status, 200);
  const verified = await FairDice.verifyProof(result.data.proof, { publicKey: h.service.publicKey, context: receipt.request });
  assert.equal(verified.protocol, FairDice.SYSTEM_PROTOCOL);
  assert.equal(result.data.proof.commitReveal.clientSeed, CLIENT);
  assert.equal(result.data.proof.commitReveal.serverSeed, SEED);
  assert.notEqual(result.data.proof.dice[0], result.data.proof.dice[1]);
  assert.equal(h.store.allocations, 1);
  assert.equal(h.store.proofCommits, 1);
  assert.equal(h.sourceCalls, 0);
});

test('parallel identical challenges share one proof and repeated challenge does not reroll', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  const results = await Promise.all(Array.from({ length: 12 }, () => h.request('/challenge', challenge(receipt))));
  assert.equal(results.every(result => result.status === 200), true);
  for (const result of results) assert.deepEqual(result.data.proof, results[0].data.proof);
  assert.equal(h.store.proofCommits, 1);
  assert.equal(h.store.allocations, 1);
  assert.deepEqual((await h.request('/challenge', challenge(receipt))).data.proof, results[0].data.proof);
});

test('first accepted client seed is immutable and a different seed cannot obtain alternate dice', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  const first = await h.request('/challenge', challenge(receipt));
  const changed = await h.request('/challenge', challenge(receipt, 'ef'.repeat(32)));
  assert.equal(changed.status, 409);
  assert.equal(changed.data.code, 'FAIR_CLIENT_SEED_MISMATCH');
  assert.equal(h.store.record.clientSeed, CLIENT);
  assert.deepEqual(h.store.record.proof, first.data.proof);
  assert.equal(h.store.proofCommits, 1);
});

test('competing different client seeds can produce only one accepted result', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  const results = await Promise.all([h.request('/challenge', challenge(receipt)),
    h.request('/challenge', challenge(receipt, 'ef'.repeat(32)))]);
  assert.deepEqual(results.map(item => item.status).sort(), [200, 409]);
  assert.equal(h.store.proofCommits, 1);
});

test('guest with valid paired proof may challenge the same authoritative room', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  assert.equal((await h.request('/challenge', challenge(receipt), 'guest')).status, 200);
});

test('opponent and stranger cannot choose the room owner opening challenge', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  assert.equal((await h.request('/challenge', challenge(receipt), 'dark')).status, 403);
  assert.equal((await h.request('/challenge', challenge(receipt), 'stranger')).status, 403);
  assert.equal(h.store.accepts, 0);
  assert.equal(h.store.record.clientSeed, null);
});

test('ordinary roll belongs to the physical current actor, including the bot owner capability', async t => {
  const store = new MemoryStore();
  store.state.phase = 'roll';
  store.state.turn = 'dark';
  const h = harness(t, store);
  const receipt = await reserve(h, 'roll', 'dark');
  assert.equal((await h.request('/challenge', challenge(receipt), 'white')).status, 403);
  store.bot = true;
  assert.equal((await h.request('/challenge', challenge(receipt), 'white')).status, 200);
  assert.equal(store.record.request.color, 'dark');
  assert.equal(store.allocations, 1);
});

test('ordinary doubles remain fixed and never trigger an opening tie reroll', async t => {
  const store = new MemoryStore();
  store.state.phase = 'roll';
  store.state.turn = 'white';
  const h = harness(t, store);
  const receipt = await reserve(h, 'roll', 'white');
  let seed;
  for (let index = 0; index < 100; index += 1) {
    const candidate = index.toString(16).padStart(64, '0');
    const proof = FairDice.createSystemProof(receipt, SEED, candidate);
    if (proof.dice[0] === proof.dice[1]) { seed = candidate; break; }
  }
  assert.ok(seed, 'deterministic test fixture must contain a double');
  const result = await h.request('/challenge', challenge(receipt, seed));
  assert.equal(result.status, 200);
  assert.equal(result.data.proof.rerolls, 0);
  assert.equal(result.data.proof.commitReveal.counter, 0);
  assert.equal(result.data.proof.dice[0], result.data.proof.dice[1]);
});

for (const [name, mutate] of [
  ['wrong receipt hash', body => { body.requestHash = '0'.repeat(64); }],
  ['surplus dice', body => { body.dice = [6, 6]; }],
  ['surplus server seed', body => { body.serverSeed = SEED; }],
  ['missing hash', body => { delete body.requestHash; }],
  ['short seed', body => { body.clientSeed = 'a'; }],
  ['uppercase seed', body => { body.clientSeed = CLIENT.toUpperCase(); }],
  ['nonhex seed', body => { body.clientSeed = 'z'.repeat(64); }],
  ['array seed', body => { body.clientSeed = [CLIENT]; }],
]) {
  test('challenge rejects ' + name + ' without storing entropy or revealing a result', async t => {
    const h = harness(t);
    const receipt = await reserve(h);
    const body = challenge(receipt);
    mutate(body);
    const result = await h.request('/challenge', body);
    assert.ok([400, 409].includes(result.status));
    assert.equal(h.store.accepts, 0);
    assert.equal(h.store.record.clientSeed, null);
    assert.equal(JSON.stringify(result).includes(SEED), false);
  });
}

for (const [name, mutate] of [
  ['cancelled', store => { store.record.cancelled = true; }],
  ['consumed', store => { store.record.consumed = true; }],
  ['closed room', store => { store.status = 'closed'; }],
  ['changed position', store => { store.state.startedAt += 1; }],
  ['wrong epoch', store => { store.record.request.gameId = 'ca2a6463-c2ba-4a9b-a0f0-000000000002'; }],
  ['wrong protocol', store => { store.record.protocol = 'unknown'; }],
]) {
  test('challenge rejects ' + name + ' reservation without accepting a seed', async t => {
    const h = harness(t);
    const receipt = await reserve(h);
    mutate(h.store);
    const result = await h.request('/challenge', challenge(receipt));
    assert.ok([403, 409, 422].includes(result.status));
    assert.equal(h.store.accepts, 0);
  });
}

test('restart resumes already accepted seed only and exposes the same ready proof', async t => {
  const store = new MemoryStore();
  const before = harness(t, store);
  const receipt = await reserve(before);
  store.record.clientSeed = CLIENT;
  await before.service.close();
  const after = harness(t, store);
  assert.equal(await after.service.resumePending(), 1);
  await after.service.waitForIdle();
  const result = await after.request('/result', { code: CODE, requestId: REQUEST });
  assert.equal(result.status, 200);
  assert.equal(result.data.proof.requestHash, receipt.requestHash);
  assert.equal(result.data.proof.commitReveal.clientSeed, CLIENT);
  assert.equal(store.allocations, 1);
  assert.equal(store.proofCommits, 1);
});

test('lost proof commit reply is recovered by reading the same persisted proof', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  const original = h.store.commitProof.bind(h.store);
  h.store.commitProof = async (id, proof) => { await original(id, proof); throw fault('FAIR_DICE_STORE_ERROR', 502); };
  const result = await h.request('/challenge', challenge(receipt));
  assert.equal(result.status, 200);
  assert.equal(h.store.proofCommits, 1);
});

test('failed proof write preserves first seed and later result recovers without another reservation', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  const original = h.store.commitProof.bind(h.store);
  h.store.commitProof = async () => { throw fault('FAIR_DICE_STORE_ERROR', 502); };
  const result = await h.request('/challenge', challenge(receipt));
  assert.equal(result.status, 502);
  assert.equal(h.store.record.clientSeed, CLIENT);
  assert.equal(h.store.record.proof, null);
  h.store.commitProof = original;
  const recovered = await h.request('/result', { code: CODE, requestId: REQUEST });
  assert.equal(recovered.status, 200);
  assert.equal(h.store.allocations, 1);
  assert.equal(h.store.proofCommits, 1);
});

test('system opening proof passes authoritative transition and is consumed exactly once', async t => {
  const h = harness(t);
  const receipt = await reserve(h);
  const result = await h.request('/challenge', challenge(receipt));
  const proof = result.data.proof;
  const next = clone(h.store.state);
  rules.decideOpeningRoll(next, { id: 'white', color: 'white', die: proof.dice[0] },
    { id: 'dark', color: 'dark', die: proof.dice[1] });
  for (const entry of [next.history[0], next.openingRoll]) Object.assign(entry, {
    fairDiceProof: clone(proof), sha256: proof.sha256, sha256Input: proof.sha256Input, rerolls: proof.rerolls,
  });
  const applied = await h.request('/state', { code: CODE, state: next, version: 0 });
  assert.equal(applied.status, 200);
  assert.deepEqual(applied.data, {
    ok: true, version: 1, gameId: GAME, variant: 'long', protocol: FairDice.SYSTEM_PROTOCOL,
  });
  assert.equal(Object.hasOwn(applied.data, 'state'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(applied.data), 'utf8') < 256);
  assert.equal(h.store.record.consumed, true);
  assert.equal((await h.request('/challenge', challenge(receipt))).status, 409);
});

test('protected rules reject unknown or mixed room dice protocols', () => {
  const state = new MemoryStore().state;
  const unknown = clone(state);
  unknown.fairDice.protocol = 'unknown';
  assert.throws(() => validateTransition(state, unknown, { actorColor: 'white' }), error => error.code === 'fair_proof_required');
  assert.throws(() => validateTransition(state, state, { actorColor: 'white', fairDiceProtocol: FairDice.PROTOCOL }),
    error => error.code === 'fair_proof_required');
});

async function botHistoryFixture(t) {
  const h = harness(t);
  const { store } = h;
  store.bot = true;
  Object.assign(store.state, { mode: 'bot', phase: 'roll', turn: 'dark' });
  const receipt = await reserve(h, 'roll', 'dark');
  const { data: { proof } } = await h.request('/challenge', challenge(receipt));
  const next = clone(store.state);
  const [a, b] = proof.dice;
  rules.applyRoll(next, a === b ? [a, a, a, a] : [a, b]);
  next.history.unshift({ color: 'dark', roll: proof.dice.join(':'), fairDiceProof: proof,
    sha256: proof.sha256, sha256Input: proof.sha256Input });
  const saved = await h.request('/state', { code: CODE, version: 0, state: next });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.historyDelta, true);
  assert.equal(store.record.consumed, true);

  const repeated = await h.request('/state', { code: CODE, version: 0, state: next });
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.unchanged, true);
  assert.equal(store.version, 1);
  assert.equal(store.proofCommits, 1);

  const full = clone(store.state);
  const sequence = rules.bestMoveSequences(full, full.turn)[0];
  assert.ok(sequence.length > 0);
  for (const { from, die } of sequence) assert.ok(rules.applyMove(full, from, die, { autoEnd: false }));
  rules.endTurn(full);
  const length = store.state.history.length;
  const delta = { code: CODE, version: store.version, historyBase: { gameId: GAME, length },
    state: { ...clone(full), history: clone(full.history.slice(0, -length)) } };
  return { h, full: clone(full), delta };
}

test('bot delta reconstructs the signed journal and acknowledges an exact lost-response retry once', async t => {
  const { h, full, delta } = await botHistoryFixture(t);
  const first = await h.request('/state', delta);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.historyDelta, true);
  assert.equal(first.data.version, 2);
  assert.equal(Object.hasOwn(first.data, 'state'), false);
  assert.deepEqual(h.store.state, full);
  const retry = await h.request('/state', delta);
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(retry.data.unchanged, true);
  assert.equal(retry.data.version, 2);
  const other = clone(delta);
  other.state.turnClock.white += 1;
  assert.equal((await h.request('/state', other)).status, 409);
  assert.equal(h.store.version, 2);
  assert.deepEqual(h.store.state, full);
  assert.equal(h.store.proofCommits, 1);
});

test('bot delta rejects stale bases, forged moves and an attempt to reuse an issued roll', async t => {
  const { h, delta } = await botHistoryFixture(t);
  const before = clone(h.store.state);
  for (const body of [
    { ...delta, version: delta.version + 1 },
    { ...delta, historyBase: { ...delta.historyBase, gameId: REQUEST } },
    { ...delta, historyBase: { ...delta.historyBase, length: delta.historyBase.length + 1 } },
  ]) assert.equal((await h.request('/state', body)).status, 409);
  const forged = clone(delta);
  forged.state.history[0].to = 99;
  assert.equal((await h.request('/state', forged)).status, 422);
  const duplicate = clone(delta);
  duplicate.state.history.unshift(clone(before.history[0]));
  assert.equal((await h.request('/state', duplicate)).status, 422);
  assert.equal(h.store.version, 1);
  assert.deepEqual(h.store.state, before);
});

test('history delta requires a system bot room and a verified host', async t => {
  const { h, delta } = await botHistoryFixture(t);
  const denied = async auth => {
    const reply = await h.request('/state', delta, auth);
    assert.ok([400, 403, 409, 422].includes(reply.status), JSON.stringify(reply));
  };
  await denied('dark');
  await denied('stranger');
  h.store.bot = false;
  await denied('white');
  h.store.bot = true;
  h.store.protocol = FairDice.PROTOCOL;
  await denied('white');
  assert.equal(h.store.version, 1);
});

test('history delta enforces the byte limit again after expansion', async t => {
  const { h, delta } = await botHistoryFixture(t);
  const limit = 4 * 1024 * 1024;
  delta.state.padding = '';
  delta.state.padding = 'a'.repeat(limit - Buffer.byteLength(JSON.stringify(delta)) - 64);
  assert.ok(Buffer.byteLength(JSON.stringify(delta)) < limit);
  assert.ok(Buffer.byteLength(JSON.stringify(h.store.state.history)) > 512);
  assert.equal((await h.request('/state', delta)).status, 413);
  assert.equal(h.store.version, 1);
});

function shortStore(turn, bot = true) {
  const store = new MemoryStore({ variant: 'short', derivation: 2 });
  store.bot = bot;
  Object.assign(store.state, { mode: bot ? 'bot' : 'remote', turn, phase: 'roll' });
  return store;
}

for (const color of ['white', 'dark']) {
  test('short bot game commits then reserves one v2 ' + color + ' roll across lost state and challenge replies', async t => {
    const store = shortStore(color);
    const h = harness(t, store);
    const checkpoint = { code: CODE, version: 0, state: clone(store.state), reserveRoll: true };
    checkpoint.state.turnClock.white += 1;
    const oldHash = store.hash();
    const first = await h.request('/state', checkpoint);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const { receipt, clientSeed } = first.data.prepared;
    assert.equal(clientSeed, null);
    assert.equal(store.version, 1);
    assert.notEqual(store.hash(), oldHash);
    assert.equal(receipt.request.positionHash, store.hash());
    assert.equal(FairDice.verifyReservation(receipt, h.service.publicKey,
      { variant: 'short', gameId: GAME, roomCode: CODE, color, label: 'roll', derivation: 2 }), true);
    assert.equal(JSON.stringify(first).includes(SEED), false);
    assert.equal(Object.hasOwn(first.data, 'state'), false);

    // Drop three successful checkpoint replies before the client sees one.
    for (let i = 0; i < 3; i++) {
      const again = await h.request('/state', checkpoint);
      assert.equal(again.status, 200);
      assert.equal(again.data.unchanged, true);
      assert.deepEqual(again.data.prepared, first.data.prepared);
    }
    assert.equal(store.version, 1);
    assert.equal(store.allocations, 1);
    assert.equal(store.accepts, 0);
    assert.equal(store.proofCommits, 0);
    const answer = await h.request('/challenge', challenge(receipt));
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    const { proof } = answer.data;
    assert.equal((await FairDice.verifyProof(proof, { publicKey: h.service.publicKey,
      context: receipt.request, clientSeed: CLIENT })).commitmentVerified, true);
    assert.deepEqual((await h.request('/challenge', challenge(receipt))).data.proof, proof);
    const resumed = await h.request('/state', checkpoint);
    assert.deepEqual(resumed.data.prepared, { receipt, clientSeed: CLIENT });
    assert.equal(JSON.stringify(resumed).includes(SEED), false);

    const next = clone(store.state);
    const [a, b] = proof.dice;
    rules.applyRoll(next, a === b ? [a, a, a, a] : [a, b]);
    next.history.unshift({ color, roll: proof.dice.join(':'), fairDiceProof: proof,
      sha256: proof.sha256, sha256Input: proof.sha256Input });
    const commit = { code: CODE, version: 1, state: next };
    const applied = await h.request('/state', commit);
    assert.equal(applied.status, 200, JSON.stringify(applied.data));
    assert.equal((await h.request('/state', commit)).data.unchanged, true);
    assert.equal((await h.request('/state', checkpoint)).status, 409);
    assert.equal((await h.request('/challenge', challenge(receipt))).status, 409);
    assert.equal(store.record.consumed, true);
    assert.equal(store.allocations, 1);
    assert.equal(store.proofCommits, 1);
    assert.equal(store.version, 2);
    assert.equal(h.sourceCalls, 0);
  });
}

test('invalid roll checkpoints, peers and non-owners cannot pre-reserve or commit', async t => {
  const store = shortStore('white');
  const h = harness(t, store);
  const checkpoint = { code: CODE, version: 0, state: clone(store.state), reserveRoll: true };
  for (const patch of [{ phase: 'opening' }, { turn: 'dark' }, { cube: { pending: {} } }, { winner: 'white' }]) {
    const result = await h.request('/state', { ...checkpoint, state: { ...checkpoint.state, ...patch } });
    assert.equal(result.status, 422, JSON.stringify(result.data));
  }
  assert.equal((await h.request('/state', checkpoint, 'dark')).status, 422);
  assert.equal((await h.request('/state', checkpoint, 'stranger')).status, 403);
  store.bot = false;
  store.state.mode = checkpoint.state.mode = 'remote';
  assert.equal((await h.request('/state', checkpoint)).status, 422);
  assert.equal(store.allocations, 0);
  assert.equal(store.version, 0);
});

test('a lost reservation read after the checkpoint commit reuses the pending v2 request on retry', async t => {
  const store = shortStore('dark');
  const read = store.getRequest.bind(store);
  store.getRequest = async () => { throw fault('FAIR_DICE_STORE_ERROR', 502); };
  const h = harness(t, store);
  const checkpoint = { code: CODE, version: 0, state: clone(store.state), reserveRoll: true };
  const failed = await h.request('/state', checkpoint);
  assert.equal(failed.status, 502);
  assert.equal(failed.data.prepared, undefined);
  assert.equal(store.version, 1);
  assert.equal(store.allocations, 1);
  assert.equal(store.accepts, 0);
  store.getRequest = read;
  const resumed = await h.request('/state', checkpoint);
  assert.equal(resumed.status, 200);
  assert.equal(resumed.data.unchanged, true);
  assert.deepEqual(resumed.data.prepared.receipt.request, store.record.request);
  assert.equal(store.allocations, 1);
  assert.equal(store.version, 1);
});

test('a concurrent advance between checkpoint and reservation cannot prepare an unrelated turn', async t => {
  const store = shortStore('dark');
  const commit = store.commitState.bind(store);
  store.commitState = async (...args) => {
    const saved = await commit(...args);
    store.version++;
    return saved;
  };
  const h = harness(t, store);
  const result = await h.request('/state', { code: CODE, version: 0, state: store.state, reserveRoll: true });
  assert.equal(result.status, 409);
  assert.equal(store.allocations, 0);
});

test('a PvP checkpoint retry acknowledges only the exact prior payload without bot history delta or reservation', async t => {
  const store = shortStore('white', false);
  const h = harness(t, store);
  const payload = { code: CODE, version: 0, state: clone(store.state) };
  const first = await h.request('/state', payload);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const again = await h.request('/state', payload);
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, { ...first.data, unchanged: true });
  assert.equal(Object.hasOwn(again.data, 'historyDelta'), false);
  assert.equal(Object.hasOwn(again.data, 'prepared'), false);
  payload.state.turnClock.white += 1;
  assert.equal((await h.request('/state', payload)).status, 409);
  assert.equal(store.version, 1);
  assert.equal(store.allocations, 0);
});

test('Server-Timing and onTiming isolate concurrent requests, expose only timings and omit credentials and contributions', async t => {
  const logs = [];
  const store = shortStore('white');
  const h = harness(t, store, entry => {
    logs.push(entry);
    if (entry.route === 'challenge') throw new Error('simulated unavailable log');
  });
  const saved = await h.request('/state', { code: CODE, state: store.state, version: 0, reserveRoll: true });
  const { receipt } = saved.data.prepared;
  const [answer, conflict] = await Promise.all([
    h.request('/challenge', challenge(receipt), 'guest'),
    h.request('/state', { code: CODE, state: store.state, version: 999 }),
  ]);
  assert.equal(answer.status, 200);
  assert.equal(conflict.status, 409);
  assert.equal((await h.request('/challenge', challenge(receipt), 'stranger')).status, 403);
  assert.equal(logs.length, 3, 'unauthenticated requests must not create room entries');
  for (const [result, route, operations] of [
    [saved, 'state', ['validateState', 'commitState', 'reserve', 'signReceipt']],
    [answer, 'challenge', ['acceptClientSeed', 'deriveProof', 'commitProof']],
    [conflict, 'state', ['getRoom']],
  ]) {
    const entry = logs.find(log => log.route === route && log.status === result.status);
    assert.equal(entry.code, CODE);
    assert.equal(entry.gameId, GAME);
    assert.equal(entry.steps.at(-1).name, 'total');
    assert.ok(entry.steps.every(step => /^[a-zA-Z]+$/.test(step.name) && Number.isFinite(step.ms) && step.ms >= 0));
    for (const name of operations) assert.ok(entry.steps.some(step => step.name === name), name);
    assert.equal(result.headers['access-control-expose-headers'], 'Server-Timing');
    assert.equal(result.headers['server-timing'], entry.steps.map(step => step.name + ';dur=' + step.ms).join(', '));
    assert.equal(Object.hasOwn(result.data, 'timings'), false);
    if (result === conflict) {
      assert.equal(entry.requestId, undefined);
      assert.equal(entry.steps.some(step => ['commitState', 'deriveProof', 'reserve'].includes(step.name)), false);
    } else {
      assert.equal(entry.requestId, receipt.request.id);
      assert.equal(entry.nonce, receipt.request.nonce);
      assert.equal(entry.color, 'white');
    }
  }
  const log = JSON.stringify(logs);
  for (const secret of [SEED, CLIENT, KEY, 'Bearer', 'guest-proof-valid', 'guest-id-valid', receipt.requestHash,
    receipt.request.positionHash, receipt.request.commitment, 'points', 'turnClock']) assert.ok(!log.includes(secret));
});
