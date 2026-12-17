const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'room.html'), 'utf8');
const block = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
const chat = block('const stream = document.getElementById(\'chat-stream\')', '/* ─── point click')
  + block('const roomTools =', 'function applyLang(');
const guest = { id: 'guest:sha256:' + '1'.repeat(64), guest: true };
const player = { id: 'registered', name: 'Tester' };
const remote = '?mode=remote&room=TEST-ROOM';

function room(user, query = remote, mobile = false) {
  const calls = [];
  let tick;
  const element = () => ({
    hidden: true, value: '', handlers: {}, style: {}, classList: { toggle() {} },
    addEventListener(type, cb) { this.handlers[type] = cb; },
    querySelector: element, querySelectorAll: () => [], focus() {}, setAttribute() {},
    getAttribute: () => 'room-chat', replaceChildren() { this.cleared = true; },
  });
  const button = element();
  const nodes = {};
  const get = id => (nodes[id] ??= element());
  const document = {
    ...element(), hidden: false, getElementById: get, createDocumentFragment: element,
    querySelectorAll: s => s === '[data-room-tool]' ? [button] : [],
    querySelector: s => s === '[data-room-tool="chat"]' ? button : get(s),
  };
  const window = {
    ...element(), matchMedia: s => ({ ...element(), matches: mobile && s.includes('coarse') }),
    NarduApp: {
      getUser: () => user,
      isRegisteredUser: u => Boolean(u?.id && !u.guest && !/^guest:/i.test(u.id)),
    },
    MediaRecorder: class {},
  };
  const context = vm.createContext({
    window, document, URL, location: { href: 'https://example.test/room.html' + query },
    t: k => k, crypto: { randomUUID: () => 'msg' },
    sessionStorage: { getItem: () => null, setItem() {} },
    setInterval(callback, ms) { assert.equal(ms, 1200); tick = callback; calls.push('timer'); return 1; },
    clearInterval() { tick = null; calls.push('clear'); },
    navigator: { mediaDevices: { async getUserMedia() { calls.push('mic'); throw Error('mock'); } } },
    NarduRooms: {
      async listChatMessages() { calls.push('read'); return { messages: [] }; },
      async sendChatMessage(code, msg) { calls.push(msg.kind); return {}; },
    },
  });
  vm.runInContext(chat, context);
  return { button, calls, context, get, window, tick: () => tick?.(), changeUser: next => { user = next; } };
}

async function attemptChat({ button, context, get }) {
  button.handlers.click();
  await context.pollChat();
  await context.sendMessage('test');
  await context.sendMessage('👍', 'emoji');
  await context.sendChatPayload({ kind: 'voice' });
  await context.startRec();
  await get('mic-btn').handlers.click({ preventDefault() {} });
  await get('mic-btn').handlers.pointerdown?.({ pointerId: 1, preventDefault() {} });
}

test('guests have no chat panel, polling, messages or microphone on mobile or desktop', async () => {
  assert.match(page, /data-room-tool="chat"[^>]+ hidden\b/);
  for (const [user, query] of [[guest, remote], [guest, '?mode=local'], [null, remote],
    [player, remote + '&role=spectator'], [player, '?practice=1'], [player, '?mode=bot&game=TEST-ROOM']]) {
    for (const mobile of [false, true]) {
      const session = room(user, query, mobile);
      await attemptChat(session);
      assert.equal(session.button.hidden, true);
      assert.equal(session.get('room-chat').hidden, true);
      for (const id of ['chat-input', 'chat-send', 'emoji-btn', 'mic-btn']) {
        assert.equal(session.get(id).disabled, true, id);
      }
      assert.deepEqual(session.calls, []);
    }
  }
});

test('registered second-seat players retain chat and recording even with the legacy guest=1 URL', async () => {
  const { button, calls, get, context } = room(player, remote + '&guest=1');
  button.handlers.click();
  assert.equal(button.hidden, false);
  assert.equal(get('room-chat').hidden, false);
  await context.sendMessage('test');
  await context.sendChatPayload({ kind: 'voice' });
  await get('mic-btn').handlers.click({});
  assert.deepEqual(calls, ['read', 'timer', 'text', 'voice', 'mic']);
});

test('changing to a guest in another tab shuts down chat and discards a pending microphone stream', async () => {
  const session = room(player);
  const { context, button, calls, window, get } = session;
  button.handlers.click();
  get('chat-input').value = 'draft';
  let release;
  context.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { release = resolve; });
  const pending = context.startRec();
  session.changeUser(guest);
  window.handlers.storage({ key: 'narduh-user' });
  release({ getTracks: () => [{ stop() { calls.push('stop'); } }] });
  await pending;
  await attemptChat(session);
  assert.equal(button.hidden, true);
  assert.equal(get('room-chat').hidden, true);
  assert.equal(get('chat-input').value, '');
  assert.equal(get('chat-stream').cleared, true);
  assert.deepEqual(calls, ['read', 'timer', 'clear', 'stop']);
});

test('chat polls less often while closed or backgrounded and catches up immediately on return', async () => {
  const { calls, tick, button, context, window, changeUser } = room(player);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const reads = () => calls.filter(value => value === 'read').length;
  await settle();
  tick(); tick();
  assert.equal(reads(), 1);
  tick();
  assert.equal(reads(), 2);
  await settle();
  button.handlers.click();
  assert.equal(reads(), 3);
  await settle();
  tick();
  assert.equal(reads(), 4);
  await settle();
  context.document.hidden = true;
  context.document.handlers.visibilitychange();
  for (let n = 0; n < 9; n++) tick();
  assert.equal(reads(), 4);
  tick();
  assert.equal(reads(), 5);
  await settle();
  context.document.hidden = false;
  context.document.handlers.visibilitychange();
  assert.equal(reads(), 6);
  await settle();
  window.handlers.online();
  assert.equal(reads(), 7);
  await settle();
  changeUser(guest);
  window.handlers.storage({ key: 'narduh-user' });
  window.handlers.online();
  context.document.handlers.visibilitychange();
  tick();
  assert.equal(reads(), 7);
});
