const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'settings.html'), 'utf8');
const block = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
const guest = { id: 'guest:one', guest: true };
const player = { id: 'player', ratingEligible: false };
const flush = () => new Promise(resolve => setImmediate(resolve));

function cabinet(user = guest) {
  const events = {};
  const intervals = new Map();
  const calls = [];
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {
      dataset: {}, hidden: true, value: '', replaceChildren() {}, closest: () => null,
      classList: { toggle() {} },
    });
    return nodes.get(id);
  };
  const listen = (type, cb) => { events[type] = cb; };
  const context = vm.createContext({
    window: { addEventListener: listen, matchMedia: () => ({ matches: false }) },
    document: {
      addEventListener: listen, visibilityState: 'visible', getElementById: get, querySelector: get,
      querySelectorAll: sel => sel === '[data-registered-only]' ? [get('messages'), get('friends')] : [],
    },
    NarduApp: {
      getUser: () => user, setUser: next => { user = next; }, paintUser() {},
      isRegisteredUser: (u = user) => Boolean(u?.id && !u.guest && !u.id.startsWith('guest:')),
      redirectForAuthError: () => calls.push('redirect'), translateServerMessage: text => text,
    },
    setInterval(fn, ms) { intervals.set(fn, ms); return fn; },
    clearInterval: id => intervals.delete(id), clearTimeout() {},
    tr: key => key, URLSearchParams, location: { hash: '#account' }, newChatMessageId: () => 'test-id',
    async touchAccountPresence() {}, activateSettingsHash() {}, repaintAccountLanguage() {},
    fallbackProfile: () => ({ user, friends: [] }), mergeGames: () => [],
    renderAccount() {
      context.syncAccountAccess();
      context.renderFriends(context.state.profile.friends);
    },
    escapeHtml: String, bindFriendRows() {}, formatFriendMeta: () => '',
    supabaseAccountMode: () => false, adminThreadCanBeRead: () => false, friendThreadCanBeRead: () => false,
    loadAdminMessages: () => calls.push('admin'), renderMessages: () => calls.push('thread'),
    async fetch(url) {
      calls.push(url);
      const data = { user, friends: [{ id: 'friend', name: 'Friend' }] };
      return { ok: true, json: async () => data };
    },
  });
  const functions = ['syncAccountAccess', 'renderFriends', 'toggleMessageForm', 'loadMessages',
    'paintFriendMessageCount', 'stopFriendMicPointer', 'stopFriendRecording', 'startFriendRecording',
    'paintFriendSending', 'sendFriendMessage', 'paintFriendRecording', 'sendFriendVoiceBlob', 'loadAccountProfile', 'showAccountNotice'];
  context.window.NarduApp = context.NarduApp;
  context.NarduApp.onGameResultSaved = callback => {
    events.saved = callback;
    return () => { delete events.saved; };
  };
  vm.runInContext([
    block('const accountState =', 'let accountPresenceTouchAt'), 'this.state = accountState;',
    block('const friendMessageInput =', 'function paintFriendMessageCount'),
    ...functions.map(name => page.match(new RegExp('^(?:async )?function ' + name + '\\(.*?^\\}', 'ms'))[0]),
    block('function clearAccountMessages()', 'let toastT;'),
  ].join('\n'), context);
  return {
    context, events, calls, get, intervals,
    change(next, event = 'storage') { user = next; events[event]({ key: 'narduh-user' }); },
    timers: () => [...intervals.values()].filter(ms => ms === 4000 || ms === 5000),
    select() {
      context.state.selectedFriendId = 'friend';
      return context.loadMessages('friend');
    },
  };
}

test('a guest cabinet activates chat on cross-tab login and polls each thread only once', async () => {
  const { get, change, events, calls, timers, intervals, select, context } = cabinet();
  assert.equal(get('messages').hidden, true);
  assert.deepEqual(timers(), []);
  assert.deepEqual(calls, []);
  change(player);
  assert.equal(get('messages').hidden, false);
  assert.equal(get('guest-account-cta').hidden, true);
  assert.equal(get('friend-mic-btn').disabled, true);
  assert.deepEqual(timers(), [4000, 5000]);
  await flush();
  assert.equal(context.state.profile.user.id, player.id);
  assert.equal(context.state.selectedFriendId, null);
  await select();
  for (const id of ['friend-mic-btn', 'friend-message-input', 'friend-emoji-btn']) {
    assert.equal(get(id).disabled, false);
  }
  get('friend-message-input').value = 'draft';
  const originalTimers = [...intervals.keys()];
  change({ ...player, rating: 1500 });
  events.focus();
  events.pageshow();
  events.visibilitychange();
  assert.deepEqual([...intervals.keys()], originalTimers);
  assert.equal(get('friend-message-input').value, 'draft');
  assert.equal(calls.filter(url => url.startsWith('/api/account/profile')).length, 1);
  calls.length = 0;
  for (const [fn, ms] of intervals) if (ms <= 5000) fn();
  await flush();
  assert.ok(calls.includes('thread') && calls.includes('admin'));
});

test('restore, logout and account changes clear previous conversations and restart polling', async () => {
  const { context, get, select, change, timers, events } = cabinet(player);
  await flush();
  await select();
  get('friend-message-input').value = 'private';
  context.state.adminMessages = [{ text: 'private' }];
  change({ id: 'other' }, 'pageshow');
  assert.equal(context.state.selectedFriendId, null);
  assert.equal(get('friend-message-input').value, '');
  assert.equal(context.state.adminMessages.length, 0);
  assert.equal(get('friend-mic-btn').disabled, true);
  assert.deepEqual(timers(), [4000, 5000]);
  change(null);
  events.storage({ key: null });
  assert.equal(get('messages').hidden, true);
  assert.deepEqual(timers(), []);
  change(player, 'visibilitychange');
  await flush();
  await select();
  assert.equal(get('friend-mic-btn').disabled, false);
  change(guest);
  assert.equal(get('friend-message-input').disabled, true);
  assert.deepEqual(timers(), []);
  change(player, 'focus');
  assert.deepEqual(timers(), [4000, 5000]);
});

test('only same-user confirmations refresh the cabinet, with one trailing refresh across a request or hidden tab', async () => {
  const { context, events, intervals, change } = cabinet(player);
  await flush();
  const poll = [...intervals].find(([, ms]) => ms === 7000)[0];
  const checks = [];
  let release;
  context.supabaseAccountMode = () => true;
  context.mergeGames = games => games;
  context.supabaseAccountProfile = async (session, check) => {
    checks.push(check);
    if (checks.length === 1) await new Promise(resolve => { release = resolve; });
    const games = [{ resultKey: 'key-' + checks.length }];
    session.serverGames = games;
    return { user: player, friends: [], games };
  };
  const saved = { userId: player.id, resultKey: 'key-2' };
  events.saved({ ...saved, userId: 'other' });
  assert.deepEqual(checks, []);
  poll();
  events.saved(saved);
  events.saved(saved);
  assert.deepEqual(checks, [true]);
  release();
  await flush();
  assert.deepEqual(checks, [true, false]);
  assert.equal(context.state.profile.games[0].resultKey, 'key-2');
  events.saved(saved);
  context.document.visibilityState = 'hidden';
  events.saved({ ...saved, resultKey: 'key-3' });
  poll();
  assert.deepEqual(checks, [true, false]);
  context.document.visibilityState = 'visible';
  events.visibilitychange();
  events.focus();
  await flush();
  assert.deepEqual(checks, [true, false, false]);
  assert.equal(context.state.profile.games[0].resultKey, 'key-3');
  change(guest);
  assert.equal(events.saved, undefined);
});

test('a previous login cannot deliver a pending voice clip or redirect the new user on a late 401', async () => {
  const { context, change, select, calls, events } = cabinet(player);
  await flush();
  await select();
  let resolveFetch, resolveClip;
  context.fetch = () => new Promise(resolve => { resolveFetch = resolve; });
  const oldProfile = context.loadAccountProfile({ silent: true });
  context.supabaseAccountMode = () => true;
  context.blobToDataUrl = () => new Promise(resolve => { resolveClip = resolve; });
  context.sendFriendMessage = () => calls.push('send');
  const pendingVoice = context.sendFriendVoiceBlob({ size: 12, type: 'audio/webm' }, 1000);
  context.supabaseAccountMode = () => false;
  context.fetch = async () => ({ ok: true, json: async () => ({ user: player, friends: [{ id: 'friend' }] }) });
  // Both storage events can arrive after a background tab already sees the new login.
  events.storage({ key: 'narduh-user', newValue: null });
  change(player);
  await flush();
  await select();
  resolveClip('data:audio/webm;base64,AAAA');
  resolveFetch({ ok: false, status: 401, json: async () => ({}) });
  await Promise.all([oldProfile, pendingVoice]);
  assert.ok(!calls.includes('send') && !calls.includes('redirect'));
  assert.equal(context.state.profile.user.id, player.id);
});

test('text and voice reach the selected friend after login, but logout discards a recording', async () => {
  const { context, change, get, select, calls } = cabinet();
  change(player);
  await flush();
  await select();

  context.navigator = { mediaDevices: {
    async getUserMedia() { return { getTracks: () => [{ stop: () => calls.push('stop') }] }; },
  } };
  context.window.MediaRecorder = context.MediaRecorder = class {
    addEventListener(type, cb) { this[type + 'Handler'] = cb; }
    start() { this.dataavailableHandler({ data: new Blob(['test']) }); }
    stop() { this.state = 'inactive'; this.stopHandler(); }
  };
  context.Blob = Blob;
  context.bestFriendAudioMimeType = context.audioContainerMime = () => 'audio/webm';
  context.supabaseAccountMode = () => true;
  context.blobToDataUrl = async () => 'data:audio/webm;base64,dGVzdA==';
  const sent = [];
  context.sendSupabaseFriendMessage = async (id, data) => sent.push([id, data.kind, data.text]);
  context.loadSupabaseMessages = async () => ({ messages: [] });
  context.supabaseAccountProfile = async () => ({ user: player, friends: [{ id: 'friend' }] });
  get('friend-message-input').value = 'test';
  await context.sendFriendMessage();
  assert.equal(get('friend-message-input').value, '');
  await context.startFriendRecording();
  assert.equal(get('friend-message-input').disabled, true);
  vm.runInContext('friendRecStart -= 1000', context);
  context.stopFriendMicPointer(true);
  await flush();
  assert.equal(get('friend-message-input').disabled, false);
  await context.startFriendRecording();
  vm.runInContext('friendRecStart -= 1000', context);
  change(guest);
  await flush();
  assert.equal(get('friend-message-input').disabled, true);
  assert.equal(calls.filter(call => call === 'stop').length, 2);
  assert.deepEqual(sent, [['friend', 'text', 'test'], ['friend', 'voice', 'voice_message']]);
});
