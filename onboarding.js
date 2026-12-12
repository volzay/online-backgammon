(function () {
  'use strict';

  const storagePrefix = 'narduh-onboarding-v1:';
  // Include accounts created on the day the site guide first went live.
  const guideLaunch = Date.parse('2026-11-14T00:00:00+05:00');
  const lobby = 'index.html';
  const account = 'settings.html';
  const setupSteps = [
    [lobby, '[data-create-option="rollMode"]',
      ['Бросок и первый ход', 'Выберите автобросок или «По кнопке». Во втором случае каждый нажимает «Бросить свой кубик» под доской. У кого больше, тот ходит обоими кубиками. При равенстве бросают снова.'],
      ['Dice and the first turn', 'Choose Automatic or Roll button. With the button, each player selects Roll my die below the board. The player with the higher roll uses both dice. Roll again on a tie.']],
    [lobby, '[data-create-option="doublingCube"]',
      ['Куб удвоения', 'Чтобы предложить удвоение, нажмите куб на баре до своего броска. Если вы играете с человеком и включён автобросок, куб можно предложить и во время броска или хода соперника.'],
      ['Doubling cube', 'Tap the cube on the center bar before you roll to offer a double. With automatic rolls against another player, you can also offer during their roll or move.']],
    [lobby, '[data-create-option="doublingCube"][data-value="yes"]',
      ['Принять куб или сдаться', 'В начале на кубе «64», а на кону 1 очко. Примете первое удвоение — на кону 2 очка. Куб сдвинется к вашему дому, и только вы сможете удвоить снова. Сдадитесь — соперник получит 1 очко.'],
      ['Accept or resign', 'The cube starts on 64 with 1 point at stake. Accept the first double to play for 2 points. The cube moves to your side and only you can double next. If you resign, your opponent gets 1 point.']],
    [lobby, '#create-match-target',
      ['До скольких очков', 'Укажите целое число от 1 до 100. Например, в матче до 5 очков побеждает тот, кто первым наберёт 5 или больше. Оставьте поле пустым, чтобы играть без лимита.'],
      ['Points to win', 'Enter a whole number from 1 to 100. In a 5-point match, the first player to reach at least 5 points wins. Leave the field blank to play without a points limit.']],
  ];
  const lobbySteps = [
    [lobby, '#game-sessions-title',
      ['Открытые партии', 'В «Игровых сессиях» выберите длинные или короткие нарды и нажмите «Войти». В разделе «В игре» можно нажать «Смотреть», если игроки разрешили зрителей.'],
      ['Open games', 'Filter Game sessions by long or short backgammon and select Join. Under In game, select Watch to follow a game that allows spectators.']],
    [lobby, '[data-action="bot"]',
      ['Играть с ботом', 'В длинных и коротких нардах вы играете со сложным ботом. Выберите вид нард и настройте партию. С кубом удвоения включается режим «По кнопке».'],
      ['Play against a bot', 'You play the hard bot in both long and short backgammon. Choose a variant and set up your game. With the doubling cube on, use the button to roll.']],
    [lobby, '[data-action="create"]',
      ['Создать игру', 'Здесь вы играете с другим человеком. Откройте комнату для всех или задайте пароль для закрытой игры. Отдельно решите, пускать ли зрителей. Дальше посмотрим настройки без создания комнаты.'],
      ['Create game', 'Play another person in a public room or set a password for a private one. You can also allow spectators. Next, preview the game settings without creating a room.']],
    ...setupSteps,
    [lobby, '[data-action="code"]',
      ['Войти по коду', 'Введите код комнаты или откройте ссылку от соперника. По ссылке код заполнится автоматически. Для закрытой игры понадобится ещё и пароль.'],
      ['Join by code', 'Enter the room code or open the invitation link to fill it in automatically. Private rooms also require a password.']],
    [lobby, '#online-players-title',
      ['Игроки на сайте', 'Нажмите «Пригласить» рядом со свободным игроком. Выберите вид нард, режим броска, куб, лимит очков и доступ для зрителей. Соперник увидит условия до того, как примет приглашение.'],
      ['Players online', 'Select Invite next to an available player. Choose the variant, dice rolls, doubling cube, points limit and spectator access. Your opponent sees the settings before accepting.']],
  ];
  const appearanceStep = [account, '#appearance .checker-colors-preview',
    ['Доска и шашки', 'В разделе «Внешний вид» выберите стиль доски. Для контраста можно отдельно выбрать «Белые» для светлых шашек и «Чёрные» для тёмных. Результат виден на образце.'],
    ['Board and checkers', 'Choose a board style under Appearance. For more contrast, select White for light checkers or Black for dark checkers. The preview shows each change.']];
  const accountSteps = [
    [lobby, '.topnav a[href="settings.html#account"], .user-chip[data-go="settings.html"]',
      ['Личный кабинет', 'Откройте кабинет через меню или свой профиль. Нажмите «В кабинет», чтобы продолжить гайд.'],
      ['Your account', 'Use the menu or your profile to access your account. Select Open account to continue the guide.']],
    [account, '#account .account-summary',
      ['Статистика аккаунта', 'Здесь собраны сыгранные партии, победы, поражения и особые результаты. Текущий рейтинг также виден в лобби.'],
      ['Account statistics', 'See games played, wins, losses and special results. You can also see your current rating in the lobby.']],
    [account, '#history .account-block-head',
      ['История партий', 'Здесь видны соперники, результаты и изменения рейтинга. На смартфоне сдвиньте таблицу влево, чтобы увидеть кнопку «Копировать» в конце строки. Она сохраняет в буфер обмена итог партии и доступные записи бросков и ходов.'],
      ['Match history', 'Review opponents, results and rating changes. On a smartphone, swipe left on the table to reveal the Copy button at the end of each row. It copies the result and any recorded rolls and moves to your clipboard.']],
    [account, '#messages .message-source-nav',
      ['Сообщения', 'Здесь можно открыть переписку с друзьями и сообщения администрации. Индикатор рядом с разделом показывает непрочитанные сообщения.'],
      ['Messages', 'Open conversations with friends or messages from the site team. The counter shows unread messages.']],
    [account, '#friend-add-form',
      ['Друзья', 'Найдите зарегистрированного игрока по никнейму или email и отправьте заявку в друзья.'],
      ['Friends', 'Find a registered player by nickname or email and send a friend request.']],
    appearanceStep,
    [account, '#game .s-row',
      ['Настройки игры', 'Включите подсветку доступных ходов, выберите скорость анимации и настройте громкость кубиков и уведомлений.'],
      ['Game preferences', 'Turn on legal move hints, adjust animation speed and set the volume for dice and notifications.']],
    [account, '#privacy .s-row',
      ['Видимость рейтинга', 'В разделе «Приватность» можно выбрать, увидят ли другие игроки ваш рейтинг.'],
      ['Rating visibility', 'Use Privacy to choose whether other players can see your rating.']],
  ];
  const practiceStep = [lobby, '#start-onboarding',
      ['Пробная партия с ботом', 'Попробуйте длинные нарды без рейтинга и куба удвоения. Вы начнёте белыми, сыграете два хода, проверите бросок и потренируетесь снимать шашки.'],
      ['Practice with a bot', 'Try an unrated game of long backgammon without the doubling cube. You go first as White. Play two turns, check a roll and practice bearing off.'],
  ];
  const labels = {
    ru: { title: 'Знакомство с сайтом', guestIntro: 'Узнайте, как найти соперника, настроить броски и куб удвоения. Затем попробуйте сыграть с ботом без регистрации.', intro: 'Настройте игру, узнайте, как пригласить соперника и где найти историю партий. В конце можно потренироваться с ботом.',
      start: 'Начать', launch: 'Гайд по сайту', skip: 'Пропустить', back: 'Назад', next: 'Далее', optOut: 'Больше не показывать',
      account: 'В кабинет', lobby: 'В лобби', practice: 'В пробную партию', step: 'Шаг' },
    en: { title: 'Welcome to the site', guestIntro: 'Find an opponent, explore dice and doubling settings, then practice with a bot as a guest.', intro: 'Explore game settings, invite a player and find your match history. You can practice with a bot at the end.',
      start: 'Start', launch: 'Site guide', skip: 'Skip', back: 'Back', next: 'Next', optOut: 'Don’t show again',
      account: 'Open account', lobby: 'Back to lobby', practice: 'Play a practice game', step: 'Step' },
  };
  const language = () => document.documentElement.lang === 'en' ? 'en' : 'ru';
  const page = location.pathname.endsWith('/settings.html') ? account : lobby;
  let player;
  let progressKey;
  let guest;
  let steps;
  let state;
  let dialog;
  let view;
  let anchor;
  let previewPanel;
  let frame;
  let observer;
  let previousFocus;
  let preferenceSync = Promise.resolve();

  function keyFor(user) {
    return user?.id ? storagePrefix + (user.guest === true ? 'guest' : user.id) : null;
  }

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key)); }
    catch { return null; }
  }

  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* Continue the tour in this document if storage is unavailable. */ }
  }

  function preferenceKey(user) {
    return `${keyFor(user)}:disabled`;
  }

  function optedOut(user) {
    return user.siteGuideDisabled === true || read(preferenceKey(user)) === true;
  }

  function offer(user) {
    const key = keyFor(user);
    if (key) write(key, { status: optedOut(user) ? 'skipped' : 'pending', step: 0 });
  }
  window.NarduOnboarding = { offer, keyFor };

  function savePreference() {
    const disabled = view.optOut.checked;
    write(preferenceKey(player), disabled);
    if (guest || !window.NarduSupabase?.configured?.()) return;
    preferenceSync = preferenceSync.then(async () => {
      const client = await window.NarduSupabase.client();
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (data?.session?.user?.id !== player.id) return;
      const result = await client.auth.updateUser({ data: { site_guide_disabled: disabled } });
      if (result.error) throw result.error;
    }).catch(error => console.warn('Could not sync site guide preference', error?.message || error));
  }

  function setState(status, step = state?.step || 0) {
    state = { status, step };
    if (status === 'active') state.target = steps[step][1];
    write(progressKey, state);
  }

  function readProgress() {
    const saved = read(progressKey);
    if (saved?.status !== 'active') return saved;
    // Earlier tours saved only an index. Match those steps before inserting the new ones.
    const target = saved.target ?? steps.filter(step => !setupSteps.includes(step) && step !== appearanceStep)[saved.step]?.[1];
    return { ...saved, step: steps.findIndex(step => step[1] === target) };
  }

  // Preview the live controls without invoking lobby actions or changing a draft.
  function showSetupPreview(show) {
    if (show) {
      const panel = document.getElementById('create-game-panel');
      if (panel?.hidden) {
        previewPanel = panel;
        panel.hidden = false;
      }
    } else if (previewPanel) {
      previewPanel.hidden = true;
      previewPanel = null;
    }
  }

  function createDialog() {
    dialog = document.createElement('dialog');
    dialog.id = 'onboarding-dialog';
    dialog.className = 'onboarding-dialog';
    dialog.setAttribute('aria-labelledby', 'onboarding-title');
    dialog.setAttribute('aria-describedby', 'onboarding-text');
    dialog.innerHTML = `
      <div class="onboarding-shade" aria-hidden="true"></div>
      <div class="onboarding-shade" aria-hidden="true"></div>
      <div class="onboarding-shade" aria-hidden="true"></div>
      <div class="onboarding-shade" aria-hidden="true"></div>
      <div class="onboarding-spotlight" aria-hidden="true"></div>
      <div class="onboarding-card">
        <div class="onboarding-card-header">
          <span class="onboarding-guide" aria-hidden="true"></span>
          <div>
            <p class="onboarding-progress"></p>
            <h2 id="onboarding-title" class="onboarding-title" tabindex="-1"></h2>
          </div>
        </div>
        <p id="onboarding-text" class="onboarding-text"></p>
        <label class="onboarding-preference">
          <input type="checkbox" class="onboarding-opt-out">
          <span class="onboarding-opt-out-label"></span>
        </label>
        <div class="onboarding-controls">
          <button type="button" class="onboarding-skip"></button>
          <button type="button" class="onboarding-back"></button>
          <button type="button" class="onboarding-next"></button>
        </div>
      </div>`;
    const part = name => dialog.querySelector(`.onboarding-${name}`);
    view = {
      card: part('card'), shades: [...dialog.querySelectorAll('.onboarding-shade')], spotlight: part('spotlight'),
      progress: part('progress'), title: part('title'), text: part('text'),
      preference: part('preference'), optOut: part('opt-out'), optOutLabel: part('opt-out-label'),
      skip: part('skip'), back: part('back'), next: part('next'),
    };
    view.optOut.addEventListener('change', savePreference);
    view.next.addEventListener('click', () => {
      if (state.status === 'pending') goToStep(0);
      else if (state.step === steps.length - 1) {
        setState('practice');
        location.assign('room.html?practice=1');
      }
      else goToStep(state.step + 1);
    });
    view.back.addEventListener('click', () => goToStep(state.step - 1));
    view.skip.addEventListener('click', () => finish('skipped'));
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      finish('skipped');
    });
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [view.skip, view.back, view.next].filter(button => !button.hidden);
      if (!view.preference.hidden) controls.unshift(view.optOut);
      const boundary = event.shiftKey ? controls.at(0) : controls.at(-1);
      if (document.activeElement !== boundary) return;
      event.preventDefault();
      (event.shiftKey ? controls.at(-1) : controls.at(0)).focus();
    });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      showSetupPreview(false);
      observer?.disconnect();
      const focusTarget = previousFocus instanceof HTMLElement && previousFocus !== document.body
        ? previousFocus : document.querySelector('[data-onboarding-start]');
      focusTarget?.focus({ preventScroll: true });
    });
    const resize = () => {
      if (!dialog.open) return;
      revealAnchor();
      scheduleLayout();
    };
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', scheduleLayout, { passive: true });
    window.visualViewport?.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('scroll', scheduleLayout);
    if (typeof ResizeObserver === 'function') observer = new ResizeObserver(scheduleLayout);
    document.body.append(dialog);
  }

  function finish(status) {
    setState(status);
    dialog.close();
  }

  function goToStep(step) {
    if (!steps[step]) return;
    const [destination] = steps[step];
    setState('active', step);
    if (destination !== page) {
      location.assign(destination);
      return;
    }
    render(true);
  }

  function render(scrollToTarget = false) {
    if (!dialog) createDialog();
    const lang = language();
    const copy = labels[lang];
    const pending = state.status === 'pending';
    const step = pending ? null : steps[state.step];
    const [title, text] = step ? step[lang === 'ru' ? 2 : 3] : [copy.title, guest ? copy.guestIntro : copy.intro];
    view.title.textContent = title;
    view.text.textContent = text;
    view.preference.hidden = !pending;
    view.optOutLabel.textContent = copy.optOut;
    view.optOut.checked = optedOut(player);
    view.progress.hidden = pending;
    view.progress.textContent = pending ? '' : `${copy.step} ${state.step + 1} / ${steps.length}`;
    view.skip.textContent = copy.skip;
    view.back.textContent = copy.back;
    view.back.hidden = pending || state.step === 0;
    const nextPage = steps[state.step + 1]?.[0];
    view.next.textContent = pending ? copy.start : !nextPage ? copy.practice
      : nextPage === page ? copy.next : nextPage === account ? copy.account : copy.lobby;
    const preview = setupSteps.includes(step);
    showSetupPreview(preview);
    anchor = step ? [...document.querySelectorAll(step[1])].find(node => node.getClientRects().length > 0) : null;
    // The response example singles out “With cube” after showing the full setting.
    if (preview && anchor && anchor.dataset.value !== 'yes') anchor = anchor.closest('.create-field') || anchor;
    if (scrollToTarget) revealAnchor();
    if (!dialog.open) {
      previousFocus = document.activeElement;
      dialog.showModal();
      observer?.observe(document.querySelector('.app') || document.body);
      observer?.observe(view.card);
    }
    if (scrollToTarget) {
      view.card.scrollTop = 0;
      view.title.focus({ preventScroll: true });
    }
    layout();
    scheduleLayout();
  }

  function revealAnchor() {
    if (!anchor) return;
    const viewport = window.visualViewport;
    const height = viewport?.height || document.documentElement.clientHeight;
    if (height > 680) {
      anchor.scrollIntoView({ block: 'center', behavior: 'instant' });
      return;
    }
    // Leave one continuous space for the card on short screens, including after rotation.
    const box = anchor.getBoundingClientRect();
    const top = viewport?.offsetTop || 0;
    const fitsBelow = window.scrollY + box.top + height - 12 <= document.documentElement.scrollHeight;
    const offset = fitsBelow ? box.top - 12 : box.bottom + 12 - height;
    window.scrollBy({ top: offset - top, behavior: 'instant' });
  }

  function place(node, x, y, w, h) {
    Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  }

  function layout() {
    if (!dialog?.open) return;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const right = left + (viewport?.width || document.documentElement.clientWidth);
    const bottom = top + (viewport?.height || document.documentElement.clientHeight);
    const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
    const box = anchor?.getBoundingClientRect();
    const shown = box && box.width && box.height && box.right > left && box.left < right && box.bottom > top && box.top < bottom;
    const x = shown ? clamp(box.left - 5, left, right) : right;
    const y = shown ? clamp(box.top - 5, top, bottom) : bottom;
    const r = shown ? clamp(box.right + 5, left, right) : right;
    const b = shown ? clamp(box.bottom + 5, top, bottom) : bottom;
    const [above, below, before, after] = view.shades;
    place(above, left, top, right - left, y - top);
    place(below, left, b, right - left, bottom - b);
    place(before, left, y, x - left, b - y);
    place(after, r, y, right - r, b - y);
    view.spotlight.hidden = !shown;
    if (shown) place(view.spotlight, x, y, r - x, b - y);

    const gap = 12;
    view.card.style.maxWidth = `${Math.max(0, right - left - 2 * gap)}px`;
    view.card.style.maxHeight = `${Math.max(0, bottom - top - 2 * gap)}px`;
    const { width: w, height: h } = view.card.getBoundingClientRect();
    let cardHeight = h;
    const centerX = shown ? (x + r - w) / 2 : (left + right - w) / 2;
    const centerY = (top + bottom - h) / 2;
    let cardX = centerX;
    let cardY = centerY;
    if (shown) {
      if (b + h + 2 * gap <= bottom) cardY = b + gap;
      else if (y - h - 2 * gap >= top) cardY = y - h - gap;
      else if (r + w + 2 * gap <= right || x - w - 2 * gap >= left) {
        cardX = r + w + 2 * gap <= right ? r + gap : x - w - gap;
        cardY = y;
      } else {
        const placeBelow = bottom - b >= y - top;
        const space = (placeBelow ? bottom - b : y - top) - 2 * gap;
        if (space >= 120) {
          cardHeight = space;
          view.card.style.maxHeight = `${space}px`;
        }
        cardY = placeBelow ? b + gap : top + gap;
      }
    }
    view.card.style.left = `${clamp(cardX, left + gap, right - w - gap)}px`;
    view.card.style.top = `${clamp(cardY, top + gap, bottom - cardHeight - gap)}px`;
  }

  function scheduleLayout() {
    if (!dialog?.open || frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      layout();
    });
  }

  function eligibleByCreationDate(createdAt) {
    return Date.parse(createdAt) >= guideLaunch;
  }

  async function checkExistingSession(user) {
    if (user.createdAt || !window.NarduSupabase?.configured?.()) return false;
    try {
      const client = await window.NarduSupabase.client();
      const { data, error } = await client.auth.getSession();
      const authUser = data?.session?.user;
      return !error && authUser?.id === user.id && authUser.user_metadata?.site_guide_disabled !== true
        && eligibleByCreationDate(authUser.created_at);
    } catch {
      return false;
    }
  }

  function initialize() {
    const buttons = [...document.querySelectorAll('[data-onboarding-start]')];
    const user = window.NarduApp?.getUser();
    if (!buttons.length || !user?.id || (user.guest && page !== lobby) || window.NARDU_ENTRY_BLOCKED
      || typeof document.createElement('dialog').showModal !== 'function') return;
    player = user;
    guest = user.guest === true;
    steps = [...lobbySteps, ...(guest ? [] : accountSteps), practiceStep];
    progressKey = keyFor(user);
    const localize = () => {
      for (const button of buttons) button.textContent = labels[language()].launch;
      if (dialog?.open) render();
    };
    for (const button of buttons) {
      button.hidden = false;
      button.addEventListener('click', () => goToStep(page === lobby ? 0 : steps.findIndex(step => step[0] === account)));
    }
    window.addEventListener('nardu:langchange', localize);
    localize();
    const resume = async () => {
      if (page === lobby && new URLSearchParams(location.search).has('join')) return;
      state = readProgress();
      if (page === lobby && !state && !optedOut(user)) {
        const eligible = guest || eligibleByCreationDate(user.createdAt) || await checkExistingSession(user);
        if (window.NarduApp?.getUser()?.id !== user.id || dialog?.open) return;
        state = readProgress();
        if (eligible && !state && !optedOut(user)) setState('pending', 0);
      }
      if ((state?.status === 'pending' && !optedOut(user))
        || (state?.status === 'active' && steps[state.step]?.[0] === page)) render(true);
    };
    window.addEventListener('pageshow', event => {
      if (!event.persisted) return;
      if (dialog?.open) dialog.close();
      resume();
    });
    resume();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize);
  else initialize();
})();
