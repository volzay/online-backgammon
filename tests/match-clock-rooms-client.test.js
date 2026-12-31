'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Cube = require('../doubling-cube');
const source = fs.readFileSync(require.resolve('../rooms-client'), 'utf8');
const code = 'TIME-BANK';
const created = Date.UTC(2026, 11, 31);
const guest = { name: 'Clock', id: 'guest:sha256:' + 'a'.repeat(64), guest: true };
const bank = { seconds: 120, white: 120000, dark: 120000, active: null, delayMs: 0, at: created };

function setup(initial, configured = true) {
  let row = initial;
  const calls = [];
  const client = {
    auth: { signOut: async () => {}, getSession: async () => ({ data: {} }) },
    from(table) {
      assert.equal(table, 'rooms');
      let columns, filter;
      return {
        select(value) { columns = value; return this; },
        eq() { return this; }, neq() { return this; }, is() { return this; },
        or() { filter = true; return this; }, in() { return this; }, order() { return this; },
        async limit() { return { data: filter ? [] : [this.read()] }; },
        insert(value) {
          row = { ...value, id: 'room', fair_dice_required: true, created_at: new Date(created).toISOString() };
          if (row.game_state?.matchClock) row.game_state.matchClock.at = created;
          return this;
        },
        update(value) { row = { ...row, ...value }; return this; },
        read() {
          return !row || columns === '*' ? row
            : Object.fromEntries(columns.split(',').map(col => [col, row[col]]));
        },
        async maybeSingle() { return { data: this.read() }; },
        async single() { return { data: this.read() }; },
      };
    },
  };
  const window = {
    NarduSupabase: { configured: () => configured, client: async () => client },
    NarduApp: { getUser: () => guest, guestRequestHeaders: () => ({ 'X-Guest-Id': guest.id }) },
    NARDU_ENV: { supabaseAnonKey: 'fixture', fairDiceUrl: 'https://test.invalid/fair-dice/v1', fairDicePublicKey: '11'.repeat(32) },
    NarduCube: Cube, crypto: globalThis.crypto, setTimeout, clearTimeout,
  };
  vm.runInNewContext(source, {
    window, URL, AbortController, setTimeout, clearTimeout, console,
    async fetch(url, request) {
      calls.push({ url, request });
      return Response.json({ ok: true, version: 1, matchClock: bank, serverNowMs: created });
    },
  });
  return { rooms: window.NarduRooms, row: () => row, calls };
}

test('Room creation, lobby listings, room refresh and join agree on the time control', async () => {
  const { rooms, row } = setup();
  const createdRoom = await rooms.createRoom({ variant: 'long', matchTarget: 5, matchClockSeconds: 600 });
  assert.equal(row().match_clock_seconds, 600);
  assert.equal(createdRoom.room.matchClockSeconds, 600);
  assert.equal((await rooms.listRooms()).rooms[0].matchClockSeconds, 600);
  assert.equal((await rooms.getRoom(row().code)).room.matchClockSeconds, 600);
  const partner = setup({ ...row(), host_guest_id: 'guest:sha256:' + 'b'.repeat(64) });
  assert.equal((await partner.rooms.joinRoom(row().code)).room.matchClockSeconds, 600);
  assert.equal(partner.row().status, 'joined');
});

test('Unsupported presets are rejected before room creation; ordinary rooms stay untimed', async () => {
  const { rooms, row } = setup();
  for (const [variant, matchTarget, matchClockSeconds] of [
    ['short',5,600], ['long',9,1080], ['long',null,120], ['short',3,'120'], ['long',3,-1],
  ]) {
    await assert.rejects(rooms.createRoom({ variant, matchTarget, matchClockSeconds }), { status: 400 });
    assert.equal(row(), undefined);
  }
  assert.equal((await rooms.createRoom({ variant: 'short', matchTarget: null })).room.matchClockSeconds, 0);
});

test('Bot insert, recovery, protected save and heartbeat surface the server clock', async () => {
  const { rooms, row, calls } = setup();
  const state = { variant: 'short', phase: 'opening', matchScore: { target: 3 }, matchClock: { ...bank, at: 1 } };
  const ack = await rooms.ensureBotAnalysisRoom({ code, variant: 'short', state });
  assert.equal(row().match_clock_seconds, 120);
  assert.equal(ack.matchClock.at, created);
  assert.equal(ack.serverNowMs, created);
  assert.equal((await rooms.getGameState(code)).matchClock.white, bank.white);
  const saved = await rooms.putGameState(code, state, 0);
  assert.equal(saved.serverNowMs, created);
  assert.deepEqual(saved.matchClock, bank);
  const live = await rooms.updatePresence(code);
  assert.equal(live.serverNowMs, created);
  assert.deepEqual(calls.map(c => c.url.split('/').pop()), ['state', 'presence']);
});

test('Local guest bot heartbeats use the same owner proof as creation', async () => {
  const { rooms, calls } = setup(null, false);
  await rooms.ensureBotAnalysisRoom({ code, variant: 'long', state: { matchScore: { target: 3 }, matchClock: bank } });
  await rooms.updatePresence(code, { color: 'white' });
  assert.equal(calls[1].request.headers['X-Guest-Id'], guest.id);
  const { ownerToken: owner, matchTarget } = JSON.parse(calls[0].request.body);
  assert.equal(matchTarget, 3);
  assert.ok(owner);
  assert.equal(calls[1].request.headers['X-Bot-Owner'], owner);
});
