'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = file => fs.readFileSync(require.resolve('../' + file), 'utf8');
const roomMarkup = read('room.html');
const room = {
  code: 'ROOM-CARD', status: 'joined', opponent: 'player', rollMode: 'manual',
  hostName: 'Анна', hostRegistered: true, hostRating: 1294,
  guestName: 'влад', guestRegistered: true, guestRating: 1530,
};

function setup({ host = true, user, getRoom = async () => ({ room }) } = {}) {
  const elements = {};
  for (const match of roomMarkup.matchAll(/data-(you|opp)-(name|side|tier|initial)\b/g)) {
    elements['[' + match[0] + ']'] = {};
  }
  const button = { addEventListener() {}, querySelector: () => null };
  const status = { dataset: {}, querySelector() { return this; } };
  const document = {
    addEventListener() {},
    getElementById(id) { return id === 'roll-btn' ? button : null; },
    querySelector(selector) { return selector === '[data-turn-status]' ? status : elements[selector] || null; },
    querySelectorAll(selector) { return elements[selector] ? [elements[selector]] : []; },
  };
  const userProfile = user || { name: host ? room.hostName : room.guestName, rating: host ? 1294 : 1530 };
  const lang = { current: 'ru' };
  const storage = { getItem: key => key === 'narduh-lang' ? lang.current : null, setItem() {}, removeItem() {} };
  const browser = {
    addEventListener() {}, dispatchEvent() {}, CustomEvent: class {},
    NarduRooms: { getRoom },
    NarduApp: {
      getUser: () => userProfile,
      isRatedUser: u => !u.guest && u.ratingEligible !== false,
      ratingTierFor: n => n >= 1500 ? 'Gold' : n >= 1200 ? 'Silver' : 'Bronze',
      tierLabel: t => lang.current === 'en' ? t : ({ Gold: 'Золото', Silver: 'Серебро', Bronze: 'Бронза' })[t],
    },
  };
  const location = new URL('https://example.test/room.html?opp=Fallback&oppR=2500&' + (host ? 'host=1' : 'guest=1'));
  const ctx = vm.createContext({ ...browser, document, URL, location, localStorage: storage, sessionStorage: storage,
    history: { replaceState() {} }, setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    requestAnimationFrame: cb => cb(), console });
  ctx.window = ctx;
  for (const file of ['game.js', 'opening-turn.js', 'individual-opening.js', 'game-controller.js']) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  const game = ctx.NarduController;
  const init = async opts => {
    game.init({ mode: 'remote', playerColor: host ? 'white' : 'dark', roomCode: room.code,
      skipAutoStart: true, skipRemoteSync: true, ...opts });
    await new Promise(resolve => setImmediate(resolve));
  };
  const field = key => elements['[data-' + key + ']'];
  return { init, game, field, lang, button, status, userProfile, ctx };
}

function waitingHostURL(variant, doublingCube, returning) {
  const lobby = read('index.html');
  const from = returning ? lobby.indexOf('function goToExistingPlayerRoom(')
    : lobby.indexOf('markLobbyRoomActive(room);', lobby.indexOf('await NarduRooms.createRoom('));
  const to = lobby.indexOf(returning ? 'function goToExistingBotRoom(' : '\n  });', from);
  const context = {
    room: { code: room.code, hostUserId: 'host', status: 'waiting', variant, doublingCube },
    location: {}, URLSearchParams, tt: key => key, userId: () => 'host', markLobbyRoomActive() {},
    ACTIVE_ROOM_KEY: 'active', CREATE_GAME_KEY: 'created', NarduApp: { safeStorageSet() {} },
  };
  vm.runInNewContext(lobby.slice(from, to) + (returning ? '\ngoToExistingPlayerRoom(room, { invitation: true });' : ''), context);
  return new URL(context.location.href, 'https://example.test/');
}

function openWaitingBoard(url, storedRoom = null) {
  const { ctx, game } = setup();
  vm.runInContext(read('doubling-cube.js'), ctx);
  let cube = null;
  const bar = {
    querySelector: selector => selector === '.doubling-cube' ? cube : null,
    appendChild(node) { cube = node; },
  };
  const board = {
    classList: { toggle() {} },
    querySelector: selector => selector === ':scope > .bar' ? bar : null,
  };
  const get = ctx.document.getElementById;
  ctx.document.getElementById = id => id === 'board' ? board : get(id);
  ctx.document.createElement = () => ({
    dataset: {}, style: { setProperty(key, value) { this[key] = value; } },
    addEventListener() {}, setAttribute() {}, remove() { cube = null; },
  });
  const roomCode = url.searchParams.get('room');
  Object.assign(ctx, {
    location: url, roomUrl: url, roomCode, displayRoomCode: roomCode, localPlayerColor: 'white',
    isWaitingHost: url.searchParams.get('waiting') === '1' && url.searchParams.get('host') === '1',
    isSpectatorRoom: false, practiceRoom: false, waitingRoomExitStarted: false,
    ACTIVE_ROOM_KEY: 'active', CREATE_GAME_KEY: 'created',
    localStorage: { getItem: key => key === 'active' ? JSON.stringify(storedRoom) : null },
  });
  vm.runInContext(roomMarkup.slice(roomMarkup.indexOf('function storedActiveRoom()'), roomMarkup.indexOf('function readStaleRoomCodes()')), ctx);
  vm.runInContext(roomMarkup.slice(roomMarkup.indexOf('NarduController.init({'), roomMarkup.indexOf('watchWaitingRoom();')), ctx);
  return { game, cube: () => cube, poll(room) {
    ctx.NarduRooms.getRoom = async () => ({ room });
    return ctx.activeRoom();
  } };
}

for (const variant of ['short', 'long']) {
  test(`${variant}: both lobby paths show the optional centered cube immediately while waiting`, () => {
    for (const returning of [false, true]) for (const enabled of [true, false]) {
      const url = waitingHostURL(variant, enabled, returning);
      assert.equal(url.searchParams.get('doublingCube'), String(enabled));
      const { game, cube } = openWaitingBoard(url, { code: room.code, doublingCube: !enabled });
      assert.equal(game.getState().phase, 'waiting');
      assert.equal(game.getState().turn, null);
      if (!enabled) {
        assert.equal(cube(), null);
        continue;
      }
      assert.equal(cube().textContent, '64');
      assert.equal(cube().dataset.owner, 'center');
      assert.equal(cube().style['--cube-position'], '50%');
      assert.equal(cube().disabled, true);
    }
  });
}

test('waiting cube falls back to storage and only accepts a matching waiting room with a boolean setting', async () => {
  const url = waitingHostURL('long', true, false);
  url.searchParams.delete('doublingCube');
  const waiting = { code: room.code, status: 'waiting', doublingCube: true };
  assert.equal(openWaitingBoard(url, { ...waiting, code: 'OTHER-ROOM' }).cube(), null);
  const { game, cube, poll } = openWaitingBoard(url, waiting);
  const initial = cube();
  assert.equal(initial.textContent, '64');
  for (const patch of [{ code: 'OTHER-ROOM' }, { status: 'joined' }, { doublingCube: undefined }, { doublingCube: 'false' }]) {
    await poll({ ...waiting, doublingCube: false, ...patch });
    assert.equal(cube(), initial);
  }
  await poll({ ...waiting, doublingCube: false });
  assert.equal(cube(), null);
  await poll(waiting);
  assert.equal(cube().textContent, '64');
  assert.equal(cube().disabled, true);
  assert.equal(game.getState().phase, 'waiting');
});

test('the roles of host and joining player show the correct public opponent and own profile', async () => {
  for (const host of [true, false]) {
    const { init, game, field, lang, userProfile } = setup({ host });
    await init();
    const white = host ? 'you' : 'opp';
    const dark = host ? 'opp' : 'you';
    assert.equal(field(white + '-name').textContent, room.hostName);
    assert.equal(field(dark + '-name').textContent, room.guestName);
    assert.equal(field(white + '-initial').textContent, 'А');
    assert.equal(field(dark + '-initial').textContent, 'В');
    assert.equal(field(white + '-side').textContent, 'Белые · 1294');
    assert.equal(field(dark + '-side').textContent, 'Тёмные · 1530');
    assert.equal(field(white + '-tier').textContent, 'Серебро');
    assert.equal(field(dark + '-tier').className, 'tier-pill gold');
    lang.current = 'en';
    userProfile.rating = 1100;
    game.render();
    assert.equal(field('you-tier').textContent, 'Bronze');
    assert.equal(field('opp-tier').textContent, host ? 'Gold' : 'Silver');
    assert.equal(field('opp-side').textContent, host ? 'Dark · 1530' : 'White · 1294');
    await init({ freshGame: true });
    assert.equal(field('opp-tier').textContent, host ? 'Gold' : 'Silver');
  }
});

test('hidden and unregistered ratings do not fall back to the URL rating or a default tier', async () => {
  for (const guest of [
    { guestRegistered: false }, { guestRating: null }, { guestRatingEligible: false },
    { guestRating: 0 }, { guestRegistered: undefined },
  ]) {
    const { init, field } = setup({ getRoom: async () => ({ room: { ...room, ...guest } }) });
    await init();
    assert.equal(field('opp-side').textContent, 'Тёмные');
    assert.equal(field('opp-tier').hidden, guest.guestRegistered !== false);
    assert.equal(field('opp-tier').textContent, guest.guestRegistered === false ? 'Без рейтинга' : '');
  }
});

test('waiting, practice and anonymous player cards cannot inherit a previous opponent rating', async () => {
  const { init, field, game, lang } = setup({ user: { name: 'Guest1234', guest: true, rating: 2000 } });
  await init();
  assert.equal(field('you-tier').textContent, 'Без рейтинга');
  assert.equal(field('you-side').textContent, 'Белые');
  assert.equal(field('opp-tier').textContent, 'Золото');
  await init({ waiting: true });
  assert.equal(field('opp-initial').textContent, '–');
  assert.equal(field('opp-tier').hidden, true);
  assert.equal(field('opp-name').textContent, 'Ожидание соперника');
  await init({ practice: true });
  assert.equal(field('opp-name').textContent, 'Бот');
  assert.equal(field('opp-initial').textContent, 'Б');
  lang.current = 'en';
  game.render();
  assert.equal(field('opp-name').textContent, 'Bot');
  assert.equal(field('opp-initial').textContent, 'B');
  assert.equal(field('opp-tier').textContent, 'Unrated');
});

test('manual shared dice only invite the host to roll, and a pending individual die never prompts a disabled button', async () => {
  for (const host of [true, false]) {
    const { init, game, button, status } = setup({ host });
    await init();
    assert.equal(button.disabled, !host);
    assert.equal(status.textContent, host ? 'Нажмите «Бросить кубики» под доской' : 'Ждём броска создателя комнаты');
    const state = game.getState();
    state.individualOpening = 'individual-v1';
    game.render();
    assert.equal(button.disabled, true);
    assert.doesNotMatch(status.textContent, /Нажмите/);
    game.receiveRemoteState(structuredClone(state), 1);
    assert.equal(button.disabled, false);
    assert.equal(status.textContent, 'Нажмите «Бросить свой кубик» под доской');
    game.getState().individualDice = [{ request: { color: host ? 'white' : 'dark' } }];
    game.render();
    assert.equal(button.disabled, true);
    assert.equal(status.textContent, 'Ваш кубик брошен. Ждём кубик соперника');
  }
});

test('a late room response cannot overwrite a new opponent or expose an out-of-date tier', async () => {
  let complete;
  const old = new Promise(resolve => { complete = resolve; });
  const next = { ...room, code: 'NEXT-CARD', guestName: 'Никита', guestRating: null };
  const { init, field } = setup({ getRoom: code => code === room.code ? old : { room: next } });
  await init();
  assert.equal(field('opp-tier').hidden, true);
  assert.equal(field('opp-side').textContent, 'Тёмные');
  await init({ roomCode: next.code });
  complete({ room });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(field('opp-name').textContent, 'Никита');
  assert.equal(field('opp-tier').hidden, true);
  assert.equal(field('opp-side').textContent, 'Тёмные');
});
