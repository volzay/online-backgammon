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
  const newGameStep = [lobby, '[data-new-game] .variant-picker',
    ['Новая партия', 'Выберите длинные или короткие нарды. В «Свободных столах» видны оба вида нард. Столы выбранного вида идут первыми. Чтобы вернуться к незавершённой партии, нажмите «Продолжить».'],
    ['New game', 'Choose long or short backgammon. You’ll see both variants under Open tables, with your choice listed first. To return to an unfinished game, select Continue.']];
  const lobbySteps = [
    newGameStep,
    [lobby, '#tables-tab',
      ['Свободные столы', 'Посмотрите условия игры у каждого стола и нажмите «Войти». Чтобы понаблюдать за партией, откройте «В игре» и нажмите «Смотреть», если игроки разрешили зрителей.'],
      ['Open tables', 'Check the settings at each table and select Join. To follow a game that allows spectators, open In game and select Watch.']],
    [lobby, '[data-action="bot"]',
      ['Играть с ботом', 'С ботом можно играть в длинные и короткие нарды. С кубом удвоения включается режим «По кнопке». Проверьте настройки и нажмите «Старт».'],
      ['Play against a bot', 'You can play the bot in both variants. With the doubling cube on, use the button to roll. Review your settings and select Start.']],
    [lobby, '[data-action="create"]',
      ['Создать игру', 'Здесь вы играете с другим человеком. Откройте комнату для всех или задайте пароль для закрытой игры. Отдельно решите, пускать ли зрителей. Дальше посмотрим настройки без создания комнаты.'],
      ['Create game', 'Play another person in a public room or set a password for a private one. You can also allow spectators. Next, preview the game settings without creating a room.']],
    ...setupSteps,
    [lobby, '[data-action="code"]',
      ['Войти по коду', 'Введите код комнаты или откройте ссылку от соперника. По ссылке код заполнится автоматически. Для закрытой игры понадобится ещё и пароль.'],
      ['Join by code', 'Enter the room code or open the invitation link to fill it in automatically. Private rooms also require a password.']],
    [lobby, '#players-tab',
      ['Игроки', 'Откройте вкладку «Игроки» и нажмите «Пригласить» рядом со свободным игроком. Настройте вид нард, броски, куб, лимит очков и доступ для зрителей. Соперник увидит условия до принятия приглашения.'],
      ['Players', 'Open Players and select Invite next to an available player. Choose the variant, dice rolls, doubling cube, points limit and spectator access. Your opponent sees the settings before accepting.']],
  ];
  const appearanceStep = [account, '#appearance .checker-colors-preview',
    ['Доска и шашки', 'В разделе «Внешний вид» выберите стиль доски. Для контраста можно отдельно выбрать «Белые» для светлых шашек и «Чёрные» для тёмных. Результат виден на образце.'],
    ['Board and checkers', 'Choose a board style under Appearance. For more contrast, select White for light checkers or Black for dark checkers. The preview shows each change.']];
  const accountSteps = [
    [lobby, '.user-chip',
      ['Личный кабинет', 'Нажмите на свой аватар вверху страницы, чтобы открыть личный кабинет. Для продолжения гайда нажмите «В кабинет».'],
      ['Your account', 'Select your avatar at the top of the page to open your account. To continue the guide, select Open account.']],
    [account, '#account .account-summary',
      ['Статистика аккаунта', 'После первой партии здесь появится доля побед. Для графика нужны хотя бы две записи рейтинга в истории.'],
      ['Account statistics', 'See your win rate after your first games. The rating chart appears once there are at least two recorded ratings.']],
    [account, '#history .account-block-head',
      ['История партий', 'На смартфоне действия доступны в карточке партии. Нажмите «Копировать», чтобы сохранить итог и доступные записи бросков и ходов. Если есть данные для проверки, нажмите «Проверить броски».'],
      ['Match history', 'On a phone, find the actions on each game card. Select Copy to copy the result and any recorded rolls and moves. Select Check rolls when verification data is available.']],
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
  // Preview room controls in the lobby without opening a game.
  const chatStep = [lobby, '[data-room-tool="chat"]',
    ['Чат в игровой комнате', 'Чат доступен зарегистрированным игрокам в партии с человеком. Нажмите «Чат» рядом с «Проверкой». На телефоне в вертикальном режиме эти кнопки под доской.\n\nВведите сообщение и нажмите «Отправить» (самолётик) или Enter. В пробной партии чата нет.'],
    ['Game chat', 'Chat is available to registered players in games against another person. Select Chat next to Verify. On a phone in portrait mode, these buttons are below the board.\n\nType a message and select Send (the paper plane) or press Enter. Chat is unavailable in practice.']];
  const voiceStep = [lobby, '#mic-btn',
    ['Голосовые сообщения', 'Кнопка записи слева в чате. Если браузер запросит доступ к микрофону, разрешите его.\n\nНа телефоне удерживайте кнопку, пока говорите. Отпустите, чтобы отправить запись.\n\nНа компьютере нажмите на микрофон для записи, затем на красную кнопку с квадратом для отправки.\n\nДля отмены закройте чат кнопкой × во время записи. На телефоне при этом не отпускайте микрофон.'],
    ['Voice messages', 'Look for the microphone on the left in chat. Allow microphone access if prompted.\n\nOn a phone, hold the button while speaking. Release to send.\n\nOn a computer, click the microphone to record. Click the red button with a square to send.\n\nTo cancel, close the chat with × while recording. On a phone, keep holding the microphone as you do this.']];
  const liveStep = [lobby, '.room-menu .live-options',
    ['Живые нарды', 'В игровой комнате откройте меню «⋯» и выберите «Живые нарды».\n\nПоставьте одну или обе галочки.\n«Кубики с ручками» — кубики машут и показывают большой палец вверх.\n«Шашки с лапками» — шашки бегут и запрыгивают на нужный пункт.\n\n«Фон доски» — выберите «Море», «Мельница», «Закат» или «Обычный» без фото.'],
    ['Playful backgammon', 'In the game room, open the ⋯ menu and select Playful backgammon.\n\nCheck either or both boxes.\nWaving dice — one die waves and the other gives a thumbs-up.\nRunning checkers — checkers run and jump onto their destination point.\n\nUnder Board background, choose Sea, Windmill, Sunset or Classic (no picture).']];
  const roomTips = [chatStep, voiceStep, liveStep];
  const practiceStep = [lobby, '#start-onboarding',
      ['Пробная партия с ботом', 'Попробуйте длинные нарды без рейтинга и куба удвоения. Сыграйте два хода белыми и проверьте бросок. Чтобы снять шашку, выберите её и нажмите на свой лоток для сброса.'],
      ['Practice with a bot', 'Try an unrated game of long backgammon without the doubling cube. Play two turns as White and check a roll. To bear off a checker, select it and then click or tap your tray.'],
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
  let highlighted;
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
    // Keep old deep links and the original index-only progress valid after the lobby redesign.
    const renamedTargets = {
      '#game-sessions-title': '#tables-tab',
      '#online-players-title': '#players-tab',
      '.topnav a[href="settings.html#account"], .user-chip[data-go="settings.html"]': '.user-chip',
    };
    const target = renamedTargets[saved.target] ?? saved.target
      ?? steps.filter(step => !setupSteps.includes(step) && ![appearanceStep, newGameStep, ...roomTips].includes(step))[saved.step]?.[1];
    return { ...saved, step: steps.findIndex(step => step[1] === target) };
  }

  // Preview the live controls without invoking lobby actions or changing a draft.
  function showSetupPreview(show) {
    if (show) {
      const panel = document.getElementById('create-game-panel');
      if (panel?.hidden) {
        previewPanel = panel;
        panel.setAttribute('data-onboarding-preview', '');
        panel.hidden = false;
      }
    } else if (previewPanel) {
      previewPanel.hidden = true;
      previewPanel.removeAttribute('data-onboarding-preview');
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
          <span class="onboarding-room-icon onboarding-chat" aria-hidden="true" hidden>
            <svg viewBox="0 0 24 24"><path d="M3 19.5 4.3 15A8 8 0 0 1 3 11c0-4.5 4-8 9-8s9 3.5 9 8-4 8-9 8c-1.6 0-3-.3-4.4-.9Z"/></svg>
          </span>
          <span class="onboarding-room-icon onboarding-mic" aria-hidden="true" hidden>
            <svg viewBox="0 0 24 24"><rect x="9" y="1" width="6" height="14" rx="3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v4M8 23h8"/></svg>
          </span>
          <span class="onboarding-room-icon onboarding-live" aria-hidden="true" hidden>
            <svg viewBox="0 0 24 24"><path d="M10 3c1 7 2 8 9 9-7 1-8 2-9 9-1-7-2-8-9-9 7-1 8-2 9-9Z"/><path d="M19 1v6m-3-3h6m-2 13v4m-2-2h4"/></svg>
          </span>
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
      guide: part('guide'), chat: part('chat'), mic: part('mic'), live: part('live'),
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
    const roomTip = roomTips.includes(step);
    view.guide.hidden = roomTip;
    view.chat.hidden = step !== chatStep;
    view.mic.hidden = step !== voiceStep;
    view.live.hidden = step !== liveStep;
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
    anchor = step && !roomTip ? [...document.querySelectorAll(step[1])].find(node => node.getClientRects().length > 0) : null;
    // The response example singles out “With cube” after showing the full setting.
    if (preview && anchor && anchor.dataset.value !== 'yes') anchor = anchor.closest('.create-field') || anchor;
    if (!dialog.open) {
      previousFocus = document.activeElement;
      dialog.showModal();
      observer?.observe(document.querySelector('.app') || document.body);
      observer?.observe(view.card);
    }
    if (scrollToTarget) {
      revealAnchor();
      view.card.scrollTop = 0;
      view.title.focus({ preventScroll: true });
    }
    layout();
    scheduleLayout();
  }

  // The rating chart loads asynchronously. Highlight just that part when available
  // so the guide fits beside the statistics even on a phone in landscape.
  function spotlightTarget() {
    const insights = anchor?.querySelector?.('.account-insights:not([hidden])');
    if (!insights) return anchor;
    const height = window.visualViewport?.height || document.documentElement.clientHeight;
    if (insights.getBoundingClientRect().height + 210 > height) return insights.querySelector('#rating-series') || insights;
    return insights;
  }

  function revealAnchor() {
    const target = spotlightTarget();
    highlighted = target;
    if (!target) return;
    const viewport = window.visualViewport;
    const height = viewport?.height || document.documentElement.clientHeight;
    if (height > 680) {
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      return;
    }
    // Leave one continuous space for the card on short screens, including after rotation.
    const box = target.getBoundingClientRect();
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
    if (highlighted !== spotlightTarget()) revealAnchor();
    const box = highlighted?.getBoundingClientRect();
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
    steps = [...lobbySteps, ...(guest ? [] : [...accountSteps, chatStep, voiceStep]), liveStep, practiceStep];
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
