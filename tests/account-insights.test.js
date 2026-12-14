const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'settings.html'), 'utf8');
function functions(start, end) {
  const first = page.indexOf('function ' + start + '(');
  const last = page.indexOf('function ' + end + '(', first);
  assert.ok(first > 0 && last > first);
  return page.slice(first, last);
}

test('rating plot uses the twenty latest recorded ratings in chronological order', () => {
  const ctx = vm.createContext({});
  vm.runInContext(functions('accountTrend', 'renderAccountInsights'), ctx);
  const games = Array.from({ length: 25 }, (_, i) => ({ ratingAfter: 1500 - i }));
  games.splice(1, 0, {}, { ratingAfter: null }, { ratingAfter: 'unknown' });
  const trend = ctx.accountTrend(games);
  assert.deepEqual([...trend.ratings], Array.from({ length: 20 }, (_, i) => 1481 + i));
  assert.equal(trend.points.split(' ').length, 20);
  assert.doesNotMatch(trend.points, /NaN|Infinity/);
  assert.equal(ctx.accountTrend([]).points, '');
  assert.equal(ctx.accountTrend([{ ratingAfter: 1200 }, { ratingAfter: 1200 }]).points, '1.0,26.0 299.0,26.0');
});

test('a roll journal is never borrowed from a neighbouring or ambiguous game', () => {
  const ctx = vm.createContext({});
  vm.runInContext(functions('attachRoomHistoriesToGames', 'statsForGames'), ctx);
  const game = { resultKey: '1000:white:normal', ts: 1000, score: { roomCode: 'TEST-ROOM' } };
  const room = { resultKey: game.resultKey, code: 'TEST-ROOM', finishedAt: 1000, history: [{ roll: '1:2' }] };
  const attach = rooms => ctx.attachRoomHistoriesToGames([game], rooms)[0];
  assert.equal(attach([room]).history, room.history);
  assert.equal(attach([{ ...room, resultKey: '1010:white:normal' }]), game);
  assert.equal(attach([{ ...room, code: 'DIFF-ROOM' }]), game);
  assert.equal(attach([room, room]), game);
  const own = { ...game, history: [{ roll: '2:6' }] };
  assert.equal(ctx.attachRoomHistoriesToGames([own], [room])[0], own);
});

test('every result can be copied, only recorded rolls can be checked and refresh keeps focus', () => {
  const writes = [];
  const table = { set innerHTML(value) { writes.push(value); } };
  const identity = value => String(value);
  const ctx = vm.createContext({
    document: { getElementById: () => table }, window: { NarduVerifyUI: {}, NarduVerify: {} },
    tr: identity, formatDate: identity, escapeHtml: identity, localizedOpponentName: identity,
    resultText: identity, resultTypeText: identity, accountState: {},
    NarduApp: { gameResultSummary: () => ({}) },
  });
  vm.runInContext(functions('accountGameContext', 'gameExportText'), ctx);
  const games = [{ score: { roomCode: 'TEST-ROOM' }, history: [{ opening: true }] }, { history: [] }];
  ctx.renderGames(games);
  ctx.renderGames(games);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /TEST-ROOM/);
  assert.match(writes[0], /data-copy-account-game="0"/);
  assert.match(writes[0], /data-copy-account-game="1"/);
  assert.match(writes[0], /data-verify-game="0"/);
  assert.doesNotMatch(writes[0], /data-verify-game="1"/);
  ctx.renderGames([]);
  assert.doesNotMatch(writes[1], /data-verify-game|data-copy-account-game/);
});
