const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function lobbySource() {
  return fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
}

test('lobby renders only server-backed rooms without placeholder people or statistics', () => {
  const lobby = lobbySource();

  assert.doesNotMatch(lobby, /id="qs-online"|id="qs-games"/);
  assert.doesNotMatch(lobby, /id="lb-list"|id="friends-list"|id="friends-count"/);
  assert.doesNotMatch(lobby, /const\s+(?:tables|lb|friends)\s*=\s*\[/);
  assert.doesNotMatch(lobby, /Tigran|Sereja91|irina_b|mukhtar|Александра|Bot medium|Bot easy/);
  assert.match(lobby, /let playerRooms = \[\];/);
  assert.match(lobby, /rows: playerRooms\.filter\(matchesSessionFilter\)/);
});

test('session list has an honest loading state before the first server response', () => {
  const lobby = lobbySource();

  assert.match(lobby, /let roomsLoaded = false;/);
  assert.match(lobby, /if \(!roomsLoaded\) \{[\s\S]*sessions_loading/);
  assert.match(lobby, /const mergedRooms = \[\.\.\.\(data\.rooms \|\| \[\]\)\];[\s\S]*playerRooms = mergedRooms;[\s\S]*roomsLoaded = true;/);
  assert.match(lobby, /id="sessions-status"[^>]*role="status"[^>]*aria-live="polite"/);
});

test('lobby actions match the behavior they advertise in Russian and English', () => {
  const lobby = lobbySource();

  for (const action of ['browse', 'bot', 'create', 'code']) {
    assert.match(lobby, new RegExp(`data-action="${action}"`));
  }
  assert.match(lobby, /new_game: 'Новая партия'/);
  assert.match(lobby, /new_game: 'New game'/);
  assert.match(lobby, /play_bot: 'Играть с ботом'/);
  assert.match(lobby, /play_bot: 'Play against a bot'/);
  assert.match(lobby, /a === 'bot'[\s\S]*createState\.opponent = 'bot';[\s\S]*showCreatePanel\(\)/);
  assert.match(lobby, /a === 'create'[\s\S]*createState\.opponent = 'player';[\s\S]*showCreatePanel\(\)/);
  assert.match(lobby, /a === 'browse'[\s\S]*showLobbyTab\('tables'\)/);
  assert.doesNotMatch(lobby, /play_find_opponent|class="play-card/);
});

test('the former quick-match control cannot silently start a medium bot', () => {
  const lobby = lobbySource();

  assert.doesNotMatch(lobby, /data-action="quick"|data-quick-variant|quickState/);
  assert.doesNotMatch(lobby, /if \(a === 'quick'\)[\s\S]*difficulty:\s*'medium'/);
  assert.doesNotMatch(lobby, /Подберём соперника по рейтингу|We will find you a rated opponent/);
});

test('room invitation deep links open the join panel with a normalized code only', () => {
  const lobby = lobbySource();

  assert.match(lobby, /new URLSearchParams\(location\.search\)\.get\('join'\)/);
  assert.match(lobby, /normalizeInviteCode[\s\S]*toUpperCase\(\)[\s\S]*replace\(\/\[\^A-Z0-9\]\//);
  assert.match(lobby, /joinCodeInput\.value = invitedCode;/);
  assert.match(lobby, /joinPasswordInput\.value = '';/);
  assert.match(lobby, /joinPasswordInput\.value = '';\s+showJoinCodePanel\(\);/);
  assert.doesNotMatch(lobby, /(?:get|has)\(['"]password['"]\)/);
});

// Exercise the same selection and filtering as the interactive lobby. No fake
// rooms are shipped with the page.
function lobbyView() {
  const { runInNewContext } = require('node:vm');
  const source = lobbySource();
  const part = (from, to) => {
    const i = source.indexOf(from);
    const j = source.indexOf(to, i + from.length);
    assert.ok(i >= 0 && j > i);
    return source.slice(i, j);
  };
  const rooms = [
    { code: 'YOUR-GAME', hostName: 'Jo', hostUserId: 'other', guestUserId: 'me', variant: 'short', status: 'joined' },
    { code: 'SAME-NAME', hostName: 'Jo', hostUserId: 'other', variant: 'long', status: 'waiting' },
    { code: 'OPEN-GAME', hostName: 'Ada', hostUserId: 'ada', variant: 'short', status: 'waiting', hostRating: 1220 },
    { code: 'LOCK-GAME', hostName: 'Kai', hostUserId: 'kai', variant: 'short', status: 'waiting', access: 'closed' },
    { code: 'OVER-GAME', hostName: 'Ben', hostUserId: 'ben', variant: 'long', status: 'closed' },
    { code: 'LIVE-GAME', hostName: 'Ada', hostUserId: 'ada', variant: 'short', status: 'joined' },
  ];
  const banner = { dataset: {} };
  const option = mode => ({ dataset: { lobbyVariant: mode }, setAttribute(key, value) { this[key] = value; } });
  const choices = [option('long'), option('short')];
  const panels = Object.fromEntries(['tables-panel', 'players-panel', 'tables-tab', 'watch-tab', 'players-tab']
    .map(id => [id, option()]));
  const context = {
    NarduApp: { getUser: () => ({ id: 'me' }), ratingTierFor: () => 'silver', tierLabel: tier => tier },
    createState: { variant: 'long' }, readPlayerRooms: () => rooms, tt: key => key,
    document: {
      querySelector: () => banner, querySelectorAll: () => choices,
      getElementById: id => panels[id],
    },
    activeSessionFilter: 'tables', lobbyVariant: 'long',
    syncCreatePanel() {}, renderTables() {},
  };
  runInNewContext([
    part('function tierFor(', 'const ACTIVE_ROOM_KEY'),
    part('function labelFor(', 'let playerRooms'),
    part('const accessLabelKeys', 'const botNameKeys'),
    part('function escapeHtml(', 'function goToExistingPlayerRoom('),
    part('function tableRows(', 'function playerRoomByCode('),
    part('function row(', 'function renderTables('),
    part('function showLobbyTab(', "document.getElementById('players-tab').addEventListener"),
    part('function selectVariant(', '  for (const btn of document.querySelectorAll(\'[data-lobby-variant]\')) {\n    btn.addEventListener'),
  ].join('\n'), context);
  return { context, panels, banner, choices, codes: own => Array.from(context.tableRows()[own ? 'ownRows' : 'rows'], r => r.roomCode) };
}

test('variant selection orders open tables, sets up new games and filters live games', () => {
  const { context, panels, banner, choices, codes } = lobbyView();
  assert.deepEqual(codes(), ['SAME-NAME', 'OPEN-GAME', 'LOCK-GAME']);
  context.selectVariant('short');
  assert.equal(context.createState.variant, 'short');
  assert.equal(banner.dataset.variant, 'short');
  assert.deepEqual(choices.map(c => c['aria-pressed']), ['false', 'true']);
  assert.deepEqual(codes(), ['OPEN-GAME', 'LOCK-GAME', 'SAME-NAME']);
  context.showLobbyTab('watch');
  assert.deepEqual(codes(), ['LIVE-GAME']);
  context.selectVariant('long');
  assert.deepEqual(codes(), []);
  context.selectVariant('short');
  context.showLobbyTab('players');
  assert.ok(panels['tables-panel'].hidden);
  assert.equal(panels['players-panel'].hidden, false);
  context.showLobbyTab('tables');
  assert.deepEqual(codes(), ['OPEN-GAME', 'LOCK-GAME', 'SAME-NAME']);
});

test('short tables remain visible when the lobby defaults to long, with codes and password indicators', () => {
  const { context, codes } = lobbyView();
  const rooms = context.readPlayerRooms();
  context.readPlayerRooms = () => rooms.filter(room => room.variant === 'short');
  assert.deepEqual(codes(), ['OPEN-GAME', 'LOCK-GAME']);
  const [open, locked] = Array.from(context.tableRows().rows, context.row);
  assert.match(open, /<span class="table-code">OPEN-GAME<\/span>/);
  assert.match(open, />1220</);
  assert.doesNotMatch(open, /session-access closed/);
  assert.match(locked, /<span class="table-code">LOCK-GAME<\/span>/);
  assert.match(locked, /session-access closed/);
  for (const html of [open, locked]) {
    assert.match(html, /filters_short/);
    assert.match(html, /data-join=/);
  }
  rooms.find(room => room.code === 'OPEN-GAME').status = 'joined';
  assert.deepEqual(codes(), ['LOCK-GAME']);
});

test('return stays available to the guest participant across filters and uses IDs over names', () => {
  const { context, codes } = lobbyView();
  for (const tab of ['tables', 'watch', 'players']) {
    context.showLobbyTab(tab);
    for (const variant of ['long', 'short']) {
      context.selectVariant(variant);
      assert.deepEqual(codes(true), ['YOUR-GAME']);
      assert.ok(!codes().includes('YOUR-GAME'));
    }
  }
});

test('both decorative boards share the 3D dice layer and ship with Pages', () => {
  assert.match(lobbySource(), /class="lobby-board-art" aria-hidden="true"/);
  const styles = fs.readFileSync(path.join(ROOT, 'lobby.css'), 'utf8');
  const build = fs.readFileSync(path.join(ROOT, 'scripts', 'build-github-pages.js'), 'utf8');
  for (const asset of ['lobby-long.webp', 'lobby-short.webp', 'lobby-dice-3d.webp', 'lobby.css']) {
    if (asset.endsWith('.webp')) assert.ok(styles.includes(asset));
    assert.ok(fs.statSync(path.join(ROOT, asset)).size > 0);
    assert.ok(build.includes('"' + asset + '"'));
  }
  assert.match(lobbySource(), /<link rel="stylesheet" href="lobby\.css"/);
  assert.match(lobbySource(), /invitationForm\.elements\.variant\.value = lobbyVariant/);
});
