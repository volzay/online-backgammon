const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const account = { id: 'account', createdAt: '2026-10-21T00:00:00Z' };
const accountKey = 'narduh-onboarding-v1:account';
const newDate = '2026-11-15T04:00:00Z';
const flush = () => new Promise(resolve => setImmediate(resolve));

function createBrowser({ sessionUser } = {}) {
  const data = new Map();
  const authUpdates = [];
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };

  function openPage(url = '/index.html', user = account, { lang = 'ru', panelOpen = false } = {}) {
    const destination = new URL(url, 'https://example.test');
    const visits = [];
    class Element {
      constructor() {
        this.textContent = '';
        this.style = {};
        this.hidden = false;
        this.checked = false;
        this.listeners = new Map();
      }
      addEventListener(name, listener) { this.listeners.set(name, listener); }
      dispatch(name, extra = {}) {
        this.listeners.get(name)?.({ target: this, currentTarget: this, preventDefault() {}, ...extra });
      }
      click() { this.dispatch('click'); }
      setAttribute(name, value) { this[name] = value; }
      removeAttribute(name) { delete this[name]; }
      focus() {}
    }
    const launcher = new Element();
    const panel = Object.assign(new Element(), { hidden: !panelOpen });
    let scrollY = 0;
    const field = Object.assign(new Element(), {
      scrollIntoView() {},
      getBoundingClientRect: () => ({ top: 250 - scrollY, left: 40, bottom: 350 - scrollY, right: 480, width: 440, height: 100 }),
    });
    const graph = { ...field, getBoundingClientRect: () => ({ ...field.getBoundingClientRect(), height: 70, bottom: 320 - scrollY }) };
    const insights = {
      ...field,
      getBoundingClientRect: () => ({ ...field.getBoundingClientRect(), height: 200, bottom: 450 - scrollY }),
      querySelector: name => name === '#rating-series' ? graph : null,
    };
    function visibleControls(selector) {
      if (selector === '#account .account-summary') return [{
        ...field, getClientRects: () => [field.getBoundingClientRect()],
        querySelector: name => name === '.account-insights:not([hidden])' ? insights : null,
      }];
      if (panel.hidden || !(selector.startsWith('[data-create-option') || selector === '#create-match-target')) return [];
      return [Object.assign(new Element(), {
        dataset: { value: selector.includes('data-value="yes"') ? 'yes' : 'auto' },
        getClientRects: () => [field.getBoundingClientRect()],
        getBoundingClientRect: field.getBoundingClientRect,
        scrollIntoView() {},
        closest: name => name === '.create-field' ? field : null,
      })];
    }
    const parts = new Map();
    function part(selector) {
      if (!parts.has(selector)) parts.set(selector, new Element());
      return parts.get(selector);
    }
    part('.onboarding-card').getBoundingClientRect = () => ({ width: 360, height: 200 });
    const dialog = Object.assign(new Element(), {
      open: false,
      showModal() { this.open = true; },
      close() { this.open = false; this.dispatch('close'); },
      querySelector: part,
      querySelectorAll: () => Array.from({ length: 4 }, () => new Element()),
    });
    const practiceSlot = Object.assign(new Element(), {
      hidden: true, getBoundingClientRect: () => ({ bottom: 80 }),
      firstElementChild: Object.assign(new Element(), { dataset: {}, querySelector: part }),
    });
    const isPractice = destination.pathname === '/room.html' && destination.searchParams.has('practice');
    const document = {
      readyState: 'complete',
      body: { append() {}, classList: { contains: name => isPractice && name === 'practice-room' } },
      documentElement: { lang, clientWidth: 1000, clientHeight: 800, scrollHeight: 1500 },
      createElement: () => dialog,
      addEventListener() {},
      removeEventListener() {},
      getElementById: id => id === 'create-game-panel' && destination.pathname === '/index.html' ? panel
        : id === 'practice-guide-slot' && isPractice ? practiceSlot : null,
      querySelector: () => null,
      querySelectorAll: selector => selector === '[data-onboarding-start]'
        && ['/index.html', '/settings.html'].includes(destination.pathname) ? [launcher] : visibleControls(selector),
    };
    let onResize;
    let pendingFrame;
    const window = {
      NarduApp: { getUser: () => user },
      get scrollY() { return scrollY; },
      scrollBy({ top }) { scrollY += top; },
      addEventListener(name, fn) { if (name === 'resize') onResize = fn; },
      removeEventListener() {},
    };
    if (sessionUser) window.NarduSupabase = {
      configured: () => true,
      client: async () => ({
        auth: {
          getSession: async () => ({ data: { session: { user: sessionUser } } }),
          async updateUser({ data }) {
            authUpdates.push(data.site_guide_disabled);
            return { data: { user: sessionUser } };
          },
        },
      }),
    };
    const context = vm.createContext({
      window, document, HTMLElement: Element, URLSearchParams,
      localStorage: storage,
      location: { pathname: destination.pathname, search: destination.search, assign: url => visits.push(url) },
      requestAnimationFrame(fn) { pendingFrame = fn; return 1; },
      cancelAnimationFrame() {},
      MutationObserver: class { observe() {} disconnect() {} },
    });
    vm.runInContext(source('onboarding.js'), context);
    if (isPractice) {
      const nodes = new Map();
      for (const [selector, kind] of [['.bear-track.white', 'bear-track'], ['#board [data-point="5"]', 'point']]) {
        const classes = new Set([kind]);
        nodes.set(selector, Object.assign(part(selector), {
          dataset: { point: '5' }, getBoundingClientRect: field.getBoundingClientRect,
          classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
        }));
      }
      document.querySelector = selector => nodes.get(selector) || null;
      window.NarduController = { getState: () => ({}) };
      window.NarduGame = { legalNextMoves: () => [{ from: 5, bearOff: true }] };
      const events = new Element();
      window.addEventListener = events.addEventListener.bind(events);
      practiceSlot.update = detail => {
        events.dispatch('nardu:practicechange', { detail: { bearOff: true, canMove: true, offCount: 0, ...detail } });
        pendingFrame();
      };
      vm.runInContext(source('practice-guide.js'), context);
    }
    function resize(width, height) {
      document.documentElement.clientWidth = width;
      document.documentElement.clientHeight = height;
      onResize();
      pendingFrame?.();
    }
    return { dialog, launcher, part, visits, panel, practiceSlot, resize, guide: window.NarduOnboarding };
  }

  return {
    openPage,
    authUpdates,
    signIn(user = account) { openPage('/login.html', null).guide.offer(user); },
    saved: () => JSON.parse(data.get(accountKey) ?? 'null'),
    save: state => data.set(accountKey, JSON.stringify(state)),
  };
}

test('an explicit login offers the guide to accounts created before the guide launched', () => {
  const browser = createBrowser();
  assert.equal(browser.openPage().dialog.open, false);
  browser.signIn();
  const lobby = browser.openPage();
  assert.equal(lobby.dialog.open, true);
  assert.equal(lobby.part('.onboarding-title').textContent, 'Знакомство с сайтом');
  assert.equal(browser.saved().status, 'pending');
});

test('recent registrations still recover the offer from an existing matching session', async () => {
  const userWithoutDate = { id: account.id };
  const matching = createBrowser({ sessionUser: { id: account.id, created_at: newDate } });
  const mismatched = createBrowser({ sessionUser: { id: 'other', created_at: newDate } });
  const sameAccount = matching.openPage('/index.html', userWithoutDate);
  const otherAccount = mismatched.openPage('/index.html', userWithoutDate);
  await flush();
  assert.equal(sameAccount.dialog.open, true);
  assert.equal(otherAccount.dialog.open, false);
  assert.equal(mismatched.saved(), null);
});

test('legacy skipped and completed states are reoffered only on a new login', () => {
  for (const status of ['skipped', 'completed']) {
    const browser = createBrowser();
    browser.save({ status, step: 4 });
    assert.equal(browser.openPage().dialog.open, false);
    browser.signIn();
    const lobby = browser.openPage();
    assert.equal(lobby.dialog.open, true);
    lobby.part('.onboarding-skip').click();
    assert.equal(lobby.dialog.open, false);
    assert.equal(browser.saved().status, 'skipped');
    const refreshedLobby = browser.openPage();
    assert.equal(refreshedLobby.dialog.open, false);
    assert.equal(refreshedLobby.launcher.hidden, false);
    browser.signIn();
    assert.equal(browser.openPage().dialog.open, true);
  }
});

test('the guide is offered after a login that returns directly to account settings', () => {
  const browser = createBrowser();
  browser.signIn();
  const settings = browser.openPage('/settings.html#account');
  assert.equal(settings.dialog.open, true);
  settings.part('.onboarding-next').click();
  assert.deepEqual(settings.visits, ['index.html']);
  assert.equal(browser.openPage().part('.onboarding-title').textContent, 'Новая партия');
});

function chooseOptOut(page, checked) {
  const checkbox = page.part('.onboarding-opt-out');
  checkbox.checked = checked;
  checkbox.dispatch('change');
}

test('the opt-out suppresses later offers and leaves the manual launcher available', () => {
  const browser = createBrowser();
  browser.signIn();
  const lobby = browser.openPage();
  assert.equal(lobby.part('.onboarding-opt-out-label').textContent, 'Больше не показывать');
  assert.equal(lobby.part('.onboarding-opt-out').checked, false);
  chooseOptOut(lobby, true);
  lobby.part('.onboarding-skip').click();
  browser.signIn();
  const nextLobby = browser.openPage();
  assert.equal(nextLobby.dialog.open, false);
  nextLobby.launcher.click();
  assert.equal(nextLobby.dialog.open, true);
  assert.equal(nextLobby.part('.onboarding-title').textContent, 'Новая партия');
});

test('unchecking the opt-out before leaving the guide restores offers after login', () => {
  const browser = createBrowser();
  browser.signIn();
  const lobby = browser.openPage();
  chooseOptOut(lobby, true);
  chooseOptOut(lobby, false);
  lobby.part('.onboarding-skip').click();
  browser.signIn();
  assert.equal(browser.openPage().dialog.open, true);
});

test('an account opt-out is honored on a device with no local guide state', async () => {
  const browser = createBrowser();
  const optedOut = { ...account, createdAt: newDate, siteGuideDisabled: true };
  assert.equal(browser.openPage('/index.html', optedOut).dialog.open, false);
  assert.equal(browser.saved(), null);
  browser.signIn(optedOut);
  const lobby = browser.openPage('/index.html', optedOut);
  await flush();
  assert.equal(lobby.dialog.open, false);
  assert.equal(lobby.launcher.hidden, false);
});

test('the choice is written to the matching signed-in account in order', async () => {
  const matching = createBrowser({ sessionUser: { id: account.id } });
  const mismatched = createBrowser({ sessionUser: { id: 'other' } });
  for (const browser of [matching, mismatched]) {
    browser.signIn();
    const lobby = browser.openPage();
    chooseOptOut(lobby, true);
    chooseOptOut(lobby, false);
  }
  await flush();
  assert.deepEqual(matching.authUpdates, [true, false]);
  assert.deepEqual(mismatched.authUpdates, []);
});

test('guest opt-out stays in this browser and does not affect a registered player', async () => {
  const browser = createBrowser({ sessionUser: { id: account.id } });
  const guest = browser.openPage('/index.html', { id: 'guest-a', guest: true });
  assert.equal(guest.dialog.open, true);
  chooseOptOut(guest, true);
  guest.part('.onboarding-skip').click();
  assert.equal(browser.openPage('/index.html', { id: 'guest-b', guest: true }).dialog.open, false);
  browser.signIn();
  assert.equal(browser.openPage().dialog.open, true);
  await flush();
  assert.deepEqual(browser.authUpdates, []);
});

test('skipping the practice guide keeps the opt-out selected in the welcome', () => {
  const browser = createBrowser();
  browser.signIn();
  let page = browser.openPage();
  chooseOptOut(page, true);
  for (const destination of ['settings.html', 'index.html', 'room.html?practice=1']) {
    for (let step = 0; step < 20 && !page.visits.length; step += 1) {
      page.part('.onboarding-next').click();
    }
    assert.deepEqual(page.visits, [destination]);
    page = browser.openPage(destination);
  }
  assert.equal(page.practiceSlot.hidden, false);
  page.part('.practice-guide-skip').click();
  assert.equal(page.practiceSlot.hidden, true);
  assert.equal(browser.saved().status, 'skipped');
  browser.signIn();
  assert.equal(browser.openPage().dialog.open, false);
});

test('an invitation landing defers the offer until the player returns to the ordinary lobby', () => {
  const browser = createBrowser();
  browser.signIn();
  const invitation = browser.openPage('/index.html?join=ABCD-EFGH');
  assert.equal(invitation.dialog.open, false);
  assert.equal(invitation.launcher.hidden, false);
  assert.equal(browser.saved().status, 'pending');
  assert.equal(browser.openPage().dialog.open, true);
});

function forwardTo(page, title) {
  for (let i = 0; i < 20 && !page.visits.length; i++) {
    if (page.part('.onboarding-title').textContent === title) return;
    page.part('.onboarding-next').click();
  }
  assert.fail('Guide step not reached: ' + title);
}

test('the setup preview highlights the form, resumes after reload and restores its previous visibility', () => {
  for (const panelOpen of [false, true]) {
    const browser = createBrowser();
    const page = browser.openPage('/index.html', account, { panelOpen });
    page.launcher.click();
    forwardTo(page, 'Создать игру');
    assert.equal(page.panel.hidden, !panelOpen);
    page.part('.onboarding-next').click();
    assert.equal(page.panel.hidden, false);
    assert.equal('data-onboarding-preview' in page.panel, !panelOpen);
    assert.equal(page.part('.onboarding-spotlight').hidden, false);
    assert.match(page.part('.onboarding-text').textContent, /обоими кубиками/);
    page.part('.onboarding-back').click();
    assert.equal(page.panel.hidden, !panelOpen);
    assert.equal('data-onboarding-preview' in page.panel, false);
    forwardTo(page, 'Куб удвоения');
    assert.match(page.part('.onboarding-text').textContent, /до своего броска/);
    assert.deepEqual(page.visits, []);
    const resumed = browser.openPage();
    assert.equal(resumed.part('.onboarding-title').textContent, 'Куб удвоения');
    assert.equal(resumed.panel.hidden, false);
    resumed.dialog.dispatch('cancel');
    assert.equal(resumed.panel.hidden, true);
    assert.equal('data-onboarding-preview' in resumed.panel, false);
    page.part('.onboarding-skip').click();
    assert.equal(page.panel.hidden, !panelOpen);
  }
});

test('guest tours cover setup and practice without account, chat or voice controls', () => {
  for (const lang of ['ru', 'en']) {
    const page = createBrowser().openPage('/index.html', { id: 'guest', guest: true }, { lang });
    const titles = [];
    const copy = [];
    page.part('.onboarding-next').click();
    for (let i = 0; i < 20 && !page.visits.length; i++) {
      titles.push(page.part('.onboarding-title').textContent);
      copy.push(page.part('.onboarding-text').textContent);
      if (titles.length >= 5 && titles.length <= 8) {
        assert.equal(page.panel.hidden, false);
        assert.equal(page.part('.onboarding-spotlight').hidden, false);
      } else assert.equal(page.panel.hidden, true);
      page.part('.onboarding-next').click();
    }
    assert.equal(titles.length, 12);
    assert.doesNotMatch([...titles, ...copy].join(' '), /личный кабинет|чат|микрофон|голосовые|account|chat|microphone|voice messages/i);
    assert.match(copy[0], lang === 'ru' ? /длинные или короткие.*Продолжить/ : /long or short.*Continue/);
    assert.match(copy[1], lang === 'ru' ? /Войти.*В игре.*Смотреть/ : /Join.*In game.*Watch/);
    assert.match(copy[2], lang === 'ru' ? /С ботом.*По кнопке.*Старт/ : /the bot.*button.*Start/);
    assert.doesNotMatch(copy[2], /сложным ботом|hard bot/i);
    assert.match(copy[4], lang === 'ru' ? /Бросить свой кубик/ : /Roll my die/);
    assert.match(copy[6], /64.*1.*2/);
    assert.match(copy[6], lang === 'ru' ? /соперник получит 1 очко/ : /opponent gets 1 point/);
    assert.match(copy[7], lang === 'ru' ? /от 1 до 100.*пустым/ : /1 to 100.*blank/);
    assert.match(copy[9], lang === 'ru' ? /Игроки.*Пригласить.*зрителей/ : /Players.*Invite.*spectator/);
    assert.equal(titles[10], lang === 'ru' ? 'Живые нарды' : 'Playful backgammon');
    assert.match(copy[10], lang === 'ru'
      ? /меню «⋯».*Живые нарды.*Кубики с ручками.*Шашки с лапками.*Фон доски.*Море.*Мельница.*Закат.*Обычный/s
      : /⋯ menu.*Playful backgammon.*Waving dice.*Running checkers.*Board background.*Sea.*Windmill.*Sunset.*Classic/s);
    assert.match(copy[11], lang === 'ru' ? /длинные нарды без рейтинга/ : /unrated game of long backgammon/);
    assert.match(copy[11], lang === 'ru' ? /выберите её и нажмите на свой лоток/ : /select it and then click or tap your tray/);
    assert.deepEqual(page.visits, ['room.html?practice=1']);
  }
});

test('registered tours explain room chat and voice controls in both languages', () => {
  for (const lang of ['ru', 'en']) {
    const browser = createBrowser();
    const settings = browser.openPage('/settings.html', account, { lang });
    settings.launcher.click();
    forwardTo(settings, lang === 'ru' ? 'Видимость рейтинга' : 'Rating visibility');
    settings.part('.onboarding-next').click();
    const page = browser.openPage('/index.html', account, { lang });
    const chat = page.part('.onboarding-text').textContent;
    page.part('.onboarding-next').click();
    const voice = page.part('.onboarding-text').textContent;
    assert.match(chat, lang === 'ru' ? /зарегистрированным игрокам.*«Чат» рядом с «Проверкой».*вертикальном режиме.*под доской/s : /registered players.*Chat next to Verify.*portrait mode.*below the board/s);
    assert.match(chat, lang === 'ru' ? /Отправить.*Enter.*пробной партии чата нет/ : /Send.*Enter.*unavailable in practice/);
    assert.match(voice, lang === 'ru'
      ? /доступ к микрофону.*телефоне удерживайте.*Отпустите.*отправить.*компьютере.*кнопку с квадратом.*закройте чат.*не отпускайте/s
      : /microphone access.*phone, hold.*Release to send.*computer.*red button.*close the chat.*keep holding/s);
  }
});

test('room tips resume for registered players without opening chat or starting a recording', () => {
  const browser = createBrowser();
  const settings = browser.openPage('/settings.html');
  settings.launcher.click();
  forwardTo(settings, 'Видимость рейтинга');
  settings.part('.onboarding-next').click();
  assert.deepEqual(settings.visits, ['index.html']);
  const chat = browser.openPage();
  assert.equal(chat.part('.onboarding-title').textContent, 'Чат в игровой комнате');
  assert.equal(chat.part('.onboarding-chat').hidden, false);
  assert.equal(chat.part('.onboarding-spotlight').hidden, true);
  chat.part('.onboarding-next').click();
  assert.deepEqual(chat.visits, []);
  const voice = browser.openPage('/index.html', account, { lang: 'en' });
  assert.equal(voice.part('.onboarding-title').textContent, 'Voice messages');
  assert.equal(voice.part('.onboarding-mic').hidden, false);
  assert.equal(voice.part('.onboarding-chat').hidden, true);
  voice.part('.onboarding-back').click();
  assert.equal(voice.part('.onboarding-title').textContent, 'Game chat');
  voice.part('.onboarding-next').click();
  voice.part('.onboarding-next').click();
  assert.equal(voice.part('.onboarding-title').textContent, 'Playful backgammon');
  assert.equal(voice.part('.onboarding-mic').hidden, true);
  assert.deepEqual(voice.visits, []);
  const live = browser.openPage();
  assert.equal(live.part('.onboarding-title').textContent, 'Живые нарды');
  assert.equal(live.part('.onboarding-live').hidden, false);
  assert.equal(live.part('.onboarding-spotlight').hidden, true);
  live.part('.onboarding-next').click();
  assert.equal(live.part('.onboarding-guide').hidden, false);
  assert.equal(live.part('.onboarding-live').hidden, true);
  assert.equal(live.part('.onboarding-title').textContent, 'Пробная партия с ботом');
  assert.deepEqual(live.visits, []);
  assert.doesNotMatch(source('onboarding.js'), /getUserMedia|MediaRecorder|sendChatMessage/);
});

test('both practice guides highlight the tray only after a legal selection and reset on undo', () => {
  for (const lang of ['ru', 'en']) {
    const { practiceSlot, part } = createBrowser().openPage('/room.html?practice=1', account, { lang });
    const point = part('#board [data-point="5"]');
    const tray = part('.bear-track.white');
    const message = () => part('.onboarding-text').textContent;
    practiceSlot.update();
    assert.match(message(), lang === 'ru' ? /Выберите.*нажмите на лоток.*Белые/ : /Select.*click or tap the White tray/);
    assert.ok(point.classList.contains('practice-target'));
    assert.equal(tray.classList.contains('practice-target'), false);
    tray.classList.add('target');
    practiceSlot.update({ selected: 5 });
    assert.equal(point.classList.contains('practice-target'), false);
    assert.ok(tray.classList.contains('practice-target'));
    assert.equal(tray.role, 'button');
    assert.match(message(), lang === 'ru' ? /щёлкните.*лотку.*коснитесь/ : /Click or tap the highlighted tray/);
    tray.classList.remove('target');
    practiceSlot.update({ offCount: 1 });
    assert.equal(tray.role, undefined);
    assert.match(message(), lang === 'ru' ? /«Снять».*перетащить/ : /Bear off.*drag/);
    practiceSlot.update({ offCount: 0 });
    assert.ok(point.classList.contains('practice-target'));
  }
});

test('in-progress tours from before the settings preview resume at the same topic', () => {
  const browser = createBrowser();
  for (const [step, url, title] of [
    [0, '/index.html', 'Свободные столы'],
    [3, '/index.html', 'Войти по коду'],
    [7, '/settings.html', 'История партий'],
    [10, '/settings.html', 'Настройки игры'],
    [12, '/index.html', 'Пробная партия с ботом'],
  ]) {
    browser.save({ status: 'active', step });
    assert.equal(browser.openPage(url).part('.onboarding-title').textContent, title);
  }
});

test('pre-redesign lobby anchors resume on the replacement control and keep their next step', () => {
  for (const [target, title, next] of [
    ['#game-sessions-title', 'Свободные столы', 'Играть с ботом'],
    ['#online-players-title', 'Игроки', 'Личный кабинет'],
    ['.topnav a[href="settings.html#account"], .user-chip[data-go="settings.html"]', 'Личный кабинет', 'В кабинет'],
  ]) {
    const browser = createBrowser();
    browser.save({ status: 'active', step: 0, target });
    const page = browser.openPage();
    assert.equal(page.part('.onboarding-title').textContent, title);
    const advance = page.part('.onboarding-next');
    if (next === 'В кабинет') assert.equal(advance.textContent, next);
    advance.click();
    if (next === 'В кабинет') assert.deepEqual(page.visits, ['settings.html']);
    else assert.equal(page.part('.onboarding-title').textContent, next);
  }
});

test('account steps cover copying available moves and previewing checker contrast in both languages', () => {
  for (const lang of ['ru', 'en']) {
    const page = createBrowser().openPage('/settings.html', account, { lang });
    page.launcher.click();
    assert.match(page.part('.onboarding-text').textContent, lang === 'ru' ? /доля побед.*рейтинг/ : /win rate.*rating/);
    forwardTo(page, lang === 'ru' ? 'История партий' : 'Match history');
    assert.match(page.part('.onboarding-text').textContent, lang === 'ru'
      ? /смартфоне.*карточке.*Копировать.*ходов.*Проверить броски/
      : /phone.*game card.*Copy.*moves.*Check rolls/);
    forwardTo(page, lang === 'ru' ? 'Доска и шашки' : 'Board and checkers');
    assert.match(page.part('.onboarding-text').textContent, lang === 'ru' ? /Белые.*Чёрные/ : /White.*Black/);
  }
});

test('rotating to landscape leaves room for the guide below the highlighted cube controls', () => {
  const page = createBrowser().openPage();
  page.launcher.click();
  forwardTo(page, 'Куб удвоения');
  page.resize(740, 360);
  const mark = page.part('.onboarding-spotlight');
  const card = page.part('.onboarding-card');
  assert.equal(mark.hidden, false);
  assert.ok(parseFloat(mark.style.top) >= 0);
  assert.ok(parseFloat(mark.style.top) + parseFloat(mark.style.height) < parseFloat(card.style.top));
  assert.ok(parseFloat(card.style.top) + card.getBoundingClientRect().height <= 360);
});

test('compact landscape screens highlight the rating plot without covering it with the guide', () => {
  const page = createBrowser().openPage('/settings.html');
  page.launcher.click();
  const mark = page.part('.onboarding-spotlight');
  assert.equal(parseFloat(mark.style.height), 210);
  page.resize(568, 320);
  assert.equal(parseFloat(mark.style.height), 80);
  assert.ok(parseFloat(mark.style.top) + parseFloat(mark.style.height) < parseFloat(page.part('.onboarding-card').style.top));
  page.resize(390, 844);
  assert.equal(parseFloat(mark.style.height), 210);
});
