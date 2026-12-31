'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const FairDice = require('../fair-dice.js');
const SOURCE = fs.readFileSync(path.resolve(__dirname, '../rooms-client.js'), 'utf8');
const CODE = 'ABCD-EFGH';
const GAME_ID = '22222222-2222-4222-8222-222222222222';
const KEY = '11'.repeat(32), SEED = '31'.repeat(32), CLIENT_SEED = '42'.repeat(32);
const PUBLIC_KEY = FairDice.receiptPublicKey(KEY);
const plain = value => JSON.parse(JSON.stringify(value));

function receiptFixture({ nonce = 1, variant = 'long', label = 'roll', color = 'white' } = {}) {
  const request = { id: `${String(nonce).padStart(8, '0')}-1111-4111-8111-111111111111`, roomCode: CODE,
    gameId: GAME_ID, nonce, label, color, variant, commitment: '00'.repeat(32),
    createdAt: '2026-09-18T00:00:00.000Z', positionHash: 'ab'.repeat(32) };
  request.commitment = FairDice.systemCommitment(request, SEED);
  return FairDice.signReservation(request, KEY);
}

function load({ variant = 'long', guest = false, storage = new Map(), storageError = false,
  cryptoMissing = false, acceptedSeed = null, receipt = receiptFixture({ variant }),
  mutateProof, challengeError, interrupt, readImpl, protocol = 'system-csprng-v1' } = {}) {
  const operations = [], requests = [], entropy = [], order = [];
  const state = { variant, roomCode: CODE, phase: receipt.request.label === 'opening' ? 'opening' : 'roll', history: [] };
  const row = { id: 'room-1', variant, status: 'joined', game_state: state, game_version: 7,
    fair_dice_required: true, fair_dice_game_id: GAME_ID, fair_dice_protocol: protocol };
  const proof = async seed => {
    const value = await FairDice.createSystemProof(receipt, SEED, seed);
    return mutateProof ? mutateProof(value) : value;
  };
  const client = {
    auth: { async getSession() { return { data: { session: guest ? null : { access_token: 'registered.test.jwt' } }, error: null }; } },
    from(table) {
      assert.equal(table, 'rooms');
      const operation = { kind: 'read' }; operations.push(operation);
      const query = { select(columns) { operation.columns = columns; return query; }, eq() { return query; }, neq() { return query; },
        async maybeSingle() { return readImpl ? readImpl(operation, operations.length) : { data: plain(row), error: null }; },
        update() { throw new Error('raw mutation forbidden'); }, delete() { throw new Error('raw deletion forbidden'); } };
      return query;
    },
    rpc() { throw new Error('legacy RPC forbidden'); },
  };
  const timers = new Map(); let timerId = 0;
  const window = {
    NARDU_ENV: { supabaseAnonKey: 'anon.test.jwt', fairDiceUrl: 'https://dice.example.test/fair-dice/v1', fairDicePublicKey: PUBLIC_KEY },
    NarduSupabase: { configured: () => true, client: async () => client }, NarduFairDice: FairDice,
    NarduApp: { getUser: () => ({ guest, id: 'player' }), guestRequestHeaders: () => guest
      ? { 'X-Guest-Id': 'guest-fixture', 'X-Guest-Proof': 'proof-fixture' } : {} },
    localStorage: { getItem(key) { order.push('storage-read'); if (storageError) throw new Error('storage disabled'); return storage.get(key) || null; },
      setItem(key, value) { order.push('storage-write'); if (storageError) throw new Error('storage disabled'); storage.set(key, value); } },
    crypto: cryptoMissing ? undefined : { getRandomValues(bytes) { order.push('entropy'); entropy.push(bytes.length); bytes.fill(0x42); return bytes; } },
    performance: { now: () => 0 },
    setTimeout(fn, ms) { if ([40, 80, 130, 300, 1000, 3000].includes(ms)) return queueMicrotask(fn); const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); },
  };
  const math = Object.create(Math); math.random = () => { throw new Error('Math.random forbidden'); };
  const context = { window, URL, AbortController, Error, Map, Set, TextEncoder, Uint8Array, Promise, Math: math,
    fetch: async (url, options) => {
      const body = JSON.parse(options.body), route = url.split('/').at(-1); requests.push({ route, body, options, url }); order.push(route);
      const interrupted = interrupt?.(route, body, requests.length);
      if (interrupted) return interrupted;
      let result, status = 200;
      if (route === 'reserve') result = { status: 'pending', receipt: plain(receipt), clientSeed: acceptedSeed };
      else if (route === 'challenge') {
        if (challengeError) { result = { code: 'FAIR_DICE_UNAVAILABLE' }; status = 503; }
        else result = { status: 'ready', proof: await proof(body.clientSeed) };
      } else if (route === 'state') result = { version: body.version + 1 };
      else throw new Error('unexpected route ' + route);
      return { ok: status === 200, status, json: async () => plain(result) };
    } };
  vm.createContext(context); vm.runInContext(SOURCE, context, { filename: 'rooms-client.js' });
  return { rooms: window.NarduRooms, window, requests, entropy, order, storage, receipt, operations, row, timers };
}

for (const variant of ['long', 'short']) for (const guest of [false, true]) {
  test(`system ${variant} ${guest ? 'guest' : 'registered'} receives receipt before fresh CSPRNG challenge and persists before send`, async () => {
    const client = load({ variant, guest });
    const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
    assert.equal(proof.protocol, 'system-csprng-v1');
    assert.equal(proof.commitReveal.clientSeed, CLIENT_SEED);
    assert.deepEqual(client.entropy, [32]);
    assert.ok(client.order.indexOf('reserve') < client.order.indexOf('entropy'));
    assert.ok(client.order.indexOf('storage-write') < client.order.indexOf('challenge'));
    assert.deepEqual(client.requests.map(item => item.route), ['reserve', 'challenge']);
    for (const { options } of client.requests) {
      assert.equal(options.method, 'POST');
      assert.equal(options.cache, 'default');
      assert.equal(options.credentials, 'omit');
    }
    assert.equal(client.requests[1].body.requestHash, client.receipt.requestHash);
    assert.equal(client.requests[1].options.headers.Authorization, `Bearer ${guest ? 'anon.test.jwt' : 'registered.test.jwt'}`);
    const saved = JSON.parse([...client.storage.values()][0]);
    assert.equal(saved.commitment, client.receipt.request.commitment);
    assert.equal(saved.clientSeed, CLIENT_SEED);
    assert.equal(Object.hasOwn(saved, 'serverSeed'), false);
    assert.equal((await FairDice.verifyProof(proof, { publicKey: PUBLIC_KEY, context: client.receipt.request, clientSeed: CLIENT_SEED })).commitmentVerified, true);
  });
}

test('same browser retry after uncertain challenge and reload uses the identical stored challenge', async () => {
  const storage = new Map();
  const failed = load({ storage, challengeError: true });
  await assert.rejects(failed.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
  assert.deepEqual(failed.entropy, [32]);
  const resumed = load({ storage });
  const proof = await resumed.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.deepEqual(resumed.entropy, []);
  assert.equal(proof.commitReveal.clientSeed, failed.requests[1].body.clientSeed);
});

test('reconnect to another tab accepted challenge recovers it without generating new entropy or claiming ownership', async () => {
  const seed = '56'.repeat(32);
  const client = load({ acceptedSeed: seed });
  const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.equal(proof.commitReveal.clientSeed, seed);
  assert.deepEqual(client.entropy, []);
  assert.equal(JSON.parse([...client.storage.values()][0]).ownContribution, false);
  const resumed = load({ acceptedSeed: seed, storage: client.storage });
  await resumed.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.equal(JSON.parse([...client.storage.values()][0]).ownContribution, false);
});

test('retry cannot replace an independently stored challenge with another accepted seed', async () => {
  const storage = new Map();
  const failed = load({ storage, challengeError: true });
  await assert.rejects(failed.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
  const before = [...storage.entries()];
  const resumed = load({ storage, acceptedSeed: '56'.repeat(32) });
  await assert.rejects(resumed.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }), /не совпадает/);
  assert.deepEqual([...storage.entries()], before);
  assert.deepEqual(resumed.entropy, []);
  assert.deepEqual(resumed.requests.map(item => item.route), ['reserve']);
});

test('wrong epoch or invalid receipt fails before browser entropy, storage or challenge', async () => {
  for (const mutate of [receipt => { receipt.receiptSignature = '00'.repeat(64); },
    receipt => { receipt.request.gameId = '33333333-3333-4333-8333-333333333333'; }]) {
    const receipt = receiptFixture(); mutate(receipt);
    const client = load({ receipt });
    await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
    assert.deepEqual(client.entropy, []); assert.equal(client.storage.size, 0);
    assert.deepEqual(client.requests.map(item => item.route), ['reserve']);
  }
});

test('absence of browser CSPRNG or storage fails closed without server fallback', async () => {
  for (const options of [{ cryptoMissing: true }, { storageError: true }]) {
    const client = load(options);
    await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
    assert.deepEqual(client.requests.map(item => item.route), ['reserve']); assert.deepEqual(client.entropy, []);
  }
});

test('a stored reservation cannot be replaced, and stored input is bounded before parsing', async () => {
  const receipt = receiptFixture();
  for (const saved of [JSON.stringify({ requestId: receipt.request.id, requestHash: '00'.repeat(32),
    commitment: receipt.request.commitment, clientSeed: CLIENT_SEED }), 'x'.repeat(5000)]) {
    const client = load({ receipt, storage: new Map([['narduh-system-dice-current:' + CODE, saved]]) });
    await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
    assert.deepEqual(client.entropy, []); assert.equal(client.requests.length, 1);
  }
});

test('proof client contribution, context, signature, protocol and dice cannot be replaced', async () => {
  for (const mutateProof of [proof => { proof.commitReveal.clientSeed = '57'.repeat(32); return proof; },
    proof => { proof.dice[0] = proof.dice[0] % 6 + 1; return proof; },
    proof => { proof.protocol = 'drand-quicknet-v1'; return proof; },
    proof => { proof.request.id = '33333333-3333-4333-8333-333333333333'; return proof; },
    proof => { proof.receiptSignature = '00'.repeat(64); return proof; }]) {
    const client = load({ mutateProof });
    await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
    assert.deepEqual(client.requests.map(item => item.route), ['reserve', 'challenge']);
  }
});

test('invalid accepted seeds, unknown room protocols and downgraded system reservations never poll legacy', async () => {
  for (const options of [{ acceptedSeed: 'invalid' }, { protocol: 'unknown-v1' },
    { protocol: 'drand-quicknet-v1' }]) {
    const client = load(options);
    await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
    assert.equal(client.requests.some(item => item.route === 'result'), false);
    assert.deepEqual(client.entropy, []);
  }
});

test('missing v37 protocol column preserves protected v36 policy, not legacy RNG', async () => {
  const client = load({ readImpl: (operation, index) => index === 1
    ? { data: null, error: { code: '42703', message: 'column fair_dice_protocol does not exist' } }
    : { data: { id: 'room-1', status: 'joined', game_version: 7, game_state: { variant: 'long' },
      fair_dice_required: true, fair_dice_game_id: GAME_ID }, error: null } });
  assert.deepEqual(plain(await client.rooms.fairDicePolicy(CODE)), { required: true, gameId: GAME_ID });
  assert.equal(client.operations.length, 2);
  assert.match(client.operations[1].columns, /fair_dice_required,fair_dice_game_id$/);
});

test('new nonce replaces only current protocol witness after receiving a new immutable receipt', async () => {
  const storage = new Map();
  const first = load({ storage });
  await first.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  const second = load({ storage, receipt: receiptFixture({ nonce: 2 }) });
  const proof = await second.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.equal(proof.request.nonce, 2); assert.deepEqual(second.entropy, [32]);
  assert.equal(storage.size, 1);
});

test('a late successful reservation cannot overwrite a rematch witness or send an old challenge', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const client = load({ interrupt: route => route === 'reserve' ? pending : undefined });
  const oldRoll = client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(client.requests.map(item => item.route), ['reserve']);

  // The rematch reuses its room code and storage key but has a new game id.
  client.row.fair_dice_game_id = '33333333-3333-4333-8333-333333333333';
  const next = await client.rooms.fairDicePolicy(CODE, { refresh: true });
  assert.equal(next.gameId, client.row.fair_dice_game_id);
  const key = 'narduh-system-dice-current:' + CODE;
  const witness = JSON.stringify({ requestId: receiptFixture({ nonce: 2 }).request.id,
    requestHash: 'cd'.repeat(32), commitment: 'de'.repeat(32), clientSeed: 'ab'.repeat(32), ownContribution: true });
  client.storage.set(key, witness);
  release({ ok: true, status: 200, json: async () => ({ status: 'pending', receipt: plain(client.receipt) }) });
  await assert.rejects(oldRoll, { status: 409 });
  assert.equal(client.storage.get(key), witness);
  assert.deepEqual(client.requests.map(item => item.route), ['reserve']);
  assert.deepEqual(client.entropy, []);
});

test('first short turn recovers a transient reserve failure without changing the roll or requesting extra entropy', async () => {
  const client = load({ variant: 'short', interrupt(route, body, index) {
    if (index === 1) throw new TypeError('Failed to fetch');
    if (index === 2) return { status: 503, ok: false, json: async () => ({ code: 'FAIR_DICE_STORE_ERROR' }) };
  } });
  const delays = [];
  const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' },
    { waitForRetry: async delay => { delays.push(delay); return true; } });
  assert.deepEqual(delays, [300, 1000]);
  assert.equal(proof.request.id, client.receipt.request.id);
  assert.deepEqual(client.requests.map(x => x.route), ['reserve', 'reserve', 'reserve', 'challenge']);
  assert.equal(new Set(client.requests.slice(0, 3).map(x => x.options.body)).size, 1);
  assert.deepEqual(client.entropy, [32]);
});

test('retrying a lost challenge response reuses the original request id, hash and contribution', async () => {
  const client = load({ interrupt(route, body, index) {
    if (index === 2) return { status: 504, ok: false, json: async () => { throw new SyntaxError('gateway timeout'); } };
  } });
  const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.deepEqual(client.requests.map(x => x.route), ['reserve', 'challenge', 'challenge']);
  assert.equal(client.requests[1].options.body, client.requests[2].options.body);
  assert.equal(proof.commitReveal.clientSeed, client.requests[1].body.clientSeed);
  assert.equal(proof.request.id, client.receipt.request.id);
  assert.deepEqual(client.entropy, [32]);
});

test('a transient checkpoint failure resends the same versioned snapshot', async () => {
  const client = load({ interrupt(route, body, index) {
    if (index === 1) return { status: 502, ok: false, json: async () => ({}) };
  } });
  const result = await client.rooms.putGameState(CODE, client.row.game_state, 7);
  assert.equal(result.version, 8);
  assert.deepEqual(client.requests.map(x => x.route), ['state', 'state']);
  assert.ok(client.requests.every(({ options }) => options.method === 'POST' && options.cache === 'default'));
  assert.equal(client.requests[0].options.body, client.requests[1].options.body);
});

test('recovery stops on a stale game, permanent rejection or failed proof checks', async () => {
  for (const [status, code] of [[503, 'FAIR_DICE_UNAVAILABLE'], [503, 'INVALID_CLIENT_SEED'],
    [403, 'FORBIDDEN'], [422, 'FAIR_DICE_MISMATCH'], [409, 'REQUEST_CONTEXT_MISMATCH']]) {
    const client = load({ interrupt: () => ({ status, ok: false, json: async () => ({ code }) }) });
    let waits = 0;
    await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' },
      { waitForRetry: async () => { waits++; return false; } }), { status, code });
    assert.equal(waits, code === 'FAIR_DICE_UNAVAILABLE' ? 1 : 0);
    assert.equal(client.requests.length, 1);
    assert.deepEqual(client.entropy, []);
  }
});

test('timeout retries a reserved roll, but caller cancellation never does', async () => {
  for (const cancel of [false, true]) {
    const caller = new AbortController();
    const client = load({ interrupt(route, body, index) {
      if (index !== 2) return;
      const signal = client.requests.at(-1).options.signal;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        if (cancel) caller.abort();
        else [...client.timers.values()].find(timer => timer.ms === 600).fn();
      });
    } });
    const roll = client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }, { signal: caller.signal });
    if (cancel) {
      await assert.rejects(roll, { name: 'AbortError' });
      assert.equal(client.requests.length, 2);
    } else {
      assert.equal((await roll).request.id, client.receipt.request.id);
      assert.equal(client.requests.length, 3);
      assert.equal(client.requests[1].options.body, client.requests[2].options.body);
    }
    assert.equal(client.timers.size, 0);
    assert.deepEqual(client.entropy, [32]);
  }
});

test('a sustained rate limit backs off and stops when the controller cancels recovery', async () => {
  const client = load({ interrupt: () => ({ status: 429, ok: false, json: async () => ({ code: 'RATE_LIMITED' }) }) });
  const delays = [];
  await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' },
    { waitForRetry: async delay => { delays.push(delay); return delays.length < 5; } }), { status: 429 });
  assert.deepEqual(delays, [300, 1000, 3000, 15000, 15000]);
  assert.equal(client.requests.length, 5);
  assert.deepEqual(client.entropy, []);
});

function journalClient(interrupt) {
  const client = load({ variant: 'short', interrupt(route, body, index) {
    const special = interrupt?.(route, body, index);
    if (special) return special;
    return { status: 200, ok: true, json: async () => ({ ok: true, version: body.version + 1,
      gameId: GAME_ID, historyDelta: true, protocol: 'system-csprng-v1', variant: 'short' }) };
  } });
  Object.assign(client.row.game_state, { mode: 'bot', history: [{ opening: true, sha256Input: 'long'.repeat(5000) }] });
  return client;
}

test('only an acknowledged identical bot journal is elided and the live history is never modified', async () => {
  const c = journalClient();
  const state = c.row.game_state;
  await c.rooms.putGameState(CODE, state, 7);
  const event = { from: 6, to: 5, die: 1 };
  state.history.unshift(event);
  await c.rooms.putGameState(CODE, state, 8);
  assert.deepEqual(c.requests[1].body.historyBase, { gameId: GAME_ID, length: 1 });
  assert.deepEqual(c.requests[1].body.state.history, [event]);
  assert.ok(c.requests[1].options.body.length < c.requests[0].options.body.length / 10);
  assert.equal(state.history.length, 2);
  state.history.at(-1).sha256Input = 'changed';
  await c.rooms.putGameState(CODE, state, 9);
  assert.deepEqual(c.requests[2].body.state.history, state.history);
  assert.equal(c.requests[2].body.historyBase, undefined);
  await c.rooms.putGameState(CODE, state, 12);
  assert.equal(c.requests[3].body.historyBase, undefined);
  await c.rooms.getGameState(CODE);
  await c.rooms.putGameState(CODE, state, 13);
  assert.equal(c.requests[4].body.historyBase, undefined);
});

test('retry a lost delta ACK byte-for-byte, fall back to full only for an older service rejecting the new field', async () => {
  const c = journalClient((route, body, index) => {
    if (index === 2) throw new TypeError('lost');
    if (index === 4) return { status: 400, ok: false, json: async () => ({ code: 'INVALID_FIELDS' }) };
  });
  const state = c.row.game_state;
  await c.rooms.putGameState(CODE, state, 7);
  state.history.unshift({ roll: '4:5' });
  await c.rooms.putGameState(CODE, state, 8);
  assert.ok(c.requests[1].body.historyBase);
  assert.equal(c.requests[1].options.body, c.requests[2].options.body);
  await c.rooms.putGameState(CODE, state, 9);
  assert.deepEqual(c.requests[3].body.state.history, []);
  assert.equal(c.requests[4].body.historyBase, undefined);
  assert.deepEqual(c.requests[4].body.state.history, state.history);
});

test('a stuck fetch, stalled JSON reader and stalled session are bounded even when they ignore abort', async () => {
  const never = new Promise(() => {});
  const client = load({ interrupt(route, body, index) {
    if (index === 1) return never;
    if (index === 2) return { status: 200, ok: true, json: () => never };
  } });
  const api = await client.window.NarduSupabase.client();
  const getSession = api.auth.getSession;
  api.auth.getSession = () => { api.auth.getSession = getSession; return never; };
  const roll = client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  for (const ms of [600, 700, 850]) {
    await new Promise(resolve => setImmediate(resolve));
    const [timer] = client.timers.values();
    assert.equal(timer.ms, ms);
    timer.fn();
  }
  assert.equal((await roll).request.id, client.receipt.request.id);
  assert.deepEqual(client.entropy, [32]);
  assert.deepEqual(client.requests.map(r => r.route), ['reserve', 'reserve', 'reserve', 'challenge']);
  assert.equal(client.timers.size, 0);
});

for (const color of ['white', 'dark']) {
  test('lost replies recover serially with immutable bytes, one contribution and a bounded fast retry window for ' + color, async () => {
    const records = [], server = [], timeouts = [], pauses = [];
    const counts = { state: 0, reserve: 0, challenge: 0 };
    const receipt = receiptFixture({ variant: 'short', color });
    const client = load({ variant: 'short', receipt, interrupt(route, body) {
      assert.equal(client.timers.size, 1, 'one in-flight attempt');
      const [timer] = client.timers.values();
      timeouts.push(timer.ms);
      if (++counts[route] <= 3) {
        timer.fn();
        return new Promise(() => {});
      }
      if (route === 'state') return { status: 200, ok: true,
        headers: { get: key => key === 'server-timing' ? 'commit;dur=14.2' : null },
        json: async () => ({
        version: body.version + 1, gameId: GAME_ID, protocol: 'system-csprng-v1', variant: 'short',
      }) };
    } });
    client.window.NarduRollTiming = {
      record(code, operation, start, meta) { records.push({ code, operation, start, ...meta }); },
      server(...args) { if (args.at(-1)) server.push(args); },
    };
    const opts = { waitForRetry: async delay => { pauses.push(delay); return true; } };
    await client.rooms.putGameState(CODE, client.row.game_state, 7, opts);
    assert.deepEqual(client.entropy, []);
    const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color }, opts);
    assert.deepEqual(counts, { state: 4, reserve: 4, challenge: 4 });
    assert.deepEqual(timeouts, Array(3).fill([600, 700, 850, 12000]).flat());
    assert.deepEqual(pauses, Array(3).fill([40, 80, 130]).flat());
    assert.equal(proof.request.id, receipt.request.id);
    assert.deepEqual(client.entropy, [32]);
    assert.equal(client.timers.size, 0);
    for (const route of Object.keys(counts)) {
      const sent = client.requests.filter(r => r.route === route);
      assert.equal(new Set(sent.map(r => r.options.body)).size, 1);
      assert.ok(sent.slice(0, 3).every(r => r.options.signal.aborted));
      assert.deepEqual(records.filter(r => r.operation === route).map(r => [r.attempt, r.outcome]),
        [[1, 'timeout'], [2, 'timeout'], [3, 'timeout'], [4, 'ok']]);
      assert.equal(records.filter(r => r.operation === route + '.retry').length, 3);
      assert.equal(records.filter(r => r.operation === route + '.session' && r.outcome === 'reused').length, 3);
      assert.equal(records.filter(r => r.operation === route + '.http' && r.outcome === 'timeout').length, 3);
      assert.equal(records.filter(r => r.operation === route + '.json' && r.status === 200).length, 1);
    }
    assert.deepEqual(server, [[CODE, 'state', 4, 'commit;dur=14.2']]);
    assert.deepEqual(records.filter(r => r.operation.startsWith('dice.')).map(r => [r.operation, r.outcome]), [
      ['dice.context', 'reused'], ['dice.receipt', 'ok'], ['dice.entropy', 'ok'], ['dice.witness', 'ok'], ['dice.verify', 'ok'],
    ]);
    for (const privateValue of [CLIENT_SEED, SEED, receipt.request.id, 'Bearer', receipt.requestHash]) {
      assert.ok(!JSON.stringify(records).includes(privateValue));
    }
  });
}

test('a slow successful response scales the next deadline, even when timing storage is unavailable', async () => {
  let elapsed = 0;
  const deadlines = [];
  const client = load({ interrupt(route, body) {
    deadlines.push([...client.timers.values()][0].ms);
    elapsed += 510;
    if (route === 'state') return { status: 200, ok: true, headers: { get: () => 'save;dur=12' }, json: async () => ({
      version: body.version + 1,
    }) };
  } });
  client.window.performance.now = () => elapsed;
  client.window.NarduRollTiming = {
    record() { throw new Error('Storage disabled'); },
    server() { throw new Error('Storage disabled'); },
  };
  await client.rooms.putGameState(CODE, client.row.game_state, 7);
  const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.equal(proof.request.id, client.receipt.request.id);
  assert.deepEqual(deadlines, [600, 1120, 1120]);
  assert.deepEqual(client.entropy, [32]);
});

test('timings report a failed verification without retrying a different proof', async () => {
  const client = load({ mutateProof(proof) { proof.dice[0] = proof.dice[0] % 6 + 1; return proof; } });
  const records = [];
  client.window.NarduRollTiming = { record(code, operation, start, meta) { records.push([operation, meta.outcome]); } };
  await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }));
  assert.deepEqual(records.at(-1), ['dice.verify', 'error']);
  assert.deepEqual(client.requests.map(r => r.route), ['reserve', 'challenge']);
});

function preparedClient({ color = 'white', response, mutate, clientSeed = null } = {}) {
  const receipt = receiptFixture({ variant: 'short', color });
  const client = load({ variant: 'short', receipt, interrupt(route, body, index) {
    if (route !== 'state') return;
    const special = response?.(body, index);
    if (special) return special;
    const prepared = { receipt: plain(receipt), clientSeed };
    mutate?.(prepared);
    return { status: 200, ok: true, json: async () => ({
      version: body.version + 1, ok: true, gameId: GAME_ID, protocol: 'system-csprng-v1',
      historyDelta: true, variant: 'short', ...(body.reserveRoll ? { prepared } : {}),
    }) };
  } });
  Object.assign(client.row.game_state, { mode: 'bot', turn: color, history: [{ opening: true }] });
  return client;
}

for (const color of ['white', 'dark']) {
  test('a bot checkpoint can reserve one signed ' + color + ' throw, with no second /reserve after a lost reply', async () => {
    const client = preparedClient({ color, response(body, index) {
      if (index === 2) throw new TypeError('lost ACK');
    } });
    const records = [];
    client.window.NarduRollTiming = { record(code, operation, start, meta) { records.push([operation, meta.outcome]); } };
    const state = client.row.game_state;
    await client.rooms.putGameState(CODE, state, 7);
    state.history.unshift({ from: 6, to: 5, die: 1 });
    await client.rooms.putGameState(CODE, state, 8, { reserveRoll: true });
    assert.equal(client.requests[0].body.reserveRoll, undefined);
    assert.equal(client.requests[1].body.reserveRoll, true);
    assert.ok(client.requests[1].body.historyBase);
    assert.equal(client.requests[1].options.body, client.requests[2].options.body);
    assert.deepEqual(client.entropy, []);
    const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color });
    assert.equal(proof.request.id, client.receipt.request.id);
    assert.deepEqual(client.requests.map(r => r.route), ['state', 'state', 'state', 'challenge']);
    assert.deepEqual(client.entropy, [32]);
    assert.deepEqual(records.filter(([name]) => name.startsWith('dice.')), [
      ['dice.context', 'reused'], ['dice.prepared', 'reused'], ['dice.receipt', 'ok'],
      ['dice.entropy', 'ok'], ['dice.witness', 'ok'], ['dice.verify', 'ok'],
    ]);
    await client.rooms.requestFairDice(CODE, { label: 'roll', color });
    assert.deepEqual(client.requests.slice(-2).map(r => r.route), ['reserve', 'challenge']);
    assert.deepEqual(client.entropy, [32]);
  });
}

test('a malformed, wrong-color or stale prepared receipt cannot trigger entropy, fallback or challenge', async () => {
  for (const [mutate, isCurrent] of [
    [p => { delete p.receipt; }],
    [p => { p.receipt.receiptSignature = '00'.repeat(64); }],
    [p => { p.receipt = receiptFixture({ variant: 'short', color: 'dark' }); }],
    [undefined, () => false],
  ]) {
    const client = preparedClient({ mutate });
    await client.rooms.putGameState(CODE, client.row.game_state, 7, { reserveRoll: true });
    await assert.rejects(client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' }, { isCurrent }));
    assert.deepEqual(client.entropy, []);
    assert.deepEqual(client.requests.map(r => r.route), ['state']);
  }
});

test('a previously accepted seed returned by the checkpoint is reused without a new contribution', async () => {
  const client = preparedClient({ clientSeed: '56'.repeat(32) });
  await client.rooms.putGameState(CODE, client.row.game_state, 7, { reserveRoll: true });
  const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.equal(proof.commitReveal.clientSeed, '56'.repeat(32));
  assert.deepEqual(client.entropy, []);
  assert.deepEqual(client.requests.map(r => r.route), ['state', 'challenge']);
});

test('only an explicit INVALID_FIELDS permits falling back from reservation to a full checkpoint and /reserve', async () => {
  const client = preparedClient({ response(body) {
    if (body.reserveRoll) return { status: 400, ok: false, json: async () => ({ code: 'INVALID_FIELDS' }) };
  } });
  await client.rooms.putGameState(CODE, client.row.game_state, 7, { reserveRoll: true });
  assert.equal(client.requests[0].body.reserveRoll, true);
  assert.equal(client.requests[1].body.reserveRoll, undefined);
  await client.rooms.requestFairDice(CODE, { label: 'roll', color: 'white' });
  assert.deepEqual(client.requests.map(r => r.route), ['state', 'state', 'reserve', 'challenge']);
});

test('opening, non-roll and peer game checkpoints never pre-reserve', async () => {
  for (const [mode, phase] of [['bot', 'opening'], ['bot', 'move'], ['remote', 'roll']]) {
    const client = preparedClient();
    const state = { ...client.row.game_state, mode, phase };
    await client.rooms.putGameState(CODE, state, 7, { reserveRoll: true });
    assert.equal(client.requests[0].body.reserveRoll, undefined);
  }
});

const primary = 'https://api.201-51-7-193.sslip.io/fair-dice/v1';
const alternate = 'https://api.201-51-7-193.2a03-6f00-a--ae1e.sslip.io/fair-dice/v1';
const productionKey = 'e644c8245a4aa58f0de567a0dca8a5e1c77e816968b375110aafa7562f088322';
function configureRoute(client, fairDiceUrl = primary, fairDicePublicKey = productionKey) {
  Object.assign(client.window.NARDU_ENV, { fairDiceUrl, fairDicePublicKey, adminApiUrl: 'https://unrelated.example.test/' });
}

for (const guest of [true, false]) {
  test('lost state ACK uses the fixed second route with identical bytes, then resets, guest=' + guest, async () => {
    const client = load({ guest, interrupt(route, body, count) {
      if (count === 1) throw new TypeError('connection closed');
      if (count === 2) {
        const [timeout] = client.timers.values();
        timeout.fn();
        return new Promise(() => {});
      }
    } });
    configureRoute(client);
    const records = [];
    client.window.NarduRollTiming = { record(code, operation, start, meta) { records.push({ operation, ...meta }); } };
    for (const version of [7, 8]) await client.rooms.putGameState(CODE, client.row.game_state, version);
    assert.deepEqual(client.requests.map(r => r.url), [primary, alternate, primary, primary].map(u => u + '/state'));
    const attempts = client.requests.slice(0, 3).map(r => r.options);
    assert.equal(new Set(attempts.map(r => r.body)).size, 1);
    assert.equal(new Set(attempts.map(r => r.headers)).size, 1);
    assert.ok(attempts.every(r => r.redirect === 'error' && r.credentials === 'omit'));
    assert.equal(records.find(s => s.operation === 'state.alternate').attempt, 2);
    assert.equal(client.entropy.length, 0);
  });
}

test('a session on the verified dual-stack origin starts there and keeps the identical retry on the portal', async () => {
  const client = load({ interrupt(route, body, count) {
    if (count === 1) throw new TypeError('connection closed');
  } });
  configureRoute(client);
  client.window.NarduSupabase.config = () => ({ url: new URL(alternate).origin });
  for (const version of [7, 8]) await client.rooms.putGameState(CODE, client.row.game_state, version);
  assert.deepEqual(client.requests.map(r => r.url), [alternate, primary, alternate].map(u => u + '/state'));
  assert.equal(client.requests[0].options.body, client.requests[1].options.body);
  assert.equal(client.entropy.length, 0);
});

test('retries stay on the original route for custom hosts, keys, HTTP failures and session errors', async () => {
  for (const reason of ['host', 'key', '503', 'session']) {
    const client = load({ interrupt(route, body, count) {
      if (count !== 1 || reason === 'session') return;
      if (reason === '503') return { status: 503, ok: false, json: async () => ({ code: 'FAIR_DICE_UNAVAILABLE' }) };
      throw new TypeError('disconnected');
    } });
    const base = reason === 'host' ? 'https://dice.example.test/fair-dice/v1' : primary;
    configureRoute(client, base, reason === 'key' ? PUBLIC_KEY : productionKey);
    if (reason === 'session') {
      const api = await client.window.NarduSupabase.client();
      const session = api.auth.getSession;
      api.auth.getSession = async () => { api.auth.getSession = session; throw new TypeError('session failed'); };
    }
    await client.rooms.putGameState(CODE, client.row.game_state, 7);
    assert.deepEqual(client.requests.map(r => r.url), Array(reason === 'session' ? 1 : 2).fill(base + '/state'));
  }
});

for (const color of ['white', 'dark']) {
  test('a recovered checkpoint keeps its route for the same challenge and proof only, ' + color, async () => {
    const client = preparedClient({ color, response(body, index) {
      if (index === 1) throw new TypeError('lost checkpoint response');
    } });
    configureRoute(client);
    // Keep the test key in the actual signature checks. Only the URL routing
    // guard in the test sees the production configuration.
    const real = client.window.NarduFairDice;
    client.window.NarduFairDice = { ...real,
      verifyReservation: (receipt, pin, context) => {
        assert.equal(pin, productionKey);
        return real.verifyReservation(receipt, PUBLIC_KEY, context);
      },
      verifyProof: (proof, options) => {
        assert.equal(options.publicKey, productionKey);
        return real.verifyProof(proof, { ...options, publicKey: PUBLIC_KEY });
      },
    };
    const state = client.row.game_state;
    await client.rooms.putGameState(CODE, state, 7, { reserveRoll: true });
    const proof = await client.rooms.requestFairDice(CODE, { label: 'roll', color });
    state.phase = 'move';
    state.history.unshift({ roll: proof.dice.join(':'), color, fairDiceProof: proof });
    await client.rooms.putGameState(CODE, state, 8);
    state.phase = 'roll';
    await client.rooms.putGameState(CODE, state, 9, { reserveRoll: true });
    assert.deepEqual(client.requests.map(r => r.url), [primary + '/state', alternate + '/state',
      alternate + '/challenge', alternate + '/state', primary + '/state']);
    assert.equal(client.requests[0].options.body, client.requests[1].options.body);
    assert.deepEqual(client.entropy, [32]);
  });
}
