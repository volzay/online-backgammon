const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const room = fs.readFileSync(path.join(__dirname, '..', 'room.html'), 'utf8');
const start = room.indexOf('let boardFocusGeneration =');
assert.ok(start >= 0);
const source = room.slice(start, room.indexOf('</script>', start));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function harness(options = {}) {
  const classes = new Set();
  const documentEvents = new Map();
  const calls = { requests: 0, exits: 0, locks: [], unlocks: 0, scroll: [] };
  let portrait = options.portrait !== false;
  const button = () => ({
    attributes: {}, handlers: {}, focusCount: 0,
    querySelector() { return { textContent: '' }; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(key, handler) { this.handlers[key] = handler; },
    focus() { this.focusCount += 1; },
  });
  const entry = button();
  const exit = button();
  const document = {
    fullscreenElement: null,
    body: { classList: {
      add: key => classes.add(key), remove: key => classes.delete(key),
      contains: key => classes.has(key),
    } },
    documentElement: {},
    querySelector(selector) {
      return ({ '.mobile-board-toggle': entry, '.action-exit-focus': exit,
        '.center': { scrollIntoView() {} } })[selector] || null;
    },
    querySelectorAll: selector => selector === '[data-board-focus]' ? [entry, exit] : [],
    addEventListener(name, fn) { documentEvents.set(name, fn); },
  };
  if (options.native !== false) document.documentElement.requestFullscreen = async () => {
    calls.requests += 1;
    await options.request?.({ setPortrait: value => { portrait = value; } });
    document.fullscreenElement = document.documentElement;
    documentEvents.get('fullscreenchange')?.();
  };
  document.exitFullscreen = async () => {
    calls.exits += 1;
    await options.exit?.();
    document.fullscreenElement = null;
    documentEvents.get('fullscreenchange')?.();
  };
  const window = {
    screen: { orientation: {
      type: options.screenType,
      async lock(value) { calls.locks.push(value); await options.lock?.(); },
      unlock() { calls.unlocks += 1; },
    } },
    matchMedia: () => ({ matches: portrait }),
    innerWidth: 390, innerHeight: 844, scrollX: 0, scrollY: 240,
    scrollTo(x, y) { calls.scroll.push([x, y]); },
    setTimeout() {}, addEventListener() {},
  };
  const context = vm.createContext({ window, document, LANG: 'ru',
    t: key => key, applyLang() {}, NarduApp: { applyLang() {} } });
  vm.runInContext(source, context, { filename: 'room-fullscreen.js' });
  return { context, document, entry, exit, calls,
    active: () => classes.has('board-focus'),
    nativeBack() { document.fullscreenElement = null; documentEvents.get('fullscreenchange')?.(); },
    escape() { documentEvents.get('keydown')({ key: 'Escape', preventDefault() {} }); },
  };
}

async function settle() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

test('portrait entry stays portrait even if the native fullscreen request changes the viewport', async () => {
  const h = harness({ request: ({ setPortrait }) => setPortrait(false) });
  await h.context.enterBoardFocus();
  assert.equal(h.active(), true);
  assert.deepEqual(h.calls.locks, ['portrait']);
  assert.equal(h.exit.attributes['aria-pressed'], 'true');
  assert.equal(h.exit.focusCount, 1);
});

test('an already landscape viewport is not forcibly rotated', async () => {
  const h = harness({ portrait: false });
  await h.context.enterBoardFocus();
  assert.equal(h.active(), true);
  assert.deepEqual(h.calls.locks, []);
});

test('a portrait screen stays portrait when browser chrome or a keyboard makes its viewport short', async () => {
  const h = harness({ portrait: false, screenType: 'portrait-primary' });
  await h.context.enterBoardFocus();
  assert.deepEqual(h.calls.locks, ['portrait']);
});

test('the exit control restores room layout, orientation and previous scroll position', async () => {
  const h = harness();
  await h.context.enterBoardFocus();
  await h.context.exitBoardFocus();
  assert.equal(h.active(), false);
  assert.equal(h.document.fullscreenElement, null);
  assert.equal(h.calls.exits, 1);
  assert.ok(h.calls.unlocks > 0);
  assert.equal(h.entry.attributes['aria-pressed'], 'false');
  assert.equal(h.entry.focusCount, 1);
  assert.deepEqual(h.calls.scroll, [[0, 240]]);
});

test('Android/browser native fullscreen exit also restores the full room', async () => {
  const h = harness();
  await h.context.enterBoardFocus();
  h.nativeBack();
  await settle();
  assert.equal(h.active(), false);
  assert.equal(h.entry.attributes['aria-pressed'], 'false');
  assert.ok(h.calls.unlocks > 0);
  assert.deepEqual(h.calls.scroll, [[0, 240]]);
});

test('Escape exits ordinary rooms as well as practice rooms', async () => {
  const h = harness();
  await h.context.enterBoardFocus();
  h.escape();
  await settle();
  assert.equal(h.active(), false);
  assert.equal(h.document.fullscreenElement, null);
});

for (const options of [
  { native: false },
  { request: () => Promise.reject(new Error('Fullscreen unavailable')) },
  { lock: () => Promise.reject(new Error('Orientation lock unavailable')) },
]) test('unsupported fullscreen/orientation APIs keep an escapable board layout', async () => {
  const h = harness(options);
  await h.context.enterBoardFocus();
  assert.equal(h.active(), true);
  await h.context.exitBoardFocus();
  assert.equal(h.active(), false);
  assert.equal(h.entry.attributes['aria-pressed'], 'false');
});

test('exiting during a pending native request cannot reopen or rotate the board later', async () => {
  const request = deferred();
  const h = harness({ request: () => request.promise });
  const entering = h.context.enterBoardFocus();
  await h.context.exitBoardFocus();
  request.resolve();
  await entering;
  assert.equal(h.active(), false);
  assert.equal(h.document.fullscreenElement, null);
  assert.deepEqual(h.calls.locks, []);
});

test('a late orientation lock is released after exiting', async () => {
  const lock = deferred();
  const h = harness({ lock: () => lock.promise });
  const entering = h.context.enterBoardFocus();
  await settle();
  assert.deepEqual(h.calls.locks, ['portrait']);
  await h.context.exitBoardFocus();
  const unlocks = h.calls.unlocks;
  lock.resolve();
  await entering;
  assert.equal(h.active(), false);
  assert.ok(h.calls.unlocks > unlocks);
});

test('rapid exit and re-entry share a pending native request without closing the newer entry', async () => {
  const request = deferred();
  const h = harness({ request: () => request.promise });
  const first = h.context.enterBoardFocus();
  await h.context.exitBoardFocus();
  const second = h.context.enterBoardFocus();
  request.resolve();
  await Promise.all([first, second]);
  assert.equal(h.calls.requests, 1);
  assert.equal(h.active(), true);
  assert.deepEqual(h.calls.locks, ['portrait']);
  await h.context.exitBoardFocus();
  assert.equal(h.active(), false);
});
