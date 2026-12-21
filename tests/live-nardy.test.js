const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const scenes = [...read('room.html').matchAll(/data-live-background="([^"]+)"/g)].map(([, name]) => name);

function fixture() {
  const handlers = new Map();
  const element = () => ({
    dataset: {},
    setAttribute(key, value) { this[key] = value; },
    addEventListener(type, cb) { handlers.set(this, { ...handlers.get(this), [type]: cb }); },
    emit(type, e) { handlers.get(this)[type](e); },
  });
  const actions = [];
  const buttons = scenes.map(name => {
    const button = element();
    button.dataset.liveBackground = name;
    return button;
  });
  const menu = element(), note = element(), media = element();
  media.matches = false;
  menu.querySelectorAll = () => buttons;
  menu.querySelector = () => note;
  const board = element(), dice = element(), checkers = element();
  const document = Object.assign(element(), {
    getElementById: id => ({ board, 'live-dice': dice, 'live-checkers': checkers })[id],
    querySelector: () => menu,
  });
  const window = Object.assign(element(), {
    userId: 'player-1',
    NarduApp: { getUser: () => ({ id: window.userId }) },
    NarduLiveEffects: {
      wave: () => actions.push('wave'),
      attachFeet: () => actions.push('run'),
      clearDice: () => actions.push('clear-dice'),
      clearFeet: () => actions.push('clear-feet'),
    },
    matchMedia: () => media,
  });
  const saved = new Map();
  const localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  vm.runInNewContext(read('live-nardy.js'), { document, window, localStorage });
  function animate() {
    actions.length = 0;
    window.NarduLive.wave();
    window.NarduLive.attachFeet();
    return [...actions];
  }
  return { window, document, media, note, saved, localStorage, board, dice, checkers, buttons, actions, animate };
}

test('all eight photos have local previews and both board sizes', () => {
  assert.deepEqual(scenes, ['plain', 'palms', 'sun', 'dusk', 'beach', 'tower', 'lights', 'arch', 'liner']);
  const css = read('room.css');
  const { board, buttons, saved } = fixture();
  for (const button of buttons.slice(1)) {
    const scene = button.dataset.liveBackground;
    button.emit('click');
    assert.equal(board.dataset.liveScene, scene);
    assert.equal(JSON.parse(saved.get('narduh-live:player-1')).scene, scene);
    for (const suffix of ['', '-small', '-thumb']) {
      const file = 'board-photos/' + scene + suffix + '.webp';
      assert.ok(css.includes(file), file);
      assert.equal(fs.readFileSync(path.join(__dirname, '..', file)).toString('ascii', 8, 12), 'WEBP', file);
    }
  }
});

test('retired photos revert to the classic board without disabling live animations', () => {
  const { window, saved, board, buttons, animate } = fixture();
  const key = 'narduh-live:player-1';
  for (const scene of ['sea', 'mill', 'sunset']) {
    saved.set(key, JSON.stringify({ scene, dice: true, checkers: true }));
    window.emit('storage', { key });
    assert.equal(board.dataset.liveScene, undefined);
    assert.equal(buttons[0]['aria-pressed'], 'true');
    assert.deepEqual(animate(), ['wave', 'run']);
  }
});

test('live visuals default off, save independently and follow the current player', () => {
  const { window, board, dice, checkers, buttons, saved, animate } = fixture();
  assert.deepEqual(animate(), []);
  assert.equal(saved.size, 0);
  assert.equal(board.dataset.liveScene, undefined);
  dice.checked = true;
  dice.emit('change');
  assert.deepEqual(animate(), ['wave']);
  buttons[2].emit('click');
  checkers.checked = true;
  checkers.emit('change');
  assert.deepEqual(animate(), ['wave', 'run']);
  assert.deepEqual(buttons.filter(b => b['aria-pressed'] === 'true'), [buttons[2]]);
  assert.equal(board.dataset.liveScene, 'sun');
  dice.checked = false;
  dice.emit('change');
  assert.deepEqual(animate(), ['run']);
  assert.deepEqual(JSON.parse(saved.get('narduh-live:player-1')), { scene: 'sun', dice: false, checkers: true });
  window.userId = 'player-2';
  window.emit('storage', { key: 'narduh-user' });
  assert.deepEqual(animate(), []);
  assert.equal(board.dataset.liveScene, undefined);
  window.userId = 'player-1';
  window.emit('pageshow', { persisted: true });
  assert.deepEqual(animate(), ['run']);
  assert.equal(board.dataset.liveScene, 'sun');
  buttons[0].emit('click');
  assert.equal(board.dataset.liveScene, undefined);
});

test('motion reduction, rotation and backgrounding clean up temporary effects without losing choices', () => {
  const { window, document, media, note, saved, dice, checkers, board, actions, animate } = fixture();
  const key = 'narduh-live:player-1';
  saved.set(key, JSON.stringify({ dice: true, checkers: true, scene: 'palms' }));
  window.emit('storage', { key });
  assert.deepEqual(animate(), ['wave', 'run']);
  actions.length = 0;
  window.emit('resize');
  assert.deepEqual(actions, ['clear-dice', 'clear-feet']);
  actions.length = 0;
  document.hidden = true;
  document.emit('visibilitychange');
  assert.deepEqual(actions, ['clear-dice', 'clear-feet']);
  assert.deepEqual(animate(), []);
  document.hidden = false;
  media.matches = true;
  media.emit('change');
  assert.ok(dice.disabled && checkers.disabled && !note.hidden);
  assert.deepEqual(animate(), []);
  assert.equal(board.dataset.liveScene, 'palms');
  media.matches = false;
  media.emit('change');
  assert.deepEqual(animate(), ['wave', 'run']);
});

test('corrupt preferences never select an external scene and storage failure permits local play', () => {
  const { window, saved, board, localStorage, buttons, checkers, animate } = fixture();
  const key = 'narduh-live:player-1';
  for (const value of ['{', '{"scene":"https://example.com","checkers":"1","dice":42}']) {
    saved.set(key, value);
    window.emit('storage', { key });
    assert.equal(board.dataset.liveScene, undefined);
    assert.deepEqual(animate(), []);
  }
  localStorage.setItem = () => { throw Error('unavailable'); };
  buttons[3].emit('click');
  checkers.checked = true;
  checkers.emit('change');
  assert.deepEqual(animate(), ['run']);
  assert.equal(board.dataset.liveScene, 'dusk');
});

test('running checkers use the same duration and landing coordinates as classic checkers', async () => {
  const positions = [];
  for (const mode of ['classic', 'live', 'interrupted']) {
    const times = [0, 100, 200, 300, 400, 500, 600, 620];
    const steps = [];
    let removed = 0;
    const checker = {
      style: {}, classList: { add() {}, remove() {} }, remove() {},
      getBoundingClientRect: () => ({ left: 90, top: 100, width: 40, height: 40 }),
    };
    const source = { querySelector: () => ({ lastElementChild: checker }) };
    const dest = {
      classList: { contains: () => false },
      getBoundingClientRect: () => ({ left: 220, width: 60, top: 90, bottom: 290 }),
    };
    const window = {};
    if (mode !== 'classic') window.NarduLive = {
      clearDice() {},
      attachFeet: () => ({
        step(t) {
          if (mode === 'interrupted' && t > .5) throw Error('decoration unavailable');
          steps.push(t);
        },
        remove() { removed++; },
      }),
    };
    vm.runInNewContext(read('board-engine.js'), {
      window, performance: { now: () => 0 },
      requestAnimationFrame: frame => { assert.ok(times.length); frame(times.shift()); },
      document: {
        querySelector: selector => selector === '[data-point="8"]' ? source : dest,
        getElementById: id => ({ getBoundingClientRect: () => id === 'board'
          ? { top: 90, height: 400 } : { width: 40, height: 10 } }),
      },
    });
    const moved = await window.NarduBoardEngine.animateCheckerMove({ from: 8, to: 5, movingChecker: checker, durationMs: 620 });
    assert.equal(moved, true);
    assert.equal(times.length, 0);
    if (mode === 'live') assert.equal(steps.at(-1), 1);
    assert.equal(removed, mode === 'classic' ? 0 : 1);
    positions.push(checker.style.transform);
  }
  assert.equal(new Set(positions).size, 1);
});
