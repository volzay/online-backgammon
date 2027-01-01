const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { rules } = require('../lib/fair-dice-rules');
const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('a registered review picks up new results without replacing the open game', async () => {
  const { ctx, picker, choose, first } = reviewTab();
  ctx.games = [];
  ctx.game = null;
  ctx.response = [first];
  await ctx.refreshList();
  assert.equal(choose.disabled, false);
  assert.equal(ctx.loads, 1);
  first.variant = 'long';
  ctx.game = first;
  picker.open = true;
  const second = { resultKey: 'two' };
  ctx.response = [second, { resultKey: 'one' }];
  await ctx.refreshList();
  assert.equal(ctx.loads, 1);
  assert.equal(ctx.renders, 1);
  assert.equal(ctx.games[0], second);
  assert.equal(ctx.games[1], first);
  assert.equal(ctx.game, first);
  ctx.source.loadGames = () => { ctx.loading.abort(); return []; };
  await ctx.refreshList();
  assert.equal(ctx.games.length, 2);
});

function reviewTab({ monitor = null, guest = false } = {}) {
  const js = source('match-review.js');
  const refresh = js.slice(js.indexOf('async function refreshList()'), js.indexOf('function playerBar'));
  const hooks = js.slice(js.indexOf("document.addEventListener('visibilitychange'"), js.lastIndexOf('  init();'));
  const account = { id: 'alice', guest };
  const events = {}, reads = [], picker = { open: false }, choose = { disabled: true };
  const first = { resultKey: 'one' };
  const listen = (name, fn) => { events[name] = fn; };
  const ctx = {
    monitor, account, queuedResult: '', listReady: true, loadingList: false, loading: new AbortController(),
    lastListRead: Date.now(), pickerRefreshDue: false, loads: 0,
    games: [first], game: first, index: 22, filter: 'differences', renders: 0,
    document: { hidden: false, addEventListener: listen },
    window: { addEventListener: listen, NarduSupabase: { configured: () => true } },
    NarduApp: { getUser: () => account, onGameResultSaved: fn => listen('saved', fn) },
    source: {
      keyFor: g => g.resultKey,
      loadGames({ refresh, summariesOnly }) { assert.equal(summariesOnly, true); reads.push(refresh); return ctx.response; },
    },
    setInterval(fn, ms) { events.tick = fn; events.ms = ms; },
    $: id => id === 'picker' ? picker : choose,
    load() { ctx.loads++; }, showGames() { ctx.renders++; }, stop() {}, schedule() {},
  };
  vm.runInNewContext(refresh + '\n' + hooks, ctx);
  return { ctx, events, reads, picker, choose, first };
}

test('only visible empty or open lists poll, with an immediate check on focus and resume', async () => {
  const { ctx, events, reads, picker, first } = reviewTab();
  assert.equal(events.ms, 5000);
  events.tick();
  assert.equal(reads.length, 0);
  picker.open = true;
  ctx.document.hidden = true;
  events.tick();
  events.focus();
  assert.equal(reads.length, 0);
  ctx.document.hidden = false;
  ctx.response = null;
  events.visibilitychange();
  events.focus();
  await Promise.resolve();
  events.tick();
  await Promise.resolve();
  assert.deepEqual(reads.map(r => r.latestKey), ['one', 'one']);
  assert.equal(ctx.renders, 0);
  picker.open = false;
  events.pageshow({ persisted: true });
  await Promise.resolve();
  assert.equal(ctx.game, first);
  assert.equal(ctx.index, 22);
  assert.equal(ctx.loads, 0);
  ctx.games = [];
  events.tick();
  assert.equal(reads.at(-1).latestKey, '');
});

test('saved results wait for visibility and in-flight reads, without resetting selection or duplicating reads', async () => {
  const { ctx, events, reads, picker, first } = reviewTab();
  const saved = { userId: 'alice', resultKey: 'two' };
  picker.open = true;
  events.saved({ ...saved, userId: 'bob' });
  events.saved({ ...saved, resultKey: 'one' });
  ctx.listReady = false;
  events.saved(saved);
  ctx.listReady = true;
  ctx.document.hidden = true;
  ctx.flushQueuedRefresh();
  assert.equal(reads.length, 0);
  ctx.document.hidden = false;
  ctx.response = [{ resultKey: 'two' }, first];
  await events.focus();
  events.saved(saved);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].userId, 'alice');
  assert.equal(reads[0].latestKey, undefined);
  let release;
  ctx.response = new Promise(resolve => { release = resolve; });
  const passive = events.focus();
  events.saved({ ...saved, resultKey: 'three' });
  events.saved({ ...saved, resultKey: 'three' });
  ctx.response = [{ resultKey: 'three' }, ...ctx.games];
  release(null);
  await passive;
  await Promise.resolve();
  assert.deepEqual(reads.map(r => r.latestKey), [undefined, 'two', undefined]);
  assert.equal(ctx.games[0].resultKey, 'three');
  assert.equal(ctx.renders, 2);
  assert.equal(ctx.game, first);
  assert.equal(ctx.index, 22);
  assert.equal(ctx.filter, 'differences');
  assert.equal(ctx.loads, 0);
});

test('an explicit reopen catches late submissions with an unchanged newest key, at most once per 30s', async () => {
  const { ctx, events, reads, picker, first } = reviewTab();
  picker.open = true;
  ctx.lastListRead -= 31000;
  ctx.response = null;
  events.tick();
  await Promise.resolve();
  assert.equal(reads[0].latestKey, 'one');
  ctx.response = [first, { resultKey: 'late' }];
  await ctx.refreshPicker();
  assert.equal(reads[1].latestKey, undefined);
  assert.equal(ctx.games[1].resultKey, 'late');
  await ctx.refreshPicker();
  assert.equal(reads[2].latestKey, 'one');
  assert.equal(ctx.renders, 1);
});

test('a guest, monitor or different account cannot receive personal review updates', async () => {
  for (const options of [{ guest: true }, { monitor: {} }]) {
    const { events, reads } = reviewTab(options);
    assert.equal(events.saved, undefined);
    assert.equal(events.tick, undefined);
    events.visibilitychange();
    assert.equal(reads.length, 0);
  }
  const { ctx, events, reads } = reviewTab();
  ctx.NarduApp.getUser = () => ({ id: 'bob' });
  events.saved({ userId: 'alice', resultKey: 'two' });
  await events.focus();
  assert.equal(reads.length, 0);
});

test('monitor picker switches within the room without opening an account link', () => {
  const js = source('match-review.js');
  const games = ['white', 'dark'].map((winner, i) => ({
    winner, resultKey: 'game-' + i, playerColor: winner, playerName: 'Player ' + (i + 1), opponent: 'Bot', ts: Date.now(),
    matchScore: { white: 1, dark: i, target: 3 },
  }));
  const monitor = { monitorGames: games, monitorGame: games[1] };
  const elements = { games: {}, search: { value: '' }, picker: { close() {} } };
  let url, selected;
  const context = {
    monitor, games, game: games[1], $: id => elements[id], icon: () => '', esc: String, t: ru => ru,
    history: { replaceState: (_, __, target) => { url = target; } },
    load() { selected = monitor.monitorGame; },
  };
  vm.runInNewContext([
    js.slice(js.indexOf('const opponent ='), js.indexOf('function notation(')),
    js.slice(js.indexOf('function matchScore('), js.indexOf('function issueMessage(')),
    js.slice(js.indexOf("  $('games').onclick"), js.indexOf("  $('theme').onclick")),
    'showGames();',
  ].join('\n'), context);
  assert.match(elements.games.innerHTML, /Партия 1[\s\S]*Белые 1–0 Тёмные[\s\S]*Player 1/);
  assert.match(elements.games.innerHTML, /data-game="1" aria-current="true"/);
  elements.games.onclick({ target: { closest: () => ({ dataset: { game: '0' } }) } });
  assert.equal(selected, games[0]);
  assert.equal(url, '?monitor=1');
  context.showGames();
  assert.match(elements.games.innerHTML, /data-game="0" aria-current="true"/);
  assert.match(elements.games.innerHTML, /data-game="1" aria-current="false"/);
});

test('client entry points, evaluator and board assets are shipped together', () => {
  const page = source('match-review.html');
  const account = source('settings.html');
  const manifest = source('scripts/build-github-pages.js');
  const scripts = [...page.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
  assert.match(account, /href="match-review.html" class="settings-nav-link"/);
  assert.match(account, /NarduMatchReviewSource\?\.href\(game\)/);
  assert.match(account, /reviewVersion: row.review_version/);
  assert.match(page, /href="settings.html#history"/);
  assert.equal(scripts.at(-1), 'match-review.js');
  assert.ok(scripts.indexOf('game.js') < scripts.indexOf('match-review-replay.js'));
  for (const asset of [...scripts, 'match-review.html','match-review.css','long-bot-engine.js','short-bot-engine.js']) {
    assert.ok(manifest.includes(`"${asset}"`), asset);
    assert.ok(source(asset).length > 0);
  }
  assert.doesNotMatch(page, /game-controller\.js|rating\.js|rooms-client\.js/);
});

test('the review migration excludes both existing and late submissions of old games', () => {
  const delta = source('supabase/match-review-v1.sql');
  const schema = source('supabase/schema.sql');
  const alterations = delta.slice(delta.indexOf('alter table'), delta.indexOf('notify')).trim();
  assert.ok(schema.includes(alterations));
  assert.match(alterations, /new\.created_at < tg_argv\[0\]::timestamptz then\s+new\.review_version := 0/);
  assert.match(alterations, /if not exists \(\s+select 1 from pg_trigger[\s\S]+create trigger guard_review_start before insert/);
  assert.match(alterations, /add column if not exists review_version smallint not null default 0;[\s\S]+alter column review_version set default 1;/);
  assert.doesNotMatch(delta, /\b(update|delete|truncate)\b/i);
  assert.match(source('server.js'), /ratingHistory\.unshift\(\{\s+resultKey,\s+reviewVersion: 1/);
});

const context = {window:{}, NarduGame:rules};
vm.runInNewContext(source('match-review-board.js'), context);
const {render} = context.window.NarduReviewBoard;
test('read-only review draws all checkers and turns the board with the selected rules', () => {
  for (const variant of ['long','short']) {
    const state = rules.initialState(variant);
    const original = JSON.stringify(state);
    const turn = {color:'white', dice:[2,1]};
    for (const side of ['white','dark']) {
      const svg = render({state,side,turn,moves:[]});
      assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
      assert.equal(svg.match(/href="#ivory-piece"/g).length,15);
      assert.equal(svg.match(/href="#walnut-piece"/g).length,15);
      const points = [...svg.matchAll(/<text x="\d+" y="(?:21|570)"[^>]*>(\d+)<\/text>/g)].map(m => Number(m[1]));
      assert.equal(new Set(points).size,24);
      assert.equal(points.find(n=>svg.includes(`<text x="54" y="21" fill="#321809">${n}</text>`)),
        side === 'white' ? 13 : variant === 'short' ? 12 : 1);
    }
    assert.equal(JSON.stringify(state),original);
  }
});

test('bar, cube, bearing off and preview highlights use the same read-only frame', () => {
  const state = rules.initialState('short');
  state.cube = { value:2 };
  state.bar.white = 1;
  state.points[24].count--;
  const turn = {color:'white',dice:[2,3]};
  const input = {state,turn,side:'white',moves:[{from:25,to:23},{from:23,to:20}]};
  const svg = render(input);
  assert.match(svg,/href="#ivory-piece" x="476" y="514"/);
  assert.match(svg,/fill="#4a2d18">2<\/text>/);
  assert.match(svg,/M476 514 Q/);
  assert.match(svg,/#6ff6c8/);
  const twice = render({...input,moves:[{from:13,to:11},{from:13,to:11}]});
  assert.match(twice,/>×2<\/text>/);
  const preview = render({...input,alternative:true,moves:[{from:1,to:0}]});
  assert.match(preview,/#ffc654/);
  assert.doesNotMatch(preview,/NaN|Infinity|undefined/);
  assert.match(render({...input,after:true,moves:[{from:25,to:24}]}),/r="26" fill="none" stroke="#6ff6c8"/);
});
