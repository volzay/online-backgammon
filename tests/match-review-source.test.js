const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const owner = { id: 'alice', name: 'Alice' };
const resultKey = '1780000000000:dark:normal';
const roomCode = 'LAST-TURN';
const events = [
  { resign: true, color: 'white', winnerColor: 'dark', at: '2026-05-28T20:26:40Z' },
  { color: 'white', roll: '5:4', fairDiceProof: { request: { variant: 'short', roomCode } } },
  { opening: true, host: 5, guest: 2, winnerColor: 'white' },
];
const receipt = {
  review_version: 1, result_key: resultKey, opponent: 'Strong bot', mode: 'bot', winner: 'dark', did_win: false,
  score: { roomCode, finalState: { finishedAt: 1780000000000 } }, history: events,
  created_at: '2026-05-28T20:26:40Z',
};
const state = {
  phase: 'over', roomCode, winner: 'dark', startedAt: 1779999990000, finishedAt: 1780000000000,
  variant: 'short', history: events, bar: { white: 0, dark: 0 }, off: { white: 0, dark: 0 },
};

function setup({ account = owner, auth = account.id, rows = [receipt], profile, error } = {}) {
  const calls = [];
  const storage = new Map();
  const client = {
    auth: { getUser: () => ({ data: { user: { id: auth } } }) },
    from(table) {
      const call = { table, filters: {} };
      calls.push(call);
      return {
        select(fields) { call.fields = fields; return this; },
        eq(key, value) { call.filters[key] = value; return this; },
        order(column, options) { (call.order ||= []).push([column, options.ascending]); return this; },
        limit(limit) {
          call.limit = limit;
          if (error) return { error };
          assert.equal(table, 'rating_events');
          const selected = rows.filter(r => !call.filters.result_key || call.filters.result_key === r.result_key);
          if (call.fields.includes(',history')) return { data: selected };
          return { data: selected.map(({ score, history, ...row }) => ({ ...row, room_code: score?.roomCode })) };
        },
      };
    },
  };
  const window = {
    NarduSupabase: { configured: () => !profile, client: () => client },
    NarduApp: { getUser: () => account },
    fetch(url, options) {
      assert.equal(url, '/api/account/profile');
      assert.equal(options.credentials, 'same-origin');
      return { ok: true, json: () => profile };
    },
  };
  const localStorage = {
    getItem: key => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  vm.runInNewContext(source('match-review-source.js'), { window, localStorage });
  return { api: window.NarduMatchReviewSource, calls, storage, localStorage, window, client };
}

test('settings link selects exactly one personal game and loads only its signed history', async () => {
  const { api, calls } = setup({ account: { ...owner, history: [{ resultKey }] } });
  const games = await api.loadGames({ summariesOnly: true });
  assert.equal(games.length, 1);
  assert.equal(games[0].history.length, 0);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].fields, /,history/);
  const html = source('settings.html');
  const accountCode = html.slice(html.indexOf('async function loadSupabaseGames('), html.indexOf('async function loadSupabaseRoomHistories('));
  const [settings] = await vm.runInNewContext(accountCode + '\nloadSupabaseGames(client, userId)', {
    client: setup().client, userId: owner.id,
    knownNonParticipantLocalResults: () => new Set(),
    mergeGames: games => games, loadSupabaseRoomHistories: () => [], attachRoomHistoriesToGames: games => games,
  });
  const link = new URL(api.href(settings), 'https://example.test/games/');
  assert.equal(link.pathname, '/games/match-review.html');
  assert.equal(link.searchParams.get('gameMatchId'), resultKey);
  const picked = api.findGame(games, link.searchParams.get('gameMatchId'));
  assert.equal(picked, games[0]);
  assert.equal(api.findGame(games, 'other'), null);
  const detail = await api.loadGame(picked);
  assert.equal(detail.history, events);
  assert.equal(detail.playerColor, 'white');
  assert.equal(detail.whiteName, 'Alice');
  assert.equal(detail.darkName, receipt.opponent);
  assert.equal(detail.variant, 'short');
  assert.equal(detail.roomCode, roomCode);
  assert.equal(api.href(detail), api.href(settings));
  assert.deepEqual(calls[1].filters, { user_id: owner.id, review_version: 1, result_key: resultKey });
  assert.equal(calls[1].limit, 1);
  assert.deepEqual(calls[0].filters, { user_id: owner.id, review_version: 1 });
  assert.ok(calls.every(call => call.fields.includes('review_version')));
  assert.equal(calls.length, 2);
});

test('a passive review check reads one key under the current session, then summaries only on change', async () => {
  const rows = [receipt];
  const { api, client, calls } = setup({ rows });
  let sessions = 0;
  client.auth.getSession = () => { sessions++; return { data: { session: { user: owner } } }; };
  client.auth.getUser = () => assert.fail('refresh must not request the auth server');
  const check = latestKey => api.loadGames({ summariesOnly: true, refresh: { userId: owner.id, latestKey } });
  assert.equal(await check(resultKey), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fields, 'review_version,result_key');
  assert.deepEqual(calls[0].order, [['created_at', false], ['result_key', false]]);
  assert.equal(calls[0].limit, 1);
  const [game] = await check('');
  assert.equal(game.resultKey, resultKey);
  assert.deepEqual(calls.map(c => c.limit), [1, 1, 100]);
  assert.equal((await check()).length, 1); // cross-tab receipt skips the probe
  assert.equal(calls.length, 4);
  rows.length = 0;
  assert.equal(await check(''), null);
  assert.equal((await check(resultKey)).length, 0);
  assert.equal(calls.length, 6);
  assert.equal(sessions, 5);
  for (const call of calls) {
    assert.deepEqual(call.filters, { user_id: owner.id, review_version: 1 });
    assert.doesNotMatch(call.fields, /,history/);
  }
});

test('background checks reject an absent or switched session without a ledger request', async () => {
  const { api, client, calls } = setup();
  const check = userId => api.loadGames({ summariesOnly: true, refresh: { userId, latestKey: '' } });
  for (const session of [null, { user: { id: 'bob' } }]) {
    client.auth.getSession = () => ({ data: { session } });
    await assert.rejects(check(owner.id));
  }
  client.auth.getSession = () => ({ data: { session: { user: owner } } });
  await assert.rejects(check('bob'));
  assert.equal(calls.length, 0);
});

test('old results and cached profile entries are excluded even when a full ledger exists', async () => {
  const versions = [undefined, 0, '1', 2, null];
  const cached = { resultKey, reviewVersion: 1, mode: 'remote', history: events };
  const rows = versions.map((review_version, i) => ({ ...receipt, review_version, result_key: 'old-' + i }));
  const { api, calls } = setup({ rows, account: { ...owner, history: [cached] } });
  assert.equal((await api.loadGames({ summariesOnly: true })).length, 0);
  assert.equal((await api.loadGames()).length, 0);
  assert.ok(calls.every(call => call.table === 'rating_events' && call.filters.review_version === 1));
  for (const reviewVersion of versions) {
    const old = { ...cached, reviewVersion };
    assert.equal(api.href(old), '');
    assert.equal(api.findGame([old], resultKey), null);
    assert.equal(api.findGame([old]), null);
    await assert.rejects(api.loadGame(old));
  }
  assert.equal(api.href({ reviewVersion: 1, ts: 1780000000000 }), '');
});

test('missing review_version returns an empty list without a fallback query', async () => {
  for (const error of [
    { code: '42703', message: 'column rating_events.review_version does not exist' },
    { code: 'PGRST204', message: "Could not find the 'review_version' column in the schema cache" },
  ]) {
    const { api, calls } = setup({ error });
    assert.equal((await api.loadGames({ summariesOnly: true })).length, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].filters.review_version, 1);
  }
  await assert.rejects(setup({ error: { message: 'request failed' } }).api.loadGames());
});

test('a summary cannot open a withdrawn result or borrow history from another source', async () => {
  const rows = [{ ...receipt }];
  const { api, calls } = setup({ rows });
  const [game] = await api.loadGames({ summariesOnly: true });
  rows[0].review_version = 0;
  await assert.rejects(api.loadGame(game));
  rows[0] = { ...receipt, history: [] };
  assert.equal((await api.loadGame(game)).history.length, 0);
  assert.ok(calls.every(call => call.table === 'rating_events'));
  game.reviewVersion = 0;
  await assert.rejects(api.loadGame(game));
});

test('server history and final state take precedence over a stale local copy', async () => {
  const row = { ...receipt, history: [], score: { roomCode, finalState: { ...state, variant: 'long', history: [events[0]] } } };
  const { api, calls } = setup({ rows: [row], account: { ...owner, history: [{ resultKey, history: events }] } });
  const [game] = await api.loadGames();
  assert.equal(game.history.length, 1);
  assert.equal(game.variant, 'long');
  assert.equal(calls.length, 1);
});

test('rejects account mismatches and game objects not selected from the current profile', async () => {
  const wrong = setup({ auth: 'bob' });
  await assert.rejects(wrong.api.loadGames());
  assert.equal(wrong.calls.length, 0);
  const { window, api } = setup();
  const [game] = await api.loadGames({ summariesOnly: true });
  await assert.rejects(api.loadGame({ ...game, resultKey: 'other' }));
  window.NarduApp.getUser = () => ({ id: 'bob' });
  await assert.rejects(api.loadGame(game));
  const other = setup({ profile: { user: { id: 'bob' }, games: [] } });
  await assert.rejects(other.api.loadGames());
});

test('same-origin profile uses the winner in the key and variant in the signed roll', async () => {
  const settings = { reviewVersion: 1, resultKey, mode: 'remote', opponent: 'Bob', ts: 1780000000000, didWin: true, history: events };
  const old = { ...settings, resultKey: 'old', reviewVersion: undefined };
  const { api } = setup({ profile: { user: owner, games: [old, settings] } });
  const games = await api.loadGames({ summariesOnly: true });
  assert.equal(games.length, 1);
  const [game] = games;
  assert.equal(api.href(settings), api.href(game));
  assert.equal((await api.loadGame(game)).variant, 'short');
  assert.equal(game.playerColor, 'dark');
  assert.equal(game.darkName, owner.name);
  assert.equal(game.whiteName, settings.opponent);
});

const guest = { name: 'Guest', id: 'guest:sha256:' + '1'.repeat(64), guest: true };
const options = { mode: 'bot', playerColor: 'white', opponent: 'Strong bot', roomCode };

test('guest reviews are bounded, deduplicated and never transferred to another guest', async () => {
  const { api, storage, calls, window } = setup({ account: guest });
  for (let i = 0; i < 20; i++) {
    assert.equal(api.saveGuestGame({ ...state, finishedAt: state.finishedAt + i, variant: 'long' }, options), true);
  }
  assert.equal(api.saveGuestGame(state, options), true);
  assert.equal(api.saveGuestGame(state, options), true);
  const games = await api.loadGames();
  assert.equal(games.length, 15);
  assert.ok(games.some(game => game.variant === 'long'));
  assert.equal(games.filter(game => game.resultKey === resultKey).length, 1);
  const game = api.findGame(games, resultKey);
  assert.equal(game.guestReview, true);
  assert.equal((await api.loadGame(game)).history[1].roll, '5:4');
  assert.equal(api.href(game), api.href(api.findGame(api.guestGames(), resultKey)));
  assert.equal(calls.length, 0);
  assert.doesNotMatch([...storage.values()][0], /fairDiceProof/);
  window.NarduApp.getUser = () => ({ ...guest, id: 'guest:sha256:' + '2'.repeat(64) });
  assert.equal(api.guestGames().length, 0);
  assert.equal(storage.size, 0);
  assert.equal(api.saveGuestGame(state, options), false);
  await assert.rejects(api.loadGame(game));
});

test('failed guest storage or unfinished game cannot replace a saved review', () => {
  const { api, localStorage } = setup({ account: guest });
  assert.equal(api.saveGuestGame(state, options), true);
  assert.equal(api.saveGuestGame({ ...state, phase: 'move' }, options), false);
  localStorage.setItem = () => { throw Object.assign(new Error(), { name: 'QuotaExceededError' }); };
  assert.equal(api.saveGuestGame({ ...state, finishedAt: state.finishedAt + 1 }, options), false);
  assert.equal(api.guestGames()[0].resultKey, resultKey);
});

test('game controller writes guest history only after successful final publication, excluding spectator transitions', async () => {
  const controller = source('game-controller.js');
  const body = controller.slice(controller.indexOf('  function onGameOver() {'), controller.indexOf('  function gameResultKey() {'));
  for (const mode of ['bot', 'remote']) {
    for (const outcome of ['confirmed', 'failed', 'spectator']) {
      const { api, window } = setup({ account: guest });
      let finish;
      const published = new Promise(resolve => { finish = resolve; });
      const context = vm.createContext({
        window, state: { ...state }, mode, practiceMode: false, spectatorMode: false,
        playerColor: 'white', opponentName: 'Bot', opponentRating: 1500, remoteCode: roomCode,
        botDifficulty: 'easy', botAnalysisPublishQueue: Promise.resolve(), botRatingPersistenceKey: null,
        botTrainingArchivePromise: Promise.resolve(), botAnalysisOwnershipUnknown: false,
        gameOverSoundKey: resultKey, ratingPendingKey: null, localRatingRecordedKey: null, ratingRetryKey: null,
        recordMatchGame() {}, finalizeBotMemory() {}, renderPlayerStats() {}, renderGameOverModal() {},
        remoteStatePayload: () => ({}), gameResultKey: () => resultKey, botTrainingStatePayload: () => ({}),
        ensureRemoteFinalStatePublished: () => published, ensureBotFinalStatePublished: () => published,
        NarduRating: { record: () => null }, Promise,
      });
      vm.runInContext(body + '\nonGameOver()', context);
      assert.equal(api.guestGames().length, 0);
      context.spectatorMode = outcome === 'spectator';
      finish(outcome !== 'failed');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(api.guestGames().length, outcome === 'confirmed' ? 1 : 0, mode + ' ' + outcome);
    }
  }
});

test('a stale embedded snapshot never supplies the history of the next round', async () => {
  const other = { ...state, finishedAt: state.finishedAt + 1 };
  const rows = [{ ...receipt, history: [], score: { roomCode, finalState: other } }];
  const { api } = setup({ rows });
  const [detail] = await api.loadGames();
  assert.equal(detail.history.length, 0);
  assert.equal(detail.score.finalState, undefined);
});

test('the account table retains old guest summaries while only new saved games have review links', async () => {
  const old = { resultKey: 'older', history: events, ts: state.startedAt };
  const account = { ...guest, history: [{ ...old, resultKey: 'cached', reviewVersion: 1 }] };
  const { api, localStorage } = setup({ account });
  localStorage.setItem('narduh-review-guest-v1', JSON.stringify({ owner: guest.id, games: [old] }));
  assert.equal((await api.loadGames()).length, 0);
  assert.equal(api.saveGuestGame(state, options), true);
  const all = api.guestGames();
  assert.equal(all.length, 3);
  assert.equal(all.filter(game => api.href(game)).length, 1);
  assert.equal(api.findGame(all, 'cached'), null);
  assert.equal(api.findGame(all, 'older'), null);
  assert.equal((await api.loadGames()).length, 1);
  assert.equal((await api.loadGames())[0].reviewVersion, 1);
});

test('compact guest events retain passes, numeric dice arrays and doubles without arbitrary metadata', async () => {
  const { api } = setup({ account: guest });
  const history = [
    { pass: true, color: 'white' },
    { roll: [3, 3, 3, 3], color: 'white' },
    { roll: [2, 6], color: 'dark', extra: 'private' },
    { roll: [2, { extra: 'private' }], color: 'dark' },
  ];
  assert.equal(api.saveGuestGame({ ...state, history }, options), true);
  const [game] = await api.loadGames();
  assert.equal(game.history[0].pass, true);
  assert.deepEqual(Array.from(game.history[1].roll), [3, 3, 3, 3]);
  assert.deepEqual(Array.from(game.history[2].roll), [2, 6]);
  assert.doesNotMatch(JSON.stringify(game.history), /private/);
});

test('guest ledger reconstructs all 85 turns of the archived long game and a short opening', async () => {
  const { rules } = require('../lib/fair-dice-rules');
  const replay = require('../match-review-replay');
  const { lemFinal } = require('./fixtures/long-bot-board-learning-rooms.json');
  const short = { ...state, winner: 'white', history: [
    { resign: true, color: 'dark', winnerColor: 'white' },
    { from: 13, to: 8, die: 5, color: 'white' },
    { from: 24, to: 23, die: 1, color: 'white' },
    { opening: true, openingMove: true, host: 5, guest: 1, winnerColor: 'white' },
  ] };
  for (const [game, count] of [[lemFinal, 85], [short, 1]]) {
    const { api } = setup({ account: guest });
    assert.equal(api.saveGuestGame({ ...game, phase: 'over', finishedAt: state.finishedAt }, options), true);
    const [item] = await api.loadGames({ summariesOnly: true });
    const result = replay.build(await api.loadGame(item), { rules });
    assert.equal(result.complete, true, result.issue);
    assert.equal(result.turns.length, count);
    assert.equal(result.final.winner, game.winner);
  }
});
