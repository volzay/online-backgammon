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
