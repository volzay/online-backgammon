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
  const classes = new Set(options.centered ? ['centered-room'] : []);
  const documentEvents = new Map();
  function dispatch(name, event) {
    for (const listener of [...(documentEvents.get(name) || [])]) listener(event);
  }
  const notice = { hidden: true, textContent: '' };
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
    body: { style: options.style, classList: {
      add: key => classes.add(key), remove: key => classes.delete(key),
      contains: key => classes.has(key),
    } },
    documentElement: {},
    querySelector(selector) {
      return ({ '.mobile-board-toggle': entry, '.action-exit-focus': exit,
        '.center': { scrollIntoView() {} }, '[data-board-focus-notice]': notice })[selector] || null;
    },
    querySelectorAll: selector => selector === '[data-board-focus]' ? [entry, exit] : [],
    addEventListener(name, fn) {
      if (!documentEvents.has(name)) documentEvents.set(name, new Set());
      documentEvents.get(name).add(fn);
    },
    removeEventListener(name, fn) { documentEvents.get(name)?.delete(fn); },
  };
  if (options.native !== false) document.documentElement.requestFullscreen = async () => {
    calls.requests += 1;
    await options.request?.({ setPortrait: value => { portrait = value; } });
    document.fullscreenElement = document.documentElement;
    dispatch('fullscreenchange');
  };
  document.exitFullscreen = async () => {
    calls.exits += 1;
    await options.exit?.();
    document.fullscreenElement = null;
    dispatch('fullscreenchange');
  };
  const window = {
    screen: { orientation: {
      type: options.screenType,
      async lock(value) { calls.locks.push(value); await options.lock?.(); },
      unlock() { calls.unlocks += 1; },
    } },
    navigator: { userAgent: options.userAgent, standalone: options.standalone },
    matchMedia: query => ({ matches: query === '(orientation: portrait)' ? portrait : !!options.installed }),
    visualViewport: options.viewport,
    innerWidth: 390, innerHeight: 844, scrollX: 0, scrollY: 240,
    scrollTo(x, y) { calls.scroll.push([x, y]); },
    setTimeout() { return 1; }, addEventListener() {},
  };
  const context = vm.createContext({ window, document, LANG: 'ru',
    t: key => key, applyLang() {}, NarduApp: { applyLang() {} } });
  vm.runInContext(source, context, { filename: 'room-fullscreen.js' });
  return { context, document, entry, exit, calls, notice, dispatch,
    active: () => classes.has('board-focus'),
    nativeBack() { document.fullscreenElement = null; dispatch('fullscreenchange'); },
    escape() { dispatch('keydown', { key: 'Escape', preventDefault() {} }); },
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

test('the button waits for browser confirmation before it changes the layout', async () => {
  const request = deferred();
  const h = harness({ request: () => request.promise });
  const entering = h.context.enterBoardFocus();
  assert.equal(h.calls.requests, 1, 'request must run in the tap handler');
  assert.equal(h.entry.attributes['aria-busy'], 'true');
  assert.equal(h.entry.attributes['aria-pressed'], 'false');
  assert.equal(h.active(), false);
  request.resolve();
  await entering;
  assert.equal(h.entry.attributes['aria-busy'], 'false');
  assert.equal(h.exit.attributes['aria-label'], 'mobile_fullscreen_exit');
  assert.equal(h.notice.hidden, true);
  assert.equal(h.active(), true);
});

test('a fulfilled request without a fullscreen element or a denied request uses in-tab mode', async () => {
  for (const request of [async () => {}, async () => { throw new Error('denied'); }]) {
    const h = harness();
    h.document.documentElement.requestFullscreen = request;
    await h.context.enterBoardFocus();
    assert.equal(h.active(), true);
    assert.equal(h.exit.attributes['aria-label'], 'mobile_board_exit');
    assert.equal(h.notice.textContent, 'mobile_board_in_tab');
    assert.deepEqual(h.calls.locks, []);
    h.dispatch('fullscreenchange');
    assert.equal(h.active(), true);
    await h.context.exitBoardFocus();
    assert.equal(h.notice.hidden, true);
    assert.equal(h.calls.exits, 0);
  }
});

test('an iPhone tab explains Home Screen launch and standalone play needs no notice', async () => {
  for (const setup of [{}, { standalone: true }, { installed: true }]) {
    const h = harness({ userAgent: 'iPhone', ...setup });
    h.document.fullscreenEnabled = false;
    await h.context.enterBoardFocus();
    assert.equal(h.calls.requests, 0);
    assert.equal(h.active(), true);
    assert.equal(h.notice.textContent, setup.standalone || setup.installed ? '' : 'mobile_home_screen');
    await h.context.exitBoardFocus();
    assert.equal(h.notice.hidden, true);
    assert.equal(h.active(), false);
  }
});

test('an existing fullscreen element is left alone on board exit', async () => {
  const h = harness();
  const video = {};
  h.document.fullscreenElement = video;
  await h.context.enterBoardFocus();
  await h.context.exitBoardFocus();
  assert.equal(h.calls.requests, 0);
  assert.equal(h.calls.exits, 0);
  assert.equal(h.document.fullscreenElement, video);
});

test('event-only WebKit entry and system exit use the confirmed element', async () => {
  const h = harness({ native: false });
  const doc = h.document;
  doc.documentElement.webkitRequestFullscreen = () => {};
  doc.webkitExitFullscreen = () => {};
  const entering = h.context.enterBoardFocus();
  assert.equal(h.active(), false);
  doc.webkitFullscreenElement = doc.documentElement;
  h.dispatch('webkitfullscreenchange');
  await entering;
  assert.equal(h.active(), true);
  assert.equal(h.notice.hidden, true);
  assert.equal(h.exit.attributes['aria-label'], 'mobile_fullscreen_exit');
  doc.webkitFullscreenElement = null;
  h.dispatch('webkitfullscreenchange');
  assert.equal(h.active(), false);
  assert.deepEqual(h.calls.scroll, [[0, 240]]);
});

test('an exit rejection keeps the exit control usable until the browser releases the screen', async () => {
  const h = harness({ exit: () => Promise.reject(new Error('still fullscreen')) });
  await h.context.enterBoardFocus();
  await h.context.exitBoardFocus();
  assert.equal(h.active(), true);
  assert.equal(h.notice.textContent, 'mobile_fullscreen_exit_failed');
  h.nativeBack();
  assert.equal(h.active(), false);
  assert.equal(h.notice.hidden, true);
  assert.deepEqual(h.calls.scroll, [[0, 240]]);
});

test('WebKit error falls back to the room and a tap clears the notice without exiting', async () => {
  const h = harness({ native: false });
  h.document.documentElement.webkitRequestFullscreen = () => h.dispatch('webkitfullscreenerror');
  h.document.webkitExitFullscreen = () => assert.fail('denied webkit request must not be exited');
  await h.context.enterBoardFocus();
  assert.equal(h.notice.textContent, 'mobile_board_in_tab');
  assert.equal(h.exit.attributes['aria-busy'], 'false');
  h.dispatch('pointerdown');
  assert.equal(h.notice.hidden, true);
  assert.equal(h.active(), true);
  await h.context.exitBoardFocus();
  assert.equal(h.active(), false);
});

test('hiding and restoring the toolbar resizes both the room and the expanded board', async () => {
  const listeners = {};
  const viewport = { height: 282, scale: 1, addEventListener(name, fn) { listeners[name] = fn; } };
  const styles = new Map();
  const h = harness({ native: false, portrait: false, centered: true, viewport,
    style: { setProperty: styles.set.bind(styles) } });
  Object.assign(h.context.window, { innerWidth: 852, innerHeight: 393 });
  const height = () => styles.get('--room-viewport-height');
  assert.equal(height(), '282px');
  viewport.height = 367;
  listeners.resize();
  assert.equal(height(), '367px');
  await h.context.enterBoardFocus();
  assert.equal(height(), '367px');
  viewport.height = 282;
  listeners.resize();
  assert.equal(height(), '282px');
  viewport.scale = 2;
  viewport.height = 141;
  listeners.resize();
  assert.equal(height(), '282px', 'pinching must not shrink the board');
  viewport.scale = 1;
  viewport.height = 367;
  listeners.scroll();
  assert.equal(height(), '367px');
  await h.context.exitBoardFocus();
  assert.equal(height(), '367px');
  viewport.height = 282;
  listeners.resize();
  assert.equal(height(), '282px');
});

test('the Safari toolbar hint is specific to landscape Safari tabs on iPhone', async () => {
  for (const [userAgent, hint] of [
    ['iPhone Version/18.0 Mobile/15E148 Safari/604.1', 'mobile_safari_toolbar'],
    ['iPhone CriOS/132.0 Mobile/15E148 Safari/604.1', 'mobile_home_screen'],
  ]) {
    const h = harness({ native: false, portrait: false, userAgent });
    Object.assign(h.context.window, { innerWidth: 852, innerHeight: 282 });
    await h.context.enterBoardFocus();
    assert.equal(h.notice.textContent, hint);
    await h.context.exitBoardFocus();
    assert.equal(h.notice.hidden, true);
  }
});
