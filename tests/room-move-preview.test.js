'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function room(variant, roll) {
  const renders = [];
  const listeners = {};
  const board = { querySelector: () => null, addEventListener(type, callback) { listeners['board:' + type] = callback; } };
  const bear = { addEventListener() {} };
  const dice = { appendChild() {} };
  const label = {};
  const status = { dataset: {}, querySelector: () => label };
  const window = { addEventListener() {}, setTimeout };
  const store = { getItem: () => null, removeItem() {} };
  const context = vm.createContext({
    window, URL, location: new URL('https://example.test/room.html'),
    sessionStorage: store, localStorage: store, setInterval() {}, clearInterval() {},
    setTimeout, clearTimeout, console,
    document: {
      addEventListener(type, callback) { listeners[type] = callback; },
      getElementById: id => ({ board, 'bear-btn': bear, 'dice-row': dice })[id],
      createElement: () => ({}), querySelectorAll: () => [],
      querySelector: selector => selector === '[data-turn-status]' ? status : null,
      body: { classList: { remove() {} } },
    },
    NarduSound: { click() {}, prime() {}, bearOff() {}, move() {} },
    NarduBoardEngine: { renderDice() {}, usedDiceMask: () => [], animateCheckerMove: async () => {} },
  });
  const load = name => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', name), 'utf8'), context);
  load('opening-turn.js');
  load('game.js');
  const rules = window.NarduGame;
  const searches = [];
  const game = context.NarduGame = { ...rules };
  for (const name of ['bestMoveSequences', 'legalDestinations', 'hasAnyMoves']) {
    game[name] = (...args) => { searches.push(name); return rules[name](...args); };
  }
  load('game-controller.js');
  const controller = window.NarduController;
  controller.init({ mode: 'remote', variant, skipAutoStart: true, skipRemoteSync: true });
  controller.setRenderer(options => renders.push(options?.selectionOnly ? 'selection' : 'board'));
  const state = controller.getState();
  state.turn = 'white';
  rules.applyRoll(state, roll);
  return { controller, state, game, rules, searches, renders, listeners, bear, label, engine: context.NarduBoardEngine };
}

test('one search serves the dice, status, source selection, combined moves, and both bear-off controls', () => {
  const { controller, state, searches, renders, bear, label } = room('short', [1, 3]);
  state.points = {
    1: { color: 'white', count: 6 }, 4: { color: 'white', count: 6 },
    6: { color: 'white', count: 3 }, 12: { color: 'dark', count: 15 },
  };
  controller.render();
  controller.onPointClick(4);
  assert.equal(label.textContent, 'Выберите пункт или лоток');
  assert.deepEqual(Array.from(state.hints).sort(), [1, 3]);
  assert.equal(bear.disabled, false, '4→3→off is legal');
  controller.onPointClick(4);
  assert.match(label.textContent, /выберите шашку/);
  assert.equal(bear.disabled, true);
  state.turnClock.white += 1000;
  state.history.push({ roll: '1:3' });
  controller.onPointClick(6);
  assert.equal(label.textContent, 'Выберите пункт');
  assert.deepEqual(Array.from(state.fullHints), [2]);
  assert.equal(bear.disabled, true);
  assert.deepEqual(renders, ['board', 'selection', 'selection', 'selection']);
  assert.deepEqual(searches, ['bestMoveSequences']);
});

test('remaining dice, changed board, restored bar and head allowance invalidate cached destinations', () => {
  const { controller, state, searches } = room('short', [2, 6]);
  controller.onPointClick(8);
  assert.ok(state.hints.includes(6));
  controller.onPointClick(8);
  state.points[6] = { color: 'dark', count: 2 };
  controller.onPointClick(8);
  assert.ok(!state.hints.includes(6));
  controller.onPointClick(8);
  state.bar.white = 1;
  controller.onPointClick(8);
  assert.equal(state.selected, null);
  controller.onPointClick(25);
  assert.deepEqual(Array.from(state.hints), [23]);
  controller.onPointClick(25);
  state.dice = [6];
  controller.onPointClick(25);
  assert.equal(state.selected, null);
  assert.equal(searches.length, 4);

  const next = room('long', [3, 3, 3, 3]);
  assert.ok(next.rules.applyMove(next.state, 24, 3, { autoEnd: false }));
  next.controller.onPointClick(24);
  assert.equal(next.state.selected, 24);
  next.controller.onPointClick(24);
  next.state.firstMoveDone.white = true;
  next.controller.onPointClick(24);
  assert.equal(next.state.selected, null);
  assert.equal(next.searches.length, 2);
});

test('a drag cannot reuse pointerdown destinations after a remote position change', () => {
  const { listeners, state, renders, searches } = room('short', [2, 6]);
  const checker = { cloneNode: () => ({}), getBoundingClientRect: () => ({}) };
  const point = {
    dataset: { point: '8' }, closest: () => ({}),
    querySelector: () => ({ lastElementChild: checker }),
  };
  const down = { target: { closest: () => point }, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} };
  listeners.pointerdown(down);
  state.bar.white = 1;
  listeners.pointermove({ ...down, clientY: 12 });
  assert.equal(state.selected, null);
  assert.deepEqual(renders, []);
  assert.equal(searches.length, 2);
});

test('cached highlights cannot authorize a rejected move', async () => {
  const { controller, state, game, renders } = room('short', [2, 6]);
  let commits = 0;
  game.applyMove = () => { commits++; return false; };
  controller.onPointClick(8);
  controller.onPointClick(6);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(commits, 1);
  assert.deepEqual(Array.from(state.dice), [2, 6]);
  assert.equal(state.points[8].count, 3);
  assert.equal(state.turnMoves.length, 0);
  assert.deepEqual(renders, ['selection', 'board']);
});

test('a tap on an empty point reaches the board listener exactly once', async () => {
  const { listeners, state, controller } = room('short', [2, 1]);
  controller.onPointClick(24);
  const event = { target: { closest: selector => selector === '[data-point]' ? { dataset: { point: '23' } } : null } };
  listeners['board:click'](event);
  listeners.click(event);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.points[23].count, 1);
  assert.equal(state.turnMoves.length, 1);
  assert.deepEqual(Array.from(state.dice), [2]);
});

test('a fresh tap immediately after selecting a checker can bear it off without a delay', async () => {
  const { listeners, state, label } = room('short', [1, 3]);
  state.points = {
    1: { color: 'white', count: 6 }, 4: { color: 'white', count: 6 },
    6: { color: 'white', count: 3 }, 12: { color: 'dark', count: 15 },
  };
  const checker = { cloneNode: () => ({}), getBoundingClientRect: () => ({}) };
  const source = {
    dataset: { point: '1' }, closest: () => ({}),
    querySelector: () => ({ lastElementChild: checker }),
  };
  const tap = { target: { closest: () => source }, pointerId: 1, preventDefault() {}, stopPropagation() {} };
  listeners.pointerdown(tap);
  listeners.pointerup(tap);
  listeners.click(tap);
  assert.equal(state.selected, 1, 'the compatibility click must not unselect the point');
  assert.equal(label.textContent, 'Нажмите на лоток');
  const tray = { classList: { contains: cls => cls === 'white' } };
  const second = { ...tap, target: { closest: selector => selector === '.bear-track' ? tray : null } };
  listeners.pointerdown(second);
  listeners.pointerup(second);
  listeners.click(second);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.off.white, 1);
  assert.deepEqual(Array.from(state.dice), [3]);
});

test('the animation lands on the stack for a friendly point and in the well for a hit', async () => {
  for (const hit of [false, true]) {
    const { controller, state, engine } = room('short', [2, 6]);
    if (hit) {
      state.points[13].count += state.points[6].count;
      state.points[19].count--;
      state.points[6] = { color: 'dark', count: 1 };
    }
    const landings = [];
    engine.animateCheckerMove = async move => { landings.push(move.destinationCount); };
    controller.onPointClick(8);
    controller.onPointClick(6);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(landings, [hit ? 0 : 5]);
    assert.equal(state.points[6].count, hit ? 1 : 6);
    assert.equal(state.bar.dark, hit ? 1 : 0);
  }
});
