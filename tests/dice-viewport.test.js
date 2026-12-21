const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness({ observer = true, checkers = [] } = {}) {
  const size = { width: 940, height: 540, barWidth: 30, viewColor: 'white' };
  const frames = [];
  const observers = [];
  const events = new Map();
  const raf = [];
  const rect = () => ({ left: 20, top: 100, width: size.width, height: size.height });
  const barRect = () => ({ left: 20 + (size.width - size.barWidth) / 2,
    right: 20 + (size.width + size.barWidth) / 2, top: 100, bottom: 100 + size.height });
  const board = { dataset: {}, getBoundingClientRect: rect,
    querySelector: () => ({ getBoundingClientRect: barRect }), querySelectorAll: () => checkers.map(checker => ({ getBoundingClientRect: () => checker })) };
  Object.defineProperty(board.dataset, 'viewColor', { get: () => size.viewColor });
  const layer = { dataset: {}, classList: { add() {}, remove() {} },
    querySelector: () => layer.canvas || null,
    appendChild(canvas) { layer.canvas = canvas; },
  };
  const canvas = { width: 0, height: 0, isConnected: true, dataset: {},
    setAttribute() {}, getBoundingClientRect: rect, closest: () => layer };
  let pendingRoll;
  let rollOptions;
  const window = {
    innerWidth: 940, innerHeight: 700, devicePixelRatio: 2,
    matchMedia: () => ({ matches: size.width > size.height }),
    addEventListener(name, callback) { events.set(name, callback); },
    NarduDiceWebGL: {
      renderDiceScene(target, bodies) { frames.push(JSON.parse(JSON.stringify(bodies))); return true; },
      clearDiceScene() { frames.push([]); return true; },
    },
    NarduDiceEngine: { roll(options) {
      rollOptions = options;
      return new Promise(resolve => { pendingRoll = resolve; });
    } },
  };
  if (observer) window.ResizeObserver = class {
    constructor(callback) { observers.push(callback); }
    observe(target) { assert.equal(target, layer); }
  };
  const context = vm.createContext({ window,
    document: { getElementById: () => board, createElement: () => canvas,
      body: { classList: { contains: () => false } } },
    performance: { now: () => 100 },
    requestAnimationFrame(callback) { raf.push(callback); return raf.length; },
    setTimeout(callback) { callback(); },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'board-engine.js'), 'utf8'), context);
  const engine = window.NarduBoardEngine;
  return { engine, size, frames, layer, canvas, window,
    render(color = 'white', faces = [2, 5], usedMask = [false, true]) {
      engine.placeDiceLayer(layer, { color, faces, token: 'same-roll' });
      engine.renderDice(layer, faces, { board: true, usedMask });
    },
    resize() {
      if (observer) observers.forEach(callback => callback());
      else events.get('resize')?.();
      while (raf.length) raf.shift()(100);
    },
    frame(now) { raf.splice(0).forEach(callback => callback(now)); },
    get rollOptions() { return rollOptions; },
    finishRoll(bodies) { pendingRoll(bodies); },
  };
}

function assertVisible(h, bodies, colors) {
  assert.equal(bodies.length, colors.length);
  bodies.forEach((body, index) => {
    assert.ok(body.x > 20 && body.x < h.size.width - 20, `die ${index}: x=${body.x}, width=${h.size.width}`);
    assert.ok(body.y > 20 && body.y < h.size.height - 20, `die ${index}: y=${body.y}, height=${h.size.height}`);
    const right = colors[index] === h.size.viewColor;
    assert.ok(right ? body.x > (h.size.width + h.size.barWidth) / 2 : body.x < (h.size.width - h.size.barWidth) / 2,
      `die ${index} must stay in the current player's half`);
  });
}

function assertPair(h, bodies) {
  const [left, right] = [...bodies].sort((a, b) => a.x - b.x);
  const size = h.engine.getDiceDebug().diceSize;
  assert.ok(Math.abs(right.x - left.x - size * 1.35) < 0.01);
  assert.equal(left.y, right.y);
  assert.equal(left.restYaw, -9 * Math.PI / 180);
  assert.equal(right.restYaw, 7 * Math.PI / 180);
}

for (const color of ['white', 'dark']) {
  test(`settled ${color} dice reflow after repeated portrait/landscape and fullscreen size changes`, () => {
    const h = harness();
    for (const [width, height] of [[940, 540], [330, 330], [900, 280], [310, 310], [940, 540]]) {
      Object.assign(h.size, { width, height });
      Object.assign(h.window, { innerWidth: width, innerHeight: height });
      h.render(color);
      const bodies = h.frames.at(-1);
      assertVisible(h, bodies, [color, color]);
      assert.deepEqual(bodies.map(body => body.face), [2, 5]);
      assert.deepEqual(bodies.map(body => body.used), [false, true]);
      const center = width / 2 + (color === h.size.viewColor ? 1 : -1) * (width + h.size.barWidth) / 4;
      assert.ok(Math.abs((bodies[0].x + bodies[1].x) / 2 - center) < 0.01);
      assert.ok(bodies.every(body => body.y === height / 2));
      assertPair(h, bodies);
    }
    const before = h.frames.at(-1);
    h.render(color);
    assert.deepEqual(h.frames.at(-1), before, 'ordinary rerenders must not move settled dice');
  });
}

test('the roll and the restored turn avoid a stack in the middle lane as a pair', async () => {
  const h = harness({ checkers: [{ left: 705, right: 750, top: 350, bottom: 395 }] });
  h.render();
  const positions = () => h.frames.at(-1).map(({ x, y }) => [x, y]);
  const restored = positions();
  const half = h.engine.getDiceDebug().diceSize / 2;
  assert.equal(half, 22.5);
  assert.ok(restored.every(([x]) => x + half <= 685 || x - half >= 730));
  assertPair(h, h.frames.at(-1));

  const roll = h.engine.animateDiceRoll({ layer: h.layer, color: 'white', faces: [6, 6] });
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'dice-engine.js'), 'utf8'), { window });
  let now = 0;
  const bodies = await window.NarduDiceEngine.roll({
    ...h.rollOptions,
    now: () => now,
    raf: callback => queueMicrotask(() => callback(now += 16)),
  });
  assert.deepEqual(positions(), restored, 'the physics animation must land at the chosen spots');
  assert.ok(h.frames.some(frame => frame[0].rolling && frame[0].settle > 0));
  for (const [left, right] of h.frames) {
    assert.equal(left.restYaw, -9 * Math.PI / 180);
    assert.equal(right.restYaw, 7 * Math.PI / 180);
  }
  h.finishRoll(bodies);
  await roll;
  assertPair(h, h.frames.at(-1));
  assert.deepEqual(positions(), restored, 'settling must not displace dice');
  assert.deepEqual(h.frames.at(-1).map(die => die.face), [6, 6]);
});

test('a wide doubling bar and a short phone board still leave room for both dice', () => {
  for (const [width, height, innerWidth, innerHeight] of [[290, 270, 320, 568], [370, 146, 568, 320]]) {
    for (const color of ['white', 'dark']) {
      const h = harness();
      Object.assign(h.size, { width, height, barWidth: 50 });
      Object.assign(h.window, { innerWidth, innerHeight });
      h.render(color);
      assert.equal(h.engine.getDiceDebug().diceSize, innerWidth < innerHeight ? 37 : 23);
      const bodies = h.frames.at(-1);
      assertVisible(h, bodies, [color, color]);
      assertPair(h, bodies);
      const center = width / 2 + (color === 'white' ? 1 : -1) * (width + 50) / 4;
      assert.ok(Math.abs((bodies[0].x + bodies[1].x) / 2 - center) < 0.01);
    }
  }
});

test('compact landscape tracks the actual field and bar across rotations and fullscreen resizing', () => {
  const h = harness();
  h.render();
  for (const [innerWidth, innerHeight, width, height, barWidth, expected] of [
    [390, 844, 350, 340, 50, 37],
    [844, 390, 325, 150, 50, 20],
    [844, 390, 440, 205, 50, 28],
    [844, 390, 440, 205, 32, 30],
    [844, 390, 690, 325, 50, 45],
    [390, 844, 350, 340, 50, 37],
    [844, 390, 325, 150, 50, 20],
    [1440, 900, 1192, 662, 80, 45],
  ]) {
    Object.assign(h.window, { innerWidth, innerHeight });
    Object.assign(h.size, { width, height, barWidth });
    h.resize();
    const bodies = h.frames.at(-1);
    assert.equal(h.engine.getDiceDebug().diceSize, expected);
    assertPair(h, bodies);
    assertVisible(h, bodies, ['white', 'white']);
    assert.deepEqual(bodies.map(body => body.face), [2, 5]);
    assert.deepEqual(bodies.map(body => body.used), [false, true]);
  }
});

test('legacy animation and Canvas fallback scale the same pair on a short board', async () => {
  const h = harness({ observer: false });
  Object.assign(h.size, { width: 325, height: 150, barWidth: 50 });
  Object.assign(h.window, { innerWidth: 568, innerHeight: 320 });
  delete h.window.NarduDiceEngine;
  delete h.window.NarduDiceWebGL;
  const faces = [];
  const ctx = new Proxy({
    clearRect() { faces.length = 0; },
    createLinearGradient() { return { addColorStop() {} }; },
    transform(a, b, c, d) { faces.push({ area: Math.abs(a * d - b * c), radii: [] }); },
    arc(x, y, radius) { faces.at(-1).radii.push(radius); },
  }, { get: (target, key) => target[key] ?? (() => {}) });
  h.canvas.getContext = () => ctx;
  const roll = h.engine.animateDiceRoll({ layer: h.layer, color: 'white', faces: [2, 5] });
  h.frame(550);
  h.frame(850);
  await roll;
  const dice = h.engine.getDiceDebug().dice;
  assertPair(h, dice);
  const tops = faces.filter(f => f.area > 0.9);
  const sides = faces.filter(f => f.area >= 0.15 && f.area < 0.4);
  assert.deepEqual(tops.map(f => f.radii.length), [2, 5]);
  assert.equal(sides.length, 4);
  assert.ok(sides.every(f => f.radii.length > 0));
  assert.ok(faces.every(f => f.radii.every(r => r === 20 * 0.0715)));
  const before = faces.map(f => f.radii.length);
  h.resize();
  assert.deepEqual(faces.map(f => f.radii.length), before);
  assert.deepEqual(h.engine.getDiceDebug().dice, dice);
});

test('opening dice reflow on both player halves with the same opening token', () => {
  const h = harness();
  const opening = { host: { color: 'white', die: 6 }, guest: { color: 'dark', die: 1 } };
  for (const [width, height] of [[940, 540], [320, 320], [900, 280]]) {
    Object.assign(h.size, { width, height });
    Object.assign(h.window, { innerWidth: width, innerHeight: height });
    h.engine.renderOpeningDice(h.layer, opening, { token: 'same-opening' });
    assertVisible(h, h.frames.at(-1), ['white', 'dark']);
    assert.deepEqual(h.frames.at(-1).map(body => body.face), [6, 1]);
    // The host is on the right, but its face remains the first in the array.
    assert.deepEqual(h.frames.at(-1).map(body => body.restYaw), [7 * Math.PI / 180, -9 * Math.PI / 180]);
  }
});

for (const observer of [true, false]) {
  test(`a board size change redraws dice without another game action (${observer ? 'ResizeObserver' : 'resize fallback'})`, () => {
    const h = harness({ observer });
    h.render();
    Object.assign(h.size, { width: 320, height: 320 });
    const before = h.frames.length;
    h.resize();
    assert.ok(h.frames.length > before, 'resize must repaint the dice canvas');
    assertVisible(h, h.frames.at(-1), ['white', 'white']);
    assert.deepEqual(h.frames.at(-1).map(body => body.used), [false, true]);
  });
}

test('changing the viewed side invalidates placement even at the same board size', () => {
  const h = harness();
  h.render();
  h.size.viewColor = 'dark';
  h.render();
  assertVisible(h, h.frames.at(-1), ['white', 'white']);
});

test('resizing an empty dice layer cannot resurrect a previous roll', () => {
  const h = harness();
  h.render();
  h.engine.renderDice(h.layer, [], { board: true });
  Object.assign(h.size, { width: 320, height: 320 });
  h.resize();
  assert.deepEqual(h.frames.at(-1), []);
});

test('a rotation during an active roll keeps its faces visible and cannot commit stale positions', async () => {
  const h = harness();
  const rolling = h.engine.animateDiceRoll({ layer: h.layer, color: 'white', faces: [3, 4], token: 'same-roll' });
  const bodies = [
    { x: 700, y: 430, targetX: 700, targetY: 430, rz: 10, face: 3, z: 0 },
    { x: 800, y: 430, targetX: 800, targetY: 430, rz: 50, face: 4, z: 0 },
  ];
  h.rollOptions.onFrame(bodies);
  Object.assign(h.size, { width: 320, height: 320 });
  h.rollOptions.onFrame(bodies);
  assertVisible(h, h.frames.at(-1), ['white', 'white']);
  assert.deepEqual(h.frames.at(-1).map(body => body.face), [3, 4]);
  const firstRotatedFrame = h.frames.at(-1);
  h.resize();
  h.resize();
  assert.deepEqual(h.frames.at(-1), firstRotatedFrame, 'resize callbacks cannot project an already projected frame again');
  assert.deepEqual(bodies.map(body => [body.x, body.y]), [[700, 430], [800, 430]],
    'viewport projection must not mutate the running physics');
  h.finishRoll(bodies);
  await rolling;
  assertVisible(h, h.frames.at(-1), ['white', 'white']);
  h.render('white', [3, 4], [true, false]);
  assertVisible(h, h.frames.at(-1), ['white', 'white']);
  assert.deepEqual(h.frames.at(-1).map(body => body.used), [true, false]);
});

test('live gestures follow settled dice once and never replay on redraw or change faces', async () => {
  for (const opening of [false, true]) {
    const h = harness();
    const waves = [];
    let visible = false;
    h.window.NarduLive = {
      wave(layer, spots, size) {
        assert.equal(layer, h.layer);
        assert.equal(size, 45);
        waves.push(Array.from(spots, ({ x, y }) => [x, y]));
        visible = true;
      },
      clearDice() { visible = false; },
    };
    const roll = opening
      ? h.engine.animateOpeningRoll({ layer: h.layer, opening: { host: { die: 4 }, guest: { die: 2 } }, duration: 200 })
      : h.engine.animateDiceRoll({ layer: h.layer, faces: [4, 2], token: 'same-roll' });
    assert.equal(waves.length, 0);
    if (opening) h.frame(400);
    else h.finishRoll([{ x: 620, y: 205, rz: 10 }, { x: 745, y: 205, rz: 20 }]);
    await roll;
    const result = h.frames.at(-1);
    assert.deepEqual(waves, [result.map(({ x, y }) => [x, y])]);
    assert.deepEqual(result.map(die => die.face), [4, 2]);
    assert.equal(visible, true);
    h.resize();
    assert.equal(waves.length, 1);
    h.engine.renderDice(h.layer, [], { board: true });
    assert.equal(visible, false);
  }
});

test('the second individual opening gesture follows the assembled pair', async () => {
  const h = harness();
  const waves = [];
  let count = 0;
  h.window.NarduLive = {
    get showingSingleDie() { return count === 1; },
    wave(layer, spots) {
      count = spots.length;
      waves.push(count);
    },
    clearDice() { count = 0; },
  };
  const roll = h.engine.animateDiceRoll({ layer: h.layer, faces: [5], token: 'second' });
  h.finishRoll([{ x: 620, y: 205, rz: 10 }]);
  await roll;
  const opening = { host: { die: 5 }, guest: { die: 3 } };
  h.engine.renderOpeningDice(h.layer, opening, { token: 'pair' });
  h.engine.renderOpeningDice(h.layer, opening, { token: 'pair' });
  assert.deepEqual(waves, [1, 2]);
  assert.equal(count, 2);
  assert.deepEqual(h.frames.at(-1).map(die => die.face), [5, 3]);
});
