const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../rooms-client.js'), 'utf8');
const code = 'TEST-ROOM';

function load({ client, fetch } = {}) {
  const window = {
    NarduSupabase: { configured: () => Boolean(client), client: async () => client },
    NarduApp: { guestRequestHeaders: () => ({ 'X-Guest-Id': 'guest', 'X-Guest-Proof': 'proof' }) },
  };
  vm.runInNewContext(source, { window, fetch, AbortController });
  return window.NarduRooms;
}

function supabase(...responses) {
  const projections = [], rematchRequests = [];
  const client = {
    from(table) {
      assert.equal(table, 'rooms');
      return {
        select(columns) { projections.push(columns); return this; },
        eq(key, value) { assert.equal(key, 'code'); assert.equal(value, code); return this; },
        neq(key, value) { assert.equal(key, 'status'); assert.equal(value, 'closed'); return this; },
        maybeSingle() {
          assert.ok(responses.length, 'unexpected extra Supabase request');
          return responses.shift();
        },
      };
    },
    rpc(name, payload) {
      rematchRequests.push({ name, ...payload });
      return { data: { startedAt: payload.p_started_at, available: false } };
    },
  };
  return { rooms: load({ client }), projections, rematchRequests };
}

function row(version, gameId = 'current', state) {
  return { data: { id: 'room-1', variant: 'short', game_version: version, status: 'joined',
    fair_dice_required: true, fair_dice_game_id: gameId, fair_dice_protocol: 'system',
    ...(state ? { game_state: state } : {}) } };
}

test('idle poll reads just the visible room metadata and keeps fair dice enabled', async () => {
  const { rooms, projections, rematchRequests } = supabase(row(7));
  const result = await rooms.getGameState(code, { knownVersion: 7 });
  assert.equal(projections.length, 1);
  assert.doesNotMatch(projections[0], /game_state/);
  assert.equal(result.unchanged, true);
  assert.equal(result.state, null);
  assert.equal(result.version, 7);
  assert.equal(result.fairDice.required, true);
  assert.equal(result.fairDice.gameId, 'current');
  assert.equal(rematchRequests.length, 0);
});

test('if a move arrives between reads, the full snapshot supplies both version and dice policy', async () => {
  const board = { mode: 'remote', phase: 'move', cube: { pending: 'white' } };
  const { rooms, projections } = supabase(row(8), row(9, 'new', board));
  const result = await rooms.getGameState(code, { knownVersion: 7 });
  assert.deepEqual(projections.map(fields => fields.includes('game_state')), [false, true]);
  assert.equal(result.version, 9);
  assert.equal(result.state, board);
  assert.equal(result.fairDice.gameId, 'new');
  assert.equal(result.unchanged, undefined);
});

test('rematch status still updates when the board is unchanged', async () => {
  const { rooms, rematchRequests } = supabase(row(8));
  const result = await rooms.getGameState(code, { knownVersion: 8, rematchStartedAt: 123 });
  assert.equal(result.rematchControl.available, false);
  assert.equal(result.state, null);
  assert.equal(rematchRequests[0].name, 'room_rematch_action');
  assert.equal(rematchRequests[0].p_action, 'status');
  assert.equal(rematchRequests[0].p_started_at, 123);
});

test('first read, recovery and invalid versions fetch the complete board directly', async () => {
  for (const knownVersion of [0, undefined, -1, 1.5, '7']) {
    const { rooms, projections } = supabase(row(7, 'current', { phase: 'roll' }));
    assert.equal((await rooms.getGameState(code, { knownVersion })).state.phase, 'roll');
    assert.equal(projections.length, 1);
    assert.match(projections[0], /game_state/);
  }
});

test('a missing room, auth failure and abort cannot be reported as an idle board', async () => {
  for (const replies of [[{ data: null }], [row(8), { data: null }]]) {
    const { rooms } = supabase(...replies);
    await assert.rejects(rooms.getGameState(code, { knownVersion: 7 }), { status: 404 });
  }
  const denied = supabase({ error: { status: 401, message: 'expired', code: 'PGRST301' } });
  await assert.rejects(denied.rooms.getGameState(code, { knownVersion: 7 }), { status: 401 });
  const { rooms } = supabase(row(8), new Promise(() => {}));
  const controller = new AbortController();
  const pending = rooms.getGameState(code, { knownVersion: 7, signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('local HTTP client keeps guest credentials and accepts a full response from an older server', async () => {
  const urls = [];
  const rooms = load({ fetch: async (url, opts) => {
    urls.push(url);
    assert.equal(opts.headers['X-Guest-Proof'], 'proof');
    assert.equal(opts.credentials, 'omit');
    return { ok: true, json: async () => ({ state: { phase: 'move' }, version: 7 }) };
  } });
  const result = await rooms.getGameState(code, { knownVersion: 7 });
  assert.equal(result.state.phase, 'move');
  await rooms.getGameState(code);
  assert.deepEqual(urls, ['/api/rooms/TEST-ROOM/game?knownVersion=7', '/api/rooms/TEST-ROOM/game']);
});

test('HTTP game endpoint sends full snapshots on demand and validates access before conditional replies', async () => {
  // Exercise the real route with in-memory rooms, without opening a listening port.
  const path = require.resolve('../server.js');
  const fromServer = require('node:module').createRequire(path);
  const api = vm.runInNewContext(fs.readFileSync(path, 'utf8') + '\n;({rooms, handleApi, guestIdentityFromProof})', {
    process: { env: {} }, __dirname: require('node:path').dirname(path), Buffer,
    require(name) {
      if (name === 'http') return { createServer: () => ({ listen() {} }) };
      if (name === 'fs') return { existsSync: () => false };
      return fromServer(name);
    },
  });
  const proof = 'gproof:' + 'ce'.repeat(32);
  const hostUserId = api.guestIdentityFromProof(proof);
  const room = { code, status: 'joined', hostUserId, gameVersion: 7,
    gameState: { phase: 'move', startedAt: 123, history: [{ roll: [2, 6] }] } };
  api.rooms.push(room);
  async function get(suffix = '') {
    const url = new URL('http://localhost/api/rooms/TEST-ROOM/game' + suffix);
    const headers = { 'x-guest-id': hostUserId, 'x-guest-proof': proof };
    const result = {};
    await api.handleApi({ method: 'GET', headers }, {
      writeHead(status, headers) { result.status = status; result.cache = headers['Cache-Control']; },
      end(text) { result.body = JSON.parse(text); },
    }, url);
    return result;
  }

  assert.deepEqual((await get()).body, { state: room.gameState, version: 7 });
  assert.deepEqual((await get('?knownVersion=6')).body.state, room.gameState);
  const idle = await get('?knownVersion=7');
  assert.equal(idle.cache, 'no-store');
  assert.deepEqual(idle.body, { state: null, version: 7, unchanged: true });
  room.gameState = { phase: 'over', winner: 'white', startedAt: 123 };
  room.gameVersion++;
  room.leftPlayers = { dark: true };
  assert.equal((await get('?knownVersion=8')).body.rematchControl.available, false);
  room.opponent = 'bot';
  assert.equal((await get('?knownVersion=8')).status, 403);
});
