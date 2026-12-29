const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const page = source('settings.html');
const app = source('app.js');
test('compact history fields and ordered indexes match the non-blocking upgrade under caller RLS', () => {
  const migration = source('supabase/account-history-summary-v1.sql');
  const schema = source('supabase/schema.sql');
  const body = block(migration, 'create or replace function public.history_summary', 'notify pgrst').trim();
  assert.ok(schema.includes(body));
  assert.match(body, /security invoker/);
  assert.match(body, /revoke all .* from public, anon/);
  assert.match(body, /grant execute .* to authenticated/);
  assert.match(body, /cubeAction == "take" .*cubeAction == "drop"/);
  assert.doesNotMatch(migration, /\b(update|delete|truncate|security definer)\b/i);
  const indexes = block(migration, 'create index concurrently', 'begin;');
  assert.equal((indexes.match(/create index concurrently/g) || []).length, 2);
  assert.ok(schema.includes(indexes.replaceAll('index concurrently', 'index').trim()));
});

function block(text, start, end) {
  const offset = text.indexOf(start);
  const last = text.indexOf(end, offset);
  assert.ok(offset !== -1 && last > offset);
  return text.slice(offset, last);
}
const entry = {
  result_key: '1800000000000:white:normal', created_at: '2027-01-15T08:00:00Z', review_version: 1,
  did_win: true, winner: 'white', opponent: 'Tester', room_code: 'LAST-TURN', mode: 'bot',
  rating_after: 1512, delta: 12, variant: 'short',
  history_summary: {
    terminal: { resign: true, color: 'dark', winnerColor: 'white' },
    action: { cubeAction: 'take', value: 4 }, has_rolls: true, opening: true, count: 40,
  },
};

function cabinet(...answers) {
  const calls = [];
  const client = {
    from(table) {
      const row = { table, filters: {}, order: [] };
      calls.push(row);
      return {
        select(fields) { row.fields = fields; return this; },
        eq(key, value) { row.filters[key] = value; return this; },
        or(value) { row.or = value; return this; },
        gte(key, value) { row.cutoff = value; return this; },
        order(key) { row.order.push(key); return this; },
        limit(limit) {
          row.limit = limit;
          assert.ok(answers.length, 'unexpected request: ' + JSON.stringify(row));
          return answers.shift();
        },
      };
    },
  };
  const session = { id: 'alice', registered: true };
  const accountState = { session };
  const result = {};
  const dialog = { showModal() { this.open = true; } };
  const panel = { querySelector: key => key === 'dialog' ? dialog : {} };
  const NarduApp = { botDisplayName: String, getUser: () => ({ id: 'alice' }) };
  const window = {
    NarduCube: require('../doubling-cube'), NarduApp, NarduVerify: {},
    NarduVerifyUI: {
      setGameContext(element, detail) { result.context = detail; },
      async verifyGame(button, element) { result.verified = result.context; },
    },
  };
  const ctx = vm.createContext({
    accountState, client, session, window, NarduApp, t: key => key,
    document: { getElementById: () => panel, visibilityState: 'visible' },
    navigator: { clipboard: { async writeText(text) { result.copied = text; } } },
    supabaseAccountClient: async () => client, isActiveSession: s => s === accountState.session,
    currentUser: NarduApp.getUser, flash() {},
  });
  vm.runInContext([
    block(app, 'const END_REASON_KEYS =', 'function translateServerMessage('),
    'NarduApp.gameResultSummary = gameResultSummary; NarduApp.gameEndReason = gameEndReason;',
    block(page, 'function escapeHtml(', 'function showAccountNotice('),
    block(page, 'function accountGameContext(', 'function renderFriends('),
    block(page, 'async function checkAccountRolls(', "document.getElementById('match-history-list')?.addEventListener"),
  ].join('\n'), ctx);
  return {
    ctx, session, calls, panel, result,
    load: (check = false) => ctx.loadSupabaseGames(client, session.id, session, check),
  };
}

test('the account table preserves ratings, cube awards and end reasons without downloading full journals', async () => {
  const { ctx, calls, panel, load } = cabinet({ data: [entry] });
  const games = await load();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].table, 'rating_events');
  assert.equal(calls[0].filters.user_id, 'alice');
  assert.doesNotMatch(calls[0].fields, /(?:^|,)(?:score|history|game_state)(?:,|$)|->finalState(?:,|$)/);
  assert.match(calls[0].fields, /history_summary/);
  assert.equal(games[0].history, undefined);
  ctx.renderGames(games);
  for (const value of ['game_resignation', '4–0', '1512 (+12)', 'LAST-TURN', 'data-verify-game="0"']) {
    assert.ok(panel.innerHTML.includes(value), value);
  }
});

test('idle polling and empty histories use only the last key until a new result arrives', async () => {
  const { calls, load } = cabinet({ data: [] }, { data: [] }, { data: [entry] }, { data: [entry] }, { data: [entry] });
  await load();
  assert.equal((await load(true)).length, 0);
  assert.equal((await load(true))[0].resultKey, entry.result_key);
  assert.equal((await load(true))[0].resultKey, entry.result_key);
  assert.deepEqual(calls.map(c => c.limit), [100, 1, 1, 100, 1]);
  for (const call of calls.filter(c => c.limit === 1)) assert.equal(call.fields, 'result_key,created_at');
});

test('verification and copying fetch the selected complete receipt under the current identity only', async () => {
  const history = [{ resign: true }, { roll: '5:1', sha256: 'test-proof' }, { opening: true }];
  const receipt = { data: [{ result_key: entry.result_key, score: { roomCode: entry.room_code }, history }] };
  const { ctx, calls, load, result } = cabinet({ data: [entry] }, receipt, receipt);
  const games = await load();
  ctx.accountState.profile = { games };
  await ctx.checkAccountRolls(games[0], {});
  assert.equal(result.verified.history, history);
  await ctx.copyAccountGame(0);
  assert.match(result.copied, /5:1/);
  assert.match(result.copied, /test-proof/);
  assert.equal(calls.length, 3);
  for (const call of calls.slice(1)) {
    assert.deepEqual(call.filters, { user_id: 'alice', result_key: entry.result_key });
    assert.equal(call.fields, 'result_key,score,history');
    assert.equal(call.limit, 2);
  }
});

test('legacy schemas fall back to bounded fields and only the exact old room on demand', async () => {
  const legacy = { ...entry, review_version: undefined, history_summary: undefined, created_at: new Date().toISOString() };
  const { ctx, calls, load } = cabinet(
    { error: { message: 'missing history_summary' } }, { error: { message: 'missing review_version' } },
    { data: [legacy] }, { data: [{ result_key: entry.result_key, history: [] }] },
    { data: [{ code: 'LAST-TURN', winner: 'white', finished_at: '1800000000000', history: [{ roll: '3:1' }] }] },
  );
  const [game] = await load();
  assert.equal(game.canRecoverRolls, true);
  assert.doesNotMatch(calls.at(-1).fields, /(?:^|,)(?:history|score|history_summary|review_version)(?:,|$)/);
  const detail = await ctx.loadAccountGameDetail(game);
  assert.equal(detail.history[0].roll, '3:1');
  const room = calls.at(-1);
  assert.equal(room.table, 'rooms');
  assert.deepEqual(room.filters, { code: 'LAST-TURN', 'game_state->>finishedAt': '1800000000000', 'game_state->>winner': 'white' });
  assert.equal(room.or, 'host_user_id.eq.alice,guest_user_id.eq.alice');
  assert.equal(room.limit, 2);
});

test('stale sessions and mismatched results never reach the clipboard', async () => {
  const { ctx, load, result } = cabinet({ data: [entry] }, { data: [{ result_key: 'other' }] });
  ctx.accountState.profile = { games: await load() };
  await assert.rejects(ctx.copyAccountGame(0), /account_game_unavailable/);
  const pending = ctx.copyAccountGame(0);
  ctx.accountState.session = { id: 'alice', registered: true };
  await assert.rejects(pending, /Войдите/);
  assert.equal(result.copied, undefined);
});
