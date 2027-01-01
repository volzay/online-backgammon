'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const Cube = require('../doubling-cube');
const { rules } = require('../lib/fair-dice-rules');
const { createFairDiceService } = require('../lib/fair-dice-service');

const code = 'SAFE-RQME';
const start = 1800000000000;
const copy = value => JSON.parse(JSON.stringify(value));

function initial(variant = 'long', bot = false) {
  const state = Object.assign(copy(rules.initialState(variant)), {
    roomCode: code, startedAt: start, mode: bot ? 'bot' : 'remote',
  });
  if (bot) state.analysis = { playerColor: 'dark' };
  state.matchScore.target = 3;
  return Cube.initialize(state);
}

// Only the clock in this mock SQL snapshot is authoritative. The real HTTP
// handler, coordinator, CAS checks, rule replay and score logic run unchanged.
function coordinator(t, { variant = 'long', bot = false, seconds = 120 } = {}) {
  const state = Object.assign(initial(variant, bot), { phase: 'roll', turn: 'white' });
  Cube.syncMatchClock(null, state, start, seconds);
  const room = {
    roomCode: code, gameId: 'eb9acac4-7621-4106-976f-08dd288b6585', version: 0,
    fairDiceRequired: true, fairDiceProtocol: 'system-csprng-v1',
    variant, matchTarget: 3, matchClockSeconds: seconds, doublingCube: true,
    status: 'joined', serverNowMs: start, state,
  };
  const store = {
    async getRoom(requestedCode, headers) {
      assert.equal(requestedCode, code);
      const actorColor = bot || headers.authorization === 'Bearer dark' ? 'dark' : 'white';
      return { ...copy(room), actor: { actorColor, bot, ownsHost: bot || actorColor === 'white' } };
    },
    async touchPresence(...args) { return this.getRoom(...args); },
    async commitState(requestedCode, next, version) {
      assert.equal(requestedCode, code);
      assert.equal(version, room.version);
      room.state = copy(next);
      room.pending = null;
      room.status = next.winner ? 'over' : 'joined';
      return { ok: true, state: copy(next), version: ++room.version };
    },
    async resetFairGame(...args) { return this.commitState(...args); },
    reserve: assert.fail, getRequest: assert.fail, commitProof: assert.fail,
  };
  const service = createFairDiceService({ store, signingKey: '01'.repeat(32) });
  t.after(() => service.close());
  async function post(route, fields = {}, actor = 'white') {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ code, ...fields }))]), {
      method: 'POST', url: '/fair-dice/v1/' + route,
      headers: { authorization: 'Bearer ' + actor, 'content-type': 'application/json' },
    });
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await service.handler(req, res);
    return { status: res.statusCode, ...res.body };
  }
  return { room, post };
}

test('the coordinator overwrites forged banks, ignores browser clocks and preserves retries', async t => {
  const { room, post } = coordinator(t);
  const state = copy(room.state);
  state.matchClock = { at: start + 999999, white: 999999, active: 'dark', delayMs: 20000, seconds: 180 };
  room.serverNowMs += 11000;
  const ack = await post('state', { state, version: 0 });
  assert.equal(ack.status, 200);
  assert.equal(ack.serverNowMs, room.serverNowMs);
  assert.deepEqual(ack.matchClock, {
    seconds: 120, white: 117000, dark: 120000, active: 'white', at: room.serverNowMs, delayMs: 0,
  });
  room.serverNowMs += 1000;
  const retry = await post('state', { state, version: 0 });
  assert.equal(retry.unchanged, true);
  assert.deepEqual(retry.matchClock, ack.matchClock);
  assert.equal(room.version, 1);
  const disabled = coordinator(t, { seconds: 0 });
  const result = await disabled.post('state', { state, version: 0 });
  assert.equal(result.status, 200);
  assert.equal(disabled.room.state.matchClock, undefined);
});

for (const variant of ['short', 'long']) {
  for (const bot of [false, true]) {
    test(variant + (bot ? ' bot owner' : ' opponent') + ' can settle a timeout only after the actual deadline', async t => {
      const { post, room } = coordinator(t, { bot, variant });
      room.state.matchScore.dark = 1;
      room.pending = { request: { id: 'pending' } };
      room.serverNowMs += 127999;
      const before = await post('presence', {}, 'dark');
      assert.equal(before.state.winner, null);
      assert.equal(room.version, 0);
      room.serverNowMs += 1;
      const result = await post('presence', {}, 'dark');
      assert.equal(result.status, 200);
      assert.equal(result.version, 1);
      assert.equal(result.serverNowMs, room.serverNowMs);
      assert.equal(result.state.winner, 'dark');
      assert.equal(result.state.matchClock.white, 0);
      assert.equal(result.state.matchClock.active, null);
      assert.equal(result.state.matchScore.dark, 3);
      assert.equal(result.state.history[0].matchTimeout, true);
      assert.equal(room.pending, null);
      await post('presence');
      assert.equal(room.version, 1);
    });
  }
}

for (const route of ['reserve', 'state']) {
  test(route + ' after the deadline records a timeout instead of accepting a late action', async t => {
    const { post, room } = coordinator(t);
    const stale = copy(room.state);
    room.serverNowMs += 130000;
    const rejected = await post(route, route === 'reserve' ? { label: 'roll', color: 'white' } : { version: 0, state: stale });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.code, 'STATE_VERSION_CONFLICT');
    assert.equal(room.state.finishedAt, start + 128000);
    assert.equal(room.state.matchScore.dark, 3);
    const overwrite = await post('state', { version: 1, state: stale });
    assert.notEqual(overwrite.status, 200);
    assert.equal(room.version, 1);
  });
}

test('clients may not declare a premature timeout or disguise a forfeit as a resignation', async t => {
  const { post, room } = coordinator(t);
  const state = copy(room.state);
  Cube.syncMatchClock(room.state, state, start + 128000, 120);
  assert.equal((await post('state', { version: 0, state }, 'dark')).status, 422);
  state.history[0] = { resign: true, gameResign: true, matchForfeit: true, color: 'white', winnerColor: 'dark' };
  assert.equal((await post('state', { version: 0, state })).status, 422);
  state.history[0] = { resign: true, gameResign: true, color: 'white', winnerColor: 'dark' };
  assert.equal((await post('state', { version: 0, state })).status, 422);
  assert.equal(room.version, 0);
});

test('the recipient of a pending cube offer loses on time, without an extra point for the cube', async t => {
  const { post, room } = coordinator(t);
  room.serverNowMs += 14000;
  const offer = await post('cube', { action: 'offer', startedAt: start, value: 1, by: 'white' });
  assert.equal(offer.status, 200);
  assert.equal(offer.matchClock.active, 'dark');
  assert.equal(offer.matchClock.white, 114000);
  room.serverNowMs += 128001;
  const expired = await post('presence');
  assert.equal(expired.state.cube.pending, null);
  assert.equal(expired.state.matchScore.white, 3);
  assert.equal(expired.state.matchClock.dark, 0);
  assert.equal(expired.state.history[0].color, 'dark');
});

test('a protected state save accepts a scoped resignation without a cube, cancelling the pending request', async t => {
  const { post, room } = coordinator(t);
  room.doublingCube = false;
  delete room.state.cube;
  delete room.state.cubeMode;
  room.pending = { request: { id: 'pending' } };
  const state = Object.assign(copy(room.state), { phase: 'over', winner: 'white', finishedAt: start + 20 });
  state.history.unshift({ resign: true, matchResign: true, color: 'dark', winnerColor: 'white' });
  Cube.recordScore(state);
  assert.equal((await post('state', { version: 0, state }, 'white')).status, 422);
  const accepted = await post('state', { version: 0, state }, 'dark');
  assert.equal(accepted.status, 200);
  assert.equal(room.state.matchScore.white, 3);
  assert.equal(room.pending, null);
  const retry = await post('state', { version: 0, state }, 'dark');
  assert.equal(retry.unchanged, true);
  assert.equal(room.version, 1);
});

test('a game resignation carries both clocks and starts Crawford, a match resignation reaches the limit', async t => {
  const { post, room } = coordinator(t);
  room.serverNowMs += 13000;
  const game = await post('leave', { scope: 'game', startedAt: start }, 'dark');
  assert.equal(game.status, 200);
  assert.equal(game.state.resultType, 'mars');
  assert.equal(game.state.matchScore.white, 2);
  assert.equal(game.state.matchClock.white, 115000);
  room.serverNowMs += 10000;
  const state = initial();
  state.startedAt = room.serverNowMs;
  state.matchScore.white = 2;
  const bad = await post('state', { version: 1, state });
  assert.equal(bad.status, 422, 'must freeze cube in Crawford');
  Cube.initialize(state, game.state);
  const reset = await post('state', { version: 1, state });
  assert.equal(reset.status, 200);
  assert.equal(reset.matchClock.white, 115000);
  assert.equal(reset.matchClock.dark, 120000);
  assert.equal(reset.matchClock.active, null);
  const stale = await post('leave', { scope: 'match', startedAt: start });
  assert.equal(stale.status, 409);
  const match = await post('leave', { scope: 'match', startedAt: state.startedAt });
  assert.equal(match.state.matchScore.dark, 3);
  assert.equal(match.state.history[0].matchResign, true);
});

for (const legacy of [false, true]) test('a final bear-off at 2–1 commits the full 4–1 mars, old tab=' + legacy, async t => {
  const { room, post } = coordinator(t, { variant: 'short' });
  Object.assign(room.state, {
    phase: 'move', turn: 'dark', dice: [1], rolled: [1, 2],
    matchScore: { white: 1, dark: 2, target: 3, recordedWinner: null },
    points: { 4: { color: 'white', count: 15 }, 24: { color: 'dark', count: 1 } },
    off: { white: 0, dark: 14 },
  });
  Cube.initialize(room.state, { cube: { crawfordUsed: true } });
  Cube.syncMatchClock(null, room.state, start, 120);
  const state = copy(room.state);
  assert.equal(rules.applyMove(state, 24, 1, { autoEnd: false }), true);
  assert.equal(state.resultType, 'mars');
  state.finishedAt = start + 100;
  room.serverNowMs = state.finishedAt;
  Cube.recordScore(state);
  if (legacy) state.matchScore.dark = 3;
  const forged = copy(state);
  forged.matchScore.dark = 5;
  assert.equal((await post('state', { version: 0, state: forged }, 'dark')).status, 422);
  const wrongLoser = copy(state);
  wrongLoser.matchScore.white = 0;
  assert.equal((await post('state', { version: 0, state: wrongLoser }, 'dark')).status, 422);
  const wrongMove = copy(state);
  wrongMove.history[0].from = 12;
  assert.equal((await post('state', { version: 0, state: wrongMove }, 'dark')).status, 422);
  const accepted = await post('state', { version: 0, state }, 'dark');
  assert.equal(accepted.status, 200);
  assert.deepEqual(room.state.matchScore, { white: 1, dark: 4, target: 3, recordedWinner: 'dark' });
  assert.equal((await post('state', { version: 0, state }, 'dark')).unchanged, true);
  assert.equal(room.state.matchScore.dark, 4);
});

test('a short-game koks counts three points on resignation, even without an accepted double', async t => {
  const { post } = coordinator(t, { variant: 'short' });
  const game = await post('leave', { scope: 'game', startedAt: start }, 'dark');
  assert.equal(game.status, 200);
  assert.equal(game.state.resultType, 'koks');
  assert.equal(game.state.matchScore.white, 3);
  assert.equal(game.state.history[0].gameResign, true);
});

test('local HTTP rooms enforce allowed settings, authorize the bot owner, and carry the match in the same room', async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const { createHash } = require('node:crypto');
  const fs = require('node:fs');
  const path = require('node:path');
  const data = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nardu-clock-'));
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: data, ADMIN_PASSWORD: 'local-only' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (server.exitCode === null) {
      const closed = once(server, 'close');
      server.kill();
      await closed;
    }
    fs.rmSync(data, { recursive: true, force: true });
  });
  const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(8000) });
  const base = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/api/rooms';
  const ownerToken = 'bot-owner-token-for-match-clock-test';
  const hash = value => createHash('sha256').update(value).digest('hex');
  const proof = 'gproof:' + hash('local-match');
  const hostUserId = 'guest:sha256:' + hash('nardu/guest/v1:' + proof);
  const credentials = { hostUserId, hostName: 'LocalClock' };
  async function send(route, body, method = 'POST', guestProof = proof) {
    const response = await fetch(base + route, {
      method, body: JSON.stringify(body), headers: { 'content-type': 'application/json',
        'x-guest-id': 'guest:sha256:' + hash('nardu/guest/v1:' + guestProof),
        'x-guest-proof': guestProof, 'x-bot-owner': ownerToken },
    });
    return { status: response.status, ...await response.json() };
  }
  for (const [matchTarget, matchClockSeconds] of [[null, 120], [3, 300], [3, '120'], [9, 1080]]) {
    assert.equal((await send('', { ...credentials, variant: 'long', matchTarget, matchClockSeconds })).status, 400);
  }
  const state = initial('long', true);
  state.matchClock = { seconds: 120, white: 99, dark: 0 };
  const create = await send('/bot-analysis', { ...credentials, state, code, variant: 'long',
    playerColor: 'dark', ownerToken, matchTarget: 3 });
  assert.equal(create.status, 201);
  assert.equal(create.room.matchClockSeconds, 120);
  assert.equal(create.matchClock.white, 120000);
  assert.equal(create.matchClock.dark, 120000);
  const ping = await send('/' + code + '/presence', { color: 'dark' });
  assert.equal(ping.status, 200);
  assert.equal(ping.presence.opponent.online, true);
  const live = Object.assign(ping.state, { phase: 'roll', turn: 'white' });
  const save = (next, version) => send('/' + code + '/game', { state: next, version, ownerToken }, 'PUT');
  const ack = await save(live, 0);
  assert.equal(ack.matchClock.active, 'white');
  const over = copy(live);
  Object.assign(over, { phase: 'over', winner: 'white', finishedAt: start + 5000, resultType: 'mars' });
  over.history.unshift({ resign: true, gameResign: true, color: 'dark', winnerColor: 'white' });
  Cube.recordScore(over);
  assert.equal((await save(over, 1)).status, 200);
  const fresh = initial('long', true);
  fresh.startedAt = start + 15000;
  assert.equal((await save(fresh, 2)).status, 422, 'no score reset before the match ends');
  fresh.matchScore.white = 2;
  Cube.initialize(fresh, over);
  assert.equal((await save(fresh, 2)).status, 200);
  const resumed = await send('/' + code + '/presence', { color: 'dark' });
  assert.equal(resumed.state.cube.crawford, true);
  assert.equal(resumed.state.matchScore.white, 2);
  assert.equal(resumed.state.matchClock.active, null);
  assert.equal((await send('/' + code + '/leave', { color: 'dark' })).status, 200);
  const left = await send('/' + code + '/presence', { color: 'dark' });
  assert.equal(left.state.matchScore.white, 3);
  assert.equal(left.state.history[0].matchForfeit, true);
  const human = await send('', { ...credentials, variant: 'short', matchTarget: 9, matchClockSeconds: 1080 });
  assert.equal(human.status, 201);
  assert.equal(human.room.matchClockSeconds, 1080);
  const pathPrefix = '/' + human.room.code;
  const guestProof = 'gproof:' + hash('second-local-player');
  const guest = (route, payload) => send(pathPrefix + route, payload, 'POST', guestProof);
  assert.equal((await guest('/join', { guestName: 'PlayerTwo',
    guestUserId: 'guest:sha256:' + hash('nardu/guest/v1:' + guestProof) })).status, 200);
  const opening = Object.assign(copy(rules.initialState('short')), {
    roomCode: human.room.code, startedAt: start, mode: 'remote',
  });
  opening.matchScore.target = 9;
  const publish = (state, version) => send(pathPrefix + '/game', { state, version }, 'PUT');
  const first = await publish(opening, 0);
  assert.equal(first.status, 200, first.error);
  const finished = Object.assign(copy(opening), {
    winner: 'dark', phase: 'over', finishedAt: start + 3000,
    history: [{ resign: true, matchResign: true, color: 'white', winnerColor: 'dark' }],
  });
  Cube.recordScore(finished);
  assert.equal((await publish(finished, 1)).status, 200);
  const replay = { ...opening, startedAt: start + 5000 };
  assert.equal((await publish(replay, 2)).status, 409);
  const request = await send(pathPrefix + '/rematch', { action: 'request', startedAt: start });
  assert.equal((await publish(replay, 2)).status, 409);
  await guest('/rematch', { action: 'accept', requestId: request.rematch.id, startedAt: start });
  assert.equal((await publish({ ...replay, matchScore: finished.matchScore }, 2)).status, 422);
  const restarted = await publish(replay, 2);
  assert.equal(restarted.status, 200, restarted.error);
  assert.equal(restarted.matchClock.white, 1080000);
  assert.equal(restarted.matchClock.dark, 1080000);
  assert.equal(restarted.matchClock.active, null);
});
