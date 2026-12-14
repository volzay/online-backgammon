const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('lobby exposes the personal account link and message bell', () => {
  const lobby = read('index.html');
  assert.match(lobby, /href="settings\.html#account" data-i18n="nav_account">Личный кабинет/);
  assert.match(lobby, /href="settings\.html#messages" data-message-notification hidden/);
  assert.match(lobby, /data-message-notification-count/);
});

test('lobby exposes a translated sign-out button wired to the shared logout flow', () => {
  const lobby = read('index.html');
  const app = read('app.js');

  assert.match(lobby, /class="iconbtn lobby-logout"[^>]*data-logout/);
  assert.match(lobby, /data-i18n-aria="logout"[^>]*data-i18n-title="logout"/);
  assert.match(app, /querySelectorAll\('\[data-logout\]'\)[\s\S]*addEventListener\('click', \(\) => logout\(\)\)/);
});

test('message bell combines unread player and administrator messages', () => {
  const app = read('app.js');
  assert.match(app, /from\('friend_messages'\)[\s\S]*?eq\('to_user_id', userId\)[\s\S]*?is\('read_at', null\)/);
  assert.match(app, /from\('admin_player_messages'\)[\s\S]*?eq\('player_user_id', userId\)[\s\S]*?eq\('direction', 'admin'\)[\s\S]*?is\('read_at', null\)/);
  assert.match(app, /paintLobbyMessageIndicator\([\s\S]*friendResult[\s\S]*adminResult/);
  assert.match(app, /setInterval\(refreshLobbyMessageIndicator, 5000\)/);
  assert.match(app, /window\.NarduApp = \{[\s\S]*refreshLobbyMessageIndicator/);
});

function messagePage() {
  let requests = 0;
  const stored = new Map([['narduh-user', JSON.stringify({
    id: 'player-1', name: 'tester1', rating: 1, ratingEligible: false, guest: false,
  })]]);
  const badge = { textContent: '', hidden: true };
  const classes = new Set();
  const indicator = {
    title: '',
    querySelector: selector => selector === '[data-message-notification-count]' ? badge : null,
    classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) },
    setAttribute(name, value) { this[name] = value; },
  };
  const document = {
    readyState: 'loading',
    documentElement: { setAttribute() {}, style: { setProperty() {} } },
    querySelector: selector => selector === '[data-message-notification]' ? indicator : null,
    querySelectorAll: selector => selector === '[data-message-notification]' ? [indicator] : [],
    addEventListener() {},
  };
  const localStorage = {
    getItem: key => stored.get(key) || null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: key => stored.delete(key),
  };
  const queryFor = table => {
    const query = {
      select() { return query; },
      eq() { return query; },
      is() { return Promise.resolve({ count: table === 'friend_messages' ? 2 : 1, error: null }); },
    };
    return query;
  };
  const window = {
    addEventListener() {},
    NarduSupabase: {
      configured: () => true,
      client: async () => {
        requests++;
        return {
          auth: { getUser: async () => ({ data: { user: { id: 'player-1' } }, error: null }) },
          from: queryFor,
        };
      },
    },
  };
  window.window = window;
  const context = {
    window, document, localStorage,
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    location: { href: '' }, console, Date, Math, JSON,
    setInterval() { return 1; }, CustomEvent: class {},
  };
  context.globalThis = window;
  vm.createContext(context);
  vm.runInContext(read('app.js'), context, { filename: 'app.js' });

  context.NarduApp = window.NarduApp;
  function switchToGuest() {
    const guestId = 'guest:sha256:' + '1'.repeat(64);
    stored.set('narduh-guest-credential-v1', JSON.stringify({ version: 1, guestId, proof: 'gproof:' + '2'.repeat(64) }));
    stored.set('narduh-user', JSON.stringify({ id: guestId, name: 'Guest1234', guest: true }));
  }
  return { context, badge, classes, indicator, requests: () => requests, switchToGuest };
}

test('message bell works without email and independently of rating eligibility', async () => {
  const { context: { NarduApp }, indicator, badge, classes } = messagePage();
  assert.equal(NarduApp.isRegisteredUser(), true);
  assert.equal(NarduApp.isRegisteredUser({ id: 'guest:legacy' }), false);
  assert.equal(NarduApp.isRegisteredUser(null), false);
  await NarduApp.refreshLobbyMessageIndicator();
  assert.equal(indicator.hidden, false);
  assert.equal(badge.textContent, '3');
  assert.equal(badge.hidden, false);
  assert.equal(indicator['aria-label'], 'Новых сообщений: 3');
  assert.equal(classes.has('has-unread'), true);
});

test('switching to a guest hides the bell and prevents new requests even with a cached session', async () => {
  const { context: { NarduApp }, indicator, badge, classes, requests, switchToGuest } = messagePage();
  await NarduApp.refreshLobbyMessageIndicator();
  assert.equal(requests(), 1);
  switchToGuest();
  assert.equal(NarduApp.getUser().guest, true);
  await NarduApp.refreshLobbyMessageIndicator();
  assert.equal(indicator.hidden, true);
  assert.equal(badge.hidden, true);
  assert.equal(classes.has('has-unread'), false);
  assert.equal(requests(), 1);
});

test('account links and stale message handlers cannot give a guest chat or microphone access', async () => {
  const { context, requests, switchToGuest } = messagePage();
  const settings = read('settings.html');
  assert.match(settings, /id="messages" data-registered-only hidden/);
  assert.match(settings, /href="#messages" class="settings-nav-link" data-registered-only hidden/);
  const elements = [{}, {}, {}];
  const subtitle = { dataset: {} };
  const replaced = [];
  const selected = [];
  const frames = [];
  let recordings = 0;
  Object.assign(context, {
    document: {
      querySelector: () => subtitle,
      querySelectorAll: selector => selector === '[data-registered-only]' ? elements : [],
      getElementById: () => ({}),
    },
    accountState: { session: { id: context.NarduApp.getUser().id }, selectedFriendId: 'stale-friend', adminMessageAdminId: 'stale-admin' },
    tr: key => key, setActiveSettingsNav: hash => selected.push(hash),
    requestAnimationFrame: callback => frames.push(callback),
    friendRecording: false, friendRecStarting: false,
    navigator: { mediaDevices: { getUserMedia() { recordings++; } } },
  });
  context.window.history = { replaceState: (state, title, hash) => replaced.push(hash) };
  context.window.MediaRecorder = class {};
  for (const name of [
    'registeredUser', 'currentUser', 'isActiveSession', 'accountApi', 'syncAccountAccess', 'parentSettingsHash', 'activateSettingsHash',
    'startFriendRecording', 'sendFriendMessage', 'sendFriendVoiceBlob', 'sendAdminReply',
    'loadMessages', 'loadAdminMessages', 'supabaseAccountContext',
  ]) {
    const match = settings.match(new RegExp('^(?:async )?function ' + name + '\\(.*?^\\}', 'ms'));
    assert.ok(match, name);
    vm.runInContext(match[0], context);
  }
  context.syncAccountAccess();
  assert.ok(elements.every(el => el.hidden === false));
  context.activateSettingsHash('#messages');
  assert.equal(selected.pop(), '#messages');
  assert.equal(frames.length, 1);
  frames.pop();

  let release, stops = 0;
  context.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { release = resolve; });
  const pendingRecording = context.startFriendRecording();
  switchToGuest();
  release({ getTracks: () => [{ stop() { stops++; } }] });
  await pendingRecording;
  assert.equal(stops, 1);
  context.navigator.mediaDevices.getUserMedia = () => { recordings++; };
  context.syncAccountAccess();
  assert.ok(elements.every(el => el.hidden));
  for (const hash of ['#messages', '#friend-messages', '#admin-messages', '#friends']) {
    context.activateSettingsHash(hash);
    assert.equal(selected.pop(), '#account');
    assert.equal(replaced.pop(), '#account');
    assert.equal(context.accountState.adminThreadOpened, false);
  }
  context.activateSettingsHash('#history');
  assert.equal(selected.pop(), '#history');
  assert.equal(frames.length, 0);
  await context.loadMessages('stale-friend');
  await context.loadAdminMessages();
  await context.sendFriendMessage({ text: 'test' });
  await context.startFriendRecording();
  await context.sendFriendVoiceBlob({ type: 'audio/webm' }, 1000);
  await context.sendAdminReply({ preventDefault() {} });
  await assert.rejects(context.supabaseAccountContext(), /account_login_again/);
  await assert.rejects(context.accountApi('/api/account/messages'), /account_login_again/);
  assert.equal(recordings, 0);
  assert.equal(requests(), 0);
});
