const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const settings = fs.readFileSync(path.join(__dirname, '..', 'settings.html'), 'utf8');
const copySource = settings.slice(settings.indexOf('function gameExportText('), settings.indexOf('function renderFriends('));

function harness({ clipboard, legacyResult = true, legacyError } = {}) {
  const state = { children: [], messages: [], copied: null, legacyCalls: 0, focus: null };
  const button = { focus() { state.focus = button; } };
  const document = {
    activeElement: button,
    body: { appendChild(element) { state.children.push(element); } },
    createElement() {
      const element = {
        value: '', style: {},
        setAttribute() {},
        focus() { state.focus = element; },
        select() { element.selected = element.value; },
        setSelectionRange(start, end) { element.selected = element.value.slice(start, end); },
        remove() { state.children.splice(state.children.indexOf(element), 1); },
      };
      return element;
    },
    execCommand(command) {
      assert.equal(command, 'copy');
      state.legacyCalls += 1;
      assert.equal(state.focus, state.children.at(-1), 'the text field must be focused for mobile selection');
      assert.equal(state.children.at(-1).selected, state.children.at(-1).value);
      if (legacyError) throw legacyError;
      if (legacyResult) state.copied = state.children.at(-1).selected;
      return legacyResult;
    },
  };
  const context = vm.createContext({
    document, navigator: { clipboard },
    tr: (key, fallback) => key === 'game_pips' ? 'Пройдено пунктов (белые / тёмные)' : fallback,
    NarduApp: { gameResultSummary: game => ({ winner: game.winner }) },
    localizedOpponentName: name => name,
    resultText: game => game.result,
    resultTypeText: type => type,
    accountState: { profile: { games: [] } },
    flash: message => state.messages.push(message),
  });
  vm.runInContext(copySource, context);
  return { context, state, button };
}

const game = {
  resultKey: 'COPY-TEST:round-1', roomCode: 'COPY-TEST',
  at: '2026-12-07T10:00:00.000Z', opponent: 'Copy fixture',
  result: 'win', resultType: 'normal', score: { white: 1, dark: 0 },
  ratingAfter: 1012, delta: 12, mode: 'long', winner: 'white',
  history: [
    { color: 'white', from: 6, to: 'bearoff', die: 6, at: '10:01' },
    { color: 'white', roll: '6:1', at: '10:00', sha256: 'fixture-proof' },
  ],
};

test('account copy uses the Clipboard API when it succeeds', async () => {
  let written;
  const { context, state } = harness({ clipboard: { async writeText(text) { written = text; } } });
  context.accountState.profile.games = [game];
  await context.copyAccountGame(0);
  assert.match(written, /Партия: COPY-TEST:round-1/);
  assert.equal(state.legacyCalls, 0);
  assert.deepEqual(state.messages, ['Партия скопирована.']);
});

test('a rejected Clipboard API falls back and copies the full game in move order', async () => {
  const { context, state, button } = harness({ clipboard: { async writeText() { throw new Error('NotAllowedError'); } } });
  context.accountState.profile.games = [game];
  await context.copyAccountGame(0);
  assert.match(state.copied, /Комната: COPY-TEST/);
  assert.match(state.copied, /Пройдено пунктов \(белые \/ тёмные\): 1–0/);
  assert.doesNotMatch(state.copied, /Счёт: 1-0/);
  assert.match(state.copied, /Рейтинг: 1012 \(\+12\)/);
  assert.match(state.copied, /#1 Белые: бросок 6:1\nВремя: 10:00\nSHA-256: fixture-proof/);
  assert.match(state.copied, /#2 Белые: 6 -> снято · кубик 6/);
  assert.equal(state.legacyCalls, 1);
  assert.equal(state.children.length, 0);
  assert.equal(state.focus, button);
  assert.deepEqual(state.messages, ['Партия скопирована.']);
});

test('browsers without Clipboard API can copy a game without move history', async () => {
  const { context, state, button } = harness();
  context.accountState.profile.games = [{ ...game, history: [] }];
  await context.copyAccountGame(0);
  assert.match(state.copied, /Истории пока нет\./);
  assert.equal(state.children.length, 0);
  assert.equal(state.focus, button);
});

for (const legacy of [{ legacyResult: false }, { legacyError: new Error('Copy blocked') }]) {
  test(`failed legacy copy (${legacy.legacyError ? 'exception' : 'false result'}) never reports success and cleans up`, async () => {
    const { context, state, button } = harness({
      clipboard: { async writeText() { throw new Error('Permission denied'); } }, ...legacy,
    });
    context.accountState.profile.games = [game];
    await assert.rejects(context.copyAccountGame(0), /Не удалось скопировать\./);
    assert.deepEqual(state.messages, []);
    assert.equal(state.children.length, 0);
    assert.equal(state.focus, button);
  });
}

test('an unsuccessful copy with no Clipboard API does not claim success', async () => {
  const { context, state } = harness({ legacyResult: false });
  context.accountState.profile.games = [game];
  await assert.rejects(context.copyAccountGame(0), /Не удалось скопировать\./);
  assert.deepEqual(state.messages, []);
});
