'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../roll-timing.js'), 'utf8');
const code = 'SAFE-RQME';
function mock(storage, room = code) {
  const events = {};
  let time = 0;
  const window = {
    addEventListener(name, callback) { events[name] = callback; },
    setTimeout() { return 1; }, performance: { now() { return time; } },
    location: { search: '?game=' + room }, sessionStorage: storage,
  };
  vm.runInNewContext(source, { window, URLSearchParams });
  return { timing: window.NarduRollTiming, events, advance(ms) { time += ms; } };
}

test('browser logs timed stages and attempt status without board, proof or credentials, even after refresh', () => {
  const storage = new Map();
  const session = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) };
  const { timing, events, advance } = mock(session);
  timing.begin(code, 'first', 'turn-roll', 'dark', 0);
  timing.step('checkpoint');
  advance(605);
  timing.record(code, 'state', 0, { attempt: 1, outcome: 'timeout', token: 'private' });
  timing.server(code, 'state', 2, 'getRoom;dur=2.53, reserve;dur=13, total;dur=34, bad;desc="private"');
  timing.step('proof');
  timing.identify(code, { gameId: 'first', nonce: 3, derivation: 2, commitment: 'private', positionHash: 'private' });
  advance(40);
  timing.step('animation');
  advance(380);
  timing.finish(code);
  const items = timing.entries(code);
  assert.ok(items.every(r => r.roll === 3 && r.color === 'dark' && r.derivation === 2));
  assert.equal(items.find(e => e.operation === 'toAnimation').ms, 645);
  assert.equal(items.find(e => e.operation === 'animation').ms, 380);
  assert.equal(items.find(e => e.operation === 'server.state.getRoom').ms, 2.53);
  assert.equal(items.find(e => e.operation === 'total').ms, 1025);
  assert.equal(items.filter(e => e.outcome === 'timeout').length, 1);
  assert.ok(!JSON.stringify(items).includes('private'));
  events.pagehide();
  assert.equal(JSON.stringify(mock(session).timing.entries(code)), JSON.stringify(items));
  assert.equal(mock(session, 'ABCD-EFGH').timing.entries().length, 0);
  timing.begin(code, 'rematch', 'opening', 'opening', 1025);
  timing.step('checkpoint');
  timing.fail(code);
  assert.ok(timing.entries().every(e => e.gameId === 'rematch' && e.outcome === 'error'));
});

test('missing storage and bounded timing history never interrupt play', () => {
  const { timing, events } = mock({ setItem() { throw new Error('full'); } });
  for (let nonce = 1; nonce <= 270; nonce++) {
    timing.begin(code, 'first', 'turn-roll', 'white', 0);
    timing.identify(code, { gameId: 'first', nonce });
    timing.step('proof');
    timing.finish(code);
  }
  assert.equal(timing.entries()[0].roll, 15);
  assert.doesNotThrow(() => events.pagehide());
});
