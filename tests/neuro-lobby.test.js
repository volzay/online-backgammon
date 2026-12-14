const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const lobby = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

function extractFunction(signature) {
  const start = lobby.indexOf(signature);
  assert.ok(start >= 0, `${signature} exists`);
  const body = lobby.indexOf('{', start);
  let depth = 0;
  for (let index = body; index < lobby.length; index += 1) {
    if (lobby[index] === '{') depth += 1;
    if (lobby[index] === '}') depth -= 1;
    if (!depth) return lobby.slice(start, index + 1);
  }
  throw new Error(`Unclosed ${signature}`);
}

function element(dataset = {}) {
  const classes = new Set();
  const attributes = new Map();
  return {
    dataset, hidden: false, disabled: false, value: '', validity: { badInput: false }, textContent: '', handlers: {},
    classList: {
      add(value) { classes.add(value); },
      remove(value) { classes.delete(value); },
      contains(value) { return classes.has(value); },
      toggle(value, enabled) { if (enabled) classes.add(value); else classes.delete(value); },
    },
    addEventListener(type, fn) { this.handlers[type] = fn; },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    focus() {}, showModal() { this.open = true; }, close() { this.open = false; this.handlers.close?.(); },
  };
}

function harness({ cleanup } = {}) {
  const options = [
    ['opponent', 'player'], ['opponent', 'bot'],
    ['variant', 'long'], ['variant', 'short'],
    ['access', 'open'], ['access', 'closed'],
    ['allowSpectators', 'yes'], ['allowSpectators', 'no'],
    ['rollMode', 'auto'], ['rollMode', 'manual'],
    ['doublingCube', 'yes'], ['doublingCube', 'no'],
  ].map(([createOption, value]) => element({ createOption, value }));
  const ids = new Map();
  for (const id of ['create-game-panel', 'create-game-form', 'create-password', 'create-match-target', 'create-game-summary', 'create-game-error', 'join-code-panel', 'join-code-form', 'join-code', 'join-password', 'join-code-error']) {
    ids.set(id, element());
  }
  const selectors = new Map();
  for (const selector of ['[data-access-settings]', '[data-password-settings]', '[data-spectator-settings]', '[data-create-close]', '[data-code-close]']) {
    selectors.set(selector, element());
  }
  const heading = element();
  ids.get('create-game-panel').querySelector = selector => selector === 'h2' ? heading : null;
  const submit = element();
  ids.get('create-game-form').querySelector = () => submit;
  const persisted = [];
  let cleanupCalls = 0;
  let activeCalls = 0;
  const context = {
    URLSearchParams,
    document: {
      getElementById(id) { return ids.get(id); },
      querySelectorAll(selector) { assert.equal(selector, '[data-create-option]'); return options; },
      querySelector(selector) {
        assert.ok(selectors.has(selector), selector);
        return selectors.get(selector);
      },
    },
    window: { addEventListener() {} },
    location: { href: '', search: '' },
    tt(key) {
      return ({ bot_hard_neuro: 'Сложный бот-нейро', difficulty_hard_neuro: 'Сложный бот-нейро',
        bot_neuro_long_only: 'Сложный бот-нейро доступен только в длинных нардах.',
        bot_neuro_gate_closed: 'Новые партии с нейроботом временно недоступны до прохождения проверки силы.' })[key] || key;
    },
    NarduApp: { formatMatchTarget: value => value ? 'To ' + value : 'match_unlimited', persistBotGameConfig(config) { persisted.push(JSON.parse(JSON.stringify(config))); } },
    ensureLobbyCleanup: async () => { cleanupCalls += 1; return cleanup ? cleanup() : { ok: true }; },
    loadActiveRoomWithTimeout: async () => { activeCalls += 1; return null; },
    redirectForRoomAuthError: () => false,
    createLocalGameCode: () => 'NEUR-1234',
  };
  vm.createContext(context);
  const maps = ['opponentLabelKeys', 'variantLabelKeys', 'accessLabelKeys', 'botNameKeys', 'botDifficulties']
    .map(name => lobby.match(new RegExp(`^  const ${name} = .+;$`, 'm'))?.[0]);
  assert.ok(maps.every(Boolean));
  const start = lobby.indexOf('  const createGamePanel =');
  const end = lobby.indexOf('\n  syncCreatePanel();', start) + '\n  syncCreatePanel();'.length;
  vm.runInContext([
    ...maps,
    extractFunction('function isSupportedBotVariant'),
    extractFunction('function labelFor'),
    lobby.slice(start, end),
    extractFunction('function goToExistingBotRoom'),
    'globalThis.state = createState;',
  ].join('\n'), context);
  return {
    context, options, ids, selectors, heading, submit, persisted,
    get cleanupCalls() { return cleanupCalls; },
    get activeCalls() { return activeCalls; },
    click(key, value) { return options.find(btn => btn.dataset.createOption === key && btn.dataset.value === value).handlers.click(); },
    sync() { context.syncCreatePanel(); },
    create() { return ids.get('create-game-form').handlers.submit({ preventDefault() {} }); },
  };
}

for (const value of ['', '9']) test(`bot creation persists the optional points target '${value}'`, async () => {
  const h = harness(); h.click('opponent', 'bot');
  h.ids.get('create-match-target').value = value;
  await h.create();
  const target = value ? 9 : null;
  assert.equal(h.persisted[0].matchTarget, target);
  assert.equal(new URL(h.context.location.href, 'https://portal.example/').searchParams.get('matchTarget'), String(target ?? -1));
});

for (const value of ['0', '101', '1.5']) test(`invalid points target '${value}' is rejected before creating a game`, async () => {
  const h = harness(); h.click('opponent', 'bot'); h.ids.get('create-match-target').value = value;
  await h.create();
  assert.equal(h.persisted.length, 0); assert.equal(h.context.location.href, '');
  assert.equal(h.cleanupCalls, 0); assert.equal(h.ids.get('create-game-error').textContent, 'match_target_invalid');
});

test('the form title and submit label follow the opponent and language when switching games', () => {
  const h = harness();
  const dictionaries = app.slice(app.indexOf('const dicts ='), app.indexOf('const serverMessageTranslations ='));
  const dicts = vm.runInNewContext(dictionaries + '\ndicts');
  let language = 'ru';
  h.context.tt = key => dicts[language][key];
  function checkLabels(title, action) {
    assert.equal(h.heading.textContent, title);
    assert.equal(h.submit.textContent, action);
    assert.equal(dicts[language][h.heading.dataset.i18n], title);
    assert.equal(dicts[language][h.submit.dataset.i18n], action);
  }
  h.context.showCreatePanel();
  checkLabels('Создать игру', 'Создать игру');
  h.click('opponent', 'bot');
  checkLabels('Игра с ботом', 'Старт');
  h.click('variant', 'short');
  h.click('doublingCube', 'yes');
  checkLabels('Игра с ботом', 'Старт');
  language = 'en';
  h.sync();
  checkLabels('Game against a bot', 'Start');
  h.click('opponent', 'player');
  checkLabels('Create game', 'Create game');
  language = 'ru';
  h.sync();
  checkLabels('Создать игру', 'Создать игру');
});

test('new-game UI has no difficulty selector in either language', () => {
  assert.doesNotMatch(lobby, /data-create-option="difficulty"|data-bot-settings|data-neuro-note/);
  assert.doesNotMatch(lobby, /Выбрать вид нард и сложность|Choose backgammon type and difficulty/);
  // Retain translations needed to display real identities in existing rooms.
  for (const key of ['difficulty_hard_neuro', 'bot_hard_neuro']) {
    assert.match(app, new RegExp(`${key}: 'Сложный бот-нейро'`));
    assert.match(app, new RegExp(`${key}: 'Hard neural bot'`));
  }
});

for (const variant of ['long', 'short']) {
  for (const staleDifficulty of [undefined, 'easy', 'medium', 'hard-neuro']) {
    test(`new ${variant} game always launches hard, including stale difficulty ${staleDifficulty}`, async () => {
      const h = harness();
      h.click('opponent', 'bot');
      h.click('variant', variant);
      if (staleDifficulty) h.context.state.difficulty = staleDifficulty;
      await h.create();
      const url = new URL(h.context.location.href, 'https://portal.example/');
      assert.equal(url.searchParams.get('difficulty'), 'hard');
      assert.equal(url.searchParams.get('opp'), 'bot_hard');
      assert.equal(url.searchParams.get('oppR'), '1500');
      assert.equal(url.searchParams.get('variant'), variant);
      assert.equal(h.persisted[0].difficulty, 'hard');
      assert.equal(h.ids.get('create-game-error').textContent, '');
    });
  }
}

test('changing variant and reopening the panel keeps only the hard bot in the summary', () => {
  const h = harness();
  h.click('opponent', 'bot');
  for (const variant of ['short', 'long']) {
    h.context.state.difficulty = 'easy';
    h.click('variant', variant);
    h.context.showCreatePanel();
    assert.equal(h.context.state.difficulty, 'hard');
    assert.match(h.ids.get('create-game-summary').textContent, /bot_hard/);
    assert.doesNotMatch(h.ids.get('create-game-summary').textContent, /easy|medium|neuro/);
  }
});

test('returning to an existing neural room does not downgrade it to an easy or hard bot', () => {
  const h = harness();
  assert.equal(h.context.goToExistingBotRoom({ code: 'NEUR-4567', opponent: 'bot', botDifficulty: 'hard-neuro', variant: 'long', playerColor: 'dark' }), true);
  assert.equal(h.persisted[0].difficulty, 'hard-neuro');
  assert.equal(h.persisted[0].botName, 'Сложный бот-нейро');
  const url = new URL(h.context.location.href, 'https://portal.example/');
  assert.equal(url.searchParams.get('difficulty'), 'hard-neuro');
  assert.equal(url.searchParams.get('color'), 'dark');
  assert.equal(url.searchParams.get('oppR'), '1500');
});

test('an unsupported restored short neural room cannot navigate or persist a disguised ordinary bot', () => {
  const h = harness();
  assert.equal(h.context.goToExistingBotRoom({ code: 'NEUR-4567', opponent: 'bot', botDifficulty: 'hard-neuro', variant: 'short' }), false);
  assert.equal(h.persisted.length, 0);
  assert.equal(h.context.location.href, '');
});

for (const [difficulty, rating] of [['easy', '900'], ['medium', '1200'], ['hard', '1500']]) {
  test(`continuing an existing ${difficulty} room preserves its identity`, () => {
    const h = harness();
    assert.equal(h.context.goToExistingBotRoom({ code: 'OLDG-2345', opponent: 'bot', botDifficulty: difficulty, variant: 'short' }), true);
    const url = new URL(h.context.location.href, 'https://portal.example/');
    assert.equal(url.searchParams.get('difficulty'), difficulty);
    assert.equal(url.searchParams.get('oppR'), rating);
    assert.equal(h.persisted[0].difficulty, difficulty);
  });
}

test('bot with doubling cube still uses manual rolls with the sole hard bot', async () => {
  const h = harness();
  h.click('opponent', 'bot');
  h.click('doublingCube', 'yes');
  assert.equal(h.options.find(button => button.dataset.createOption === 'rollMode' && button.dataset.value === 'auto').disabled, true);
  await h.create();
  const url = new URL(h.context.location.href, 'https://portal.example/');
  assert.equal(url.searchParams.get('doublingCube'), 'true');
  assert.equal(url.searchParams.get('rollMode'), 'manual');
  assert.equal(url.searchParams.get('difficulty'), 'hard');
});

test('manual dice selection reaches a new bot game in both variants', async () => {
  for (const variant of ['long', 'short']) {
    const h = harness();
    h.click('opponent', 'bot');
    h.click('variant', variant);
    h.click('rollMode', 'manual');
    await h.create();
    const url = new URL(h.context.location.href, 'https://portal.example/');
    assert.equal(url.searchParams.get('rollMode'), 'manual');
    assert.equal(url.searchParams.get('variant'), variant);
  }
});
