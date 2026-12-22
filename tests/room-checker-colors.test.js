'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const room = read('room.html');
const menu = room.match(/<details class="room-menu">([\s\S]*?)<\/details>/)[1];

// Exercise the same button wiring and saved preferences used by the profile.
function openMenu(storage) {
  const root = {};
  const buttons = [...menu.matchAll(/<button [^>]*data-checker-side="(\w+)"[^>]*data-checker-style-set="(\w+)"[^>]*data-i18n="(\w+)"/g)]
    .map(([, checkerSide, checkerStyleSet, i18n]) => {
      const button = {
        dataset: { checkerSide, checkerStyleSet, i18n },
        addEventListener(event, callback) { this[event] = callback; },
        setAttribute(name, value) { this[name] = value; },
        classList: { toggle(_, active) { button.active = active; } },
      };
      return button;
    });
  const document = {
    documentElement: { style: { setProperty() {} }, setAttribute(key, value) { root[key] = value; } },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll(selector) {
      if (selector === '[data-checker-style-set]' || selector === '[data-i18n]') return buttons;
      return buttons.filter(b => selector === `[data-checker-side="${b.dataset.checkerSide}"]`);
    },
  };
  const window = { addEventListener() {}, dispatchEvent() {} };
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  vm.runInNewContext(read('app.js'), {
    window, document, localStorage, CustomEvent: class {}, setInterval() {}, location: { search: '' },
  });
  const pick = (side, style) => buttons.find(b =>
    b.dataset.checkerSide === side && b.dataset.checkerStyleSet === style).click();
  function check(dark, white) {
    for (const [side, value] of [['dark', dark], ['white', white]]) {
      assert.equal(root[`data-${side}-checker`], value);
      const group = buttons.filter(b => b.dataset.checkerSide === side);
      assert.equal(group.length, 2);
      for (const button of group) {
        const active = button.dataset.checkerStyleSet === value;
        assert.equal(button['aria-pressed'], String(active));
        assert.equal(button.active, active);
      }
    }
  }
  return { pick, check, app: window.NarduApp, labels: () => buttons.map(b => b.textContent) };
}

test('room checker colors are independent, persistent and use profile settings', () => {
  const storage = new Map();
  const first = openMenu(storage);
  first.check('board', 'board');
  first.pick('dark', 'black');
  first.check('black', 'board');
  first.pick('white', 'white');
  first.app.applyBoardStyle('stone');
  first.check('black', 'white');
  assert.equal(storage.get('narduh-checker-dark-style'), 'black');
  assert.equal(storage.get('narduh-checker-white-style'), 'white');

  const next = openMenu(storage);
  next.check('black', 'white');
  next.pick('dark', 'board');
  next.check('board', 'white');
  next.pick('white', 'board');
  next.check('board', 'board');
});

test('both language options label all four room colors', () => {
  const view = openMenu(new Map());
  assert.deepEqual(view.labels(), ['Тёмные', 'Чёрные', 'Светлые', 'Белые']);
  view.app.applyLang('en');
  assert.deepEqual(view.labels(), ['Dark', 'Black', 'Light', 'White']);
});

test('each borne-off checker has its own slot, including undo and a full tray', () => {
  const tray = { setAttribute(_, value) { this.label = value; } };
  const ctx = { document: { getElementById: () => tray }, earlyRoomText: () => 'Off: {count}' };
  vm.runInNewContext(room.match(/function checkerSVG\([^]*?\n\}/)[0], ctx);
  vm.runInNewContext(room.match(/function renderBearStack\([^]*?\n\}/)[0], ctx);
  for (const n of [0, 1, 7, 6, 14, 15, 0]) {
    ctx.renderBearStack('bear-w', 'white', n);
    assert.equal((tray.innerHTML.match(/url\(#wFaceGrad\)/g) || []).length, n);
    assert.equal(tray.label, 'Off: ' + n);
    // Side classes place the tray in the outer grid and must never position individual discs.
    assert.equal((tray.innerHTML.match(/class="bear-pip"/g) || []).length, n);
    assert.equal((tray.innerHTML.match(/<span /g) || []).length, n);
  }
  const styles = read('room.css');
  for (const side of ['white', 'dark']) {
    assert.ok(room.includes('<button type="button" class="bear-track ' + side + '"'));
    assert.ok(styles.includes('.bear-off[data-view-color=' + side + '] > .bear-track.white'));
    assert.ok(styles.includes('.bear-off[data-view-color=' + side + '] > .bear-track.dark'));
  }
});

test('every point on the live board has a recessed rim, including empty points', () => {
  const node = () => ({
    children: [], dataset: {}, appendChild(child) { this.children.push(child); },
  });
  const quad = node();
  const ctx = {
    practiceRoom: false,
    state: { points: {}, hints: [], selected: null },
    document: { createElement: node, getElementById: () => quad },
    localStorage: { getItem: () => null },
  };
  vm.runInNewContext(room.slice(room.indexOf('function makePoint('), room.indexOf('function injectCheckerDefs(')), ctx);
  for (const bottom of [false, true]) {
    quad.children = [];
    ctx.renderQuad('quad', [1, 2, 3, 4, 5, 6], bottom, {});
    assert.equal(quad.children[0].className, 'wood-strip');
    assert.equal(quad.children.length, 7);
    for (const point of quad.children.slice(1)) {
      assert.equal(point.className.includes('bottom'), bottom);
      assert.equal(point.children.filter(child => child.className === 'groove').length, 1);
    }
  }
});

test('bar checkers use the same diameter as point checkers with or without the cube', () => {
  const css = read('styles.css') + '\n' + read('room.css');
  const checker = css.match(/^\.chk\s*\{([^}]+)\}/m)[1];
  for (const axis of ['width', 'height']) {
    assert.ok(checker.includes(axis + ': var(--checker-size)'));
  }
  // The bar may adjust stacking offsets, but must not cap the discs themselves.
  for (const [, selector, body] of css.matchAll(/([^{}]*\.bar[\w-]*[^{}]*\s\.chk\s*)\{([^}]+)\}/g)) {
    assert.doesNotMatch(body, /\b(?:width|height|--checker-size)\s*:/, selector.trim());
  }
});

test('static checkers and landing animations leave opposing stacks separated', () => {
  const window = {};
  vm.runInNewContext(read('board-engine.js'), { window });
  for (const [checker, height, inset] of [[62, 480, 4], [28, 148, 1], [25, 340, 3], [60, 480, 15], [24, 340, 4], [32, 140, 6]]) {
    for (let count = 1; count <= 15; count++) {
      const gap = window.NarduBoardEngine.checkerStackGap(count, { checker, height, inset });
      assert.ok(count === 1 ? gap === 0 : gap > 0);
      assert.ok(inset + checker + gap * (count - 1) < height / 2);
    }
  }
});

test('dragged and bar checkers finish at the size and centre of the destination well', async () => {
  const diameter = 60, inset = 7.5;
  for (const [bottom, size] of [[false, diameter], [true, diameter], [false, 36], [true, diameter * 1.06]]) {
    const movingChecker = {
      style: {}, classList: { add() {}, remove() {} }, remove() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: size, height: size }),
    };
    const source = { querySelector: () => ({ lastElementChild: movingChecker }) };
    const target = {
      classList: { contains: cls => cls === 'bottom' && bottom },
      getBoundingClientRect: () => ({ left: 100, width: 75, top: 30, bottom: 270 }),
    };
    const window = {};
    vm.runInNewContext(read('board-engine.js'), {
      window, performance: { now: () => 0 }, requestAnimationFrame: frame => frame(200),
      document: {
        querySelector: selector => selector === '[data-point="25"]' ? source : target,
        getElementById: id => ({ getBoundingClientRect: () => id === 'board'
          ? { top: 30, height: 480 } : { width: diameter, height: inset } }),
      },
    });
    await window.NarduBoardEngine.animateCheckerMove({ from: 25, to: 23, movingChecker, durationMs: 120 });
    const [, x, y, scale] = movingChecker.style.transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/);
    assert.ok(Math.abs(+x + size / 2 - 137.5) < .001);
    assert.ok(Math.abs(+y + size / 2 - (bottom ? 232.5 : 67.5)) < .001);
    assert.ok(Math.abs(size * scale - diameter) < .001);
  }
});
