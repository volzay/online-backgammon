const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'room.html'), 'utf8');
const block = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));

function harness({ practiceRoom = false, chatSpectator = false } = {}) {
  const element = (attrs = {}) => ({
    attrs, handlers: {}, hidden: false, textContent: '', focused: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener(type, cb) { this.handlers[type] = cb; },
    focus() { this.focused = true; },
    click() { this.handlers.click(); },
  });
  const home = element();
  const tools = ['history', 'chat'].map(t => element({ 'aria-controls': 'room-' + t }));
  const close = [element(), element()];
  const panels = close.map(button => ({
    ...element(), hidden: true, querySelector: () => button, querySelectorAll: () => [],
  }));
  const sheet = { ...element(), matches: false };
  const root = { ...element(), hidden: true, querySelectorAll: s => s === '.panel' ? panels : close };
  const badge = element();
  const stream = { ...element(), querySelector: () => null, querySelectorAll: () => [], appendChild() {} };
  const nodes = { 'room-tools': root, 'room-history': panels[0], 'room-chat': panels[1] };
  const document = {
    ...element(), getElementById: id => nodes[id],
    querySelectorAll: s => s === '[data-room-tool]' ? tools : [home],
    querySelector: s => s === '[data-room-unread]' ? badge : s === '.mobile-board-toggle' ? element() : tools[1],
    createDocumentFragment: () => ({ appendChild() {} }),
  };
  const context = vm.createContext({
    document, stream, window: { matchMedia: () => sheet, addEventListener() {} }, practiceRoom,
    canUseRoomChat: () => !chatSpectator && !practiceRoom,
    sessionStorage: { getItem: () => '1', setItem() {} }, chatRoomCode: 'TEST-ROOM', chatPlayerColor: 'white',
    chatPollAfterId: 0, chatSeenIds: new Set(), chatNearBottom: () => true,
    buildChatMessage: msg => ({ classList: { contains: cls => msg.side === cls } }),
    recording: false, recStarting: false, emojiPopover: element(), t: k => k,
  });
  vm.runInContext(block('function appendChatMessages(', 'async function pollChat(')
    + block('const roomTools =', 'function applyLang('), context);
  return { tools, close, panels, sheet, home, badge, root, document, context };
}

test('a single on-demand room panel is active, and only a mobile sheet makes the board inert', () => {
  const { tools, close, panels, sheet, home, root, document } = harness();
  tools[0].click();
  assert.equal(root.hidden, false);
  assert.deepEqual(panels.map(p => p.hidden), [false, true]);
  assert.equal(home.inert, false);
  tools[1].click();
  assert.deepEqual(panels.map(p => p.hidden), [true, false]);
  assert.deepEqual(tools.map(t => t.attrs['aria-expanded']), ['false', 'true']);
  sheet.matches = true;
  sheet.handlers.change();
  assert.equal(panels[1].attrs.role, 'dialog');
  assert.equal(home.inert, true);
  assert.equal(close[1].focused, true);
  document.handlers.keydown({ key: 'Escape' });
  assert.equal(root.hidden, true);
  assert.equal(tools[1].focused, true);
  assert.equal(home.inert, false);
});

test('the chat badge counts unseen opponent messages once and clears on reading', () => {
  const { tools, badge, context } = harness();
  const rows = [1, 2, 2, 3, 4].map(id => ({ id, text: 'hi', side: id === 3 ? 'me' : 'them' }));
  context.appendChatMessages(rows, { advanceCursor: true });
  assert.equal(badge.textContent, '2');
  assert.equal(context.chatPollAfterId, 4);
  tools[0].click();
  assert.equal(badge.hidden, false);
  tools[1].click();
  assert.equal(badge.hidden, true);
  tools[1].click();
  context.appendChatMessages(rows, { advanceCursor: true });
  assert.equal(badge.hidden, true);
});

test('spectators cannot open chat and practice keeps its embedded history', () => {
  const spectator = harness({ chatSpectator: true });
  spectator.tools[1].click();
  assert.equal(spectator.tools[1].hidden, true);
  assert.equal(spectator.panels[1].hidden, true);
  assert.match(page, /if \(practiceRoom\) \{\s*document.body.classList.add\('practice-room'\);\s*document.getElementById\('room-tools'\).hidden = false;\s*document.getElementById\('room-history'\).hidden = false;/);
});
