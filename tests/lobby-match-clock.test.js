'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const NarduCube = require('../doubling-cube');
const lobby = fs.readFileSync(require.resolve('../index.html'), 'utf8');
const app = fs.readFileSync(require.resolve('../app'), 'utf8');

function part(src, start, end) {
  const from = src.indexOf(start), to = src.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return src.slice(from, to);
}

function element() {
  return {
    value: '', dataset: {}, validity: {}, handlers: {},
    classList: { toggle() {} }, setAttribute() {}, removeAttribute() {}, querySelector: element,
    addEventListener(event, callback) { this.handlers[event] = callback; },
    replaceChildren(...options) { this.options = options; this.value = options[0].value; },
  };
}

function harness(variant, opponent) {
  let language = 'ru', posted;
  const ids = {}, currentLang = () => language;
  const appContext = vm.createContext({ currentLang });
  vm.runInContext(part(app, 'const dicts =', 'const serverMessageTranslations =')
    + part(app, 'function t(key,', 'function translateServerMessage('), appContext);
  const context = vm.createContext({
    NarduCube, URLSearchParams, location: {}, window: element(),
    document: {
      getElementById(id) { return ids[id] ||= element(); },
      querySelector: element, querySelectorAll: () => [],
    },
    Option: class { constructor(text, value) { Object.assign(this, { text, value }); } },
    tt: appContext.t, NarduApp: {
      currentLang, formatMatchTarget: appContext.formatMatchTarget, formatMatchClock: appContext.formatMatchClock,
      persistBotGameConfig(settings) { posted = settings; }, safeStorageSet() {},
    },
    NarduRooms: { async createRoom(settings) { posted = settings; return {room: {...settings, code: 'TEST-TIME'}}; } },
    ensureLobbyCleanup: async () => ({ ok: true }), loadActiveRoomWithTimeout: async () => null,
    userName() {}, userRating() {}, userId() {}, userRatingEligible() {}, markLobbyRoomActive() {},
    isRoomHost: () => false, isRoomParticipant: () => false, ratingMeta: () => '',
  });
  vm.runInContext(part(lobby, 'const ACTIVE_ROOM_KEY =', 'let playerRooms =')
    + part(lobby, 'function escapeHtml(', 'function goToExistingPlayerRoom(')
    + part(lobby, 'function row(', 'function renderTables(')
    + part(lobby, 'const createGamePanel =', '\n  syncCreatePanel();')
    + 'globalThis.state = createState;', context);
  Object.assign(context.state, { variant, opponent });
  const select = ids['create-match-clock'], target = ids['create-match-target'];
  select.value = '0';
  context.syncCreatePanel();
  return {
    context, select, target, summary: ids['create-game-summary'],
    choose(value) { select.value = value; select.handlers.change(); },
    setLanguage(value) { language = value; context.syncCreatePanel(); },
    submit: () => ids['create-game-form'].handlers.submit({ preventDefault() {} }),
    posted: () => posted,
  };
}

for (const variant of ['long', 'short']) {
  const presets = variant === 'short'
    ? ['3/120', '3/180', '5/300', '7/840', '9/1080']
    : ['3/120', '3/180', '5/300', '5/600', '7/840'];
  for (const opponent of ['player', 'bot']) test(variant + ' timed lobby presets for ' + opponent, async () => {
    for (const value of presets) {
      const h = harness(variant, opponent);
      assert.deepEqual(h.select.options.map(o => o.value), ['0', ...presets]);
      assert.equal(h.context.state.matchClockSeconds, 0);
      h.choose(value);
      const [target, seconds] = value.split('/').map(Number);
      assert.equal(h.target.value, String(target));
      assert.ok(h.summary.textContent.includes(seconds / 60 + ' мин + 8 с'));
      h.setLanguage('en');
      assert.equal(h.select.value, value);
      assert.ok(h.summary.textContent.includes(seconds / 60 + ' min + 8 s'));
      const submission = h.submit();
      h.choose('0'); // The in-flight request must keep the original settings.
      await submission;
      assert.equal(h.posted().matchClockSeconds, seconds);
      assert.equal(h.posted().matchTarget, target);
      const query = new URL(h.context.location.href, 'https://test.invalid/').searchParams;
      assert.equal(query.get('matchTarget'), String(target));
      assert.equal(query.get('matchClockSeconds'), String(seconds));
      assert.match(h.context.row({ ...h.posted(), roomCode: 'TEST-TIME' }), /class="table-clock"/);
    }
  });
}

test('changing the target or variant clears only incompatible presets', async () => {
  const h = harness('long', 'player');
  h.choose('5/300');
  h.context.state.variant = 'short';
  h.context.syncCreatePanel();
  assert.equal(h.select.value, '5/300');
  h.choose('9/1080');
  h.context.state.variant = 'long';
  h.context.syncCreatePanel();
  assert.equal(h.select.value, '0');
  assert.equal(h.target.value, '9');
  h.choose('3/180');
  h.target.value = '11';
  h.target.handlers.input();
  assert.equal(h.select.value, '0');
  assert.doesNotMatch(h.summary.textContent, /мин/);
  await h.submit();
  assert.equal(h.posted().matchClockSeconds, 0);
  assert.equal(h.posted().matchTarget, 11);
  assert.doesNotMatch(h.context.row({ ...h.posted(), roomCode: 'TEST-TIME' }), /class="table-clock"/);
});

test('a clock is tied to its selected target even when different targets offer the same time', () => {
  const h = harness('short', 'player');
  h.context.NarduCube = { clockOptions: (_, target) => [3, 5].includes(target) ? [300] : [] };
  h.setLanguage('en');
  h.choose('5/300');
  assert.equal(h.target.value, '5');
  h.target.value = '3';
  h.target.handlers.input();
  assert.equal(h.select.value, '0');
  assert.equal(h.context.state.matchClockSeconds, 0);
});

test('clearing the target after a timed selection restores unlimited untimed play', async () => {
  const h = harness('short', 'bot');
  h.choose('7/840');
  h.target.value = '';
  h.target.handlers.input();
  await h.submit();
  assert.equal(h.posted().matchTarget, null);
  assert.equal(h.posted().matchClockSeconds, 0);
});

test('whole-match forfeits show the target and their specific reason in live and archived results', () => {
  const context = vm.createContext({ window: { NarduCube }, currentLang: () => 'ru' });
  vm.runInContext(part(app, 'const dicts =', 'const serverMessageTranslations =')
    + part(app, 'function t(key,', 'function translateServerMessage('), context);
  const final = {
    phase: 'over', variant: 'short', winner: 'white',
    matchScore: { white: 7, dark: 3, target: 7, recordedWinner: 'white' },
    cubeMode: NarduCube.MODE, cube: { value: 2 },
  };
  for (const [event, ru, en] of [
    [{ matchTimeout: true, timeout: true }, 'Время на матч истекло', 'Match time expired'],
    [{ matchResign: true, resign: true }, 'Сдача матча', 'Match resignation'],
  ]) {
    const state = { ...final, history: [event, { opening: true }] };
    context.currentLang = () => 'ru';
    const live = context.gameResultSummary(state);
    assert.equal(live.points, 7);
    assert.equal(live.reason, ru);
    context.currentLang = () => 'en';
    const saved = context.gameResultSummary({ score: { finalState: state } });
    assert.equal(saved.points, 7);
    assert.equal(saved.reason, en);
    assert.equal(context.gameResultSummary({ ...state, matchScore: undefined }).points, null);
  }
  for (const [resultType, points] of [['koks', 3], ['mars', 2]]) {
    const game = { ...final, resultType, cubeMode: undefined, cube: undefined, history: [{ resign: true, gameResign: true }] };
    assert.equal(context.gameResultSummary(game).points, points);
    assert.equal(context.gameResultSummary({ ...game, cubeMode: final.cubeMode, cube: final.cube }).points, points * 2);
    const long = { ...game, variant: 'long' };
    assert.equal(context.gameResultSummary(long).points, 2);
    const archived = { score: { finalState: { ...long, cubeMode: final.cubeMode, cube: final.cube } } };
    assert.equal(context.gameResultSummary(archived.score.finalState).points, 4);
    assert.equal(context.gameResultSummary(archived).points, 4);
    assert.equal(archived.score.finalState.matchScore.white, 7);
  }
});
