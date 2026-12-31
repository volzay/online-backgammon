/* ─── shared app logic — theme, lang, auth, top-bar wiring ─── */
(function () {
  const THEME_KEY = 'narduh-theme';
  const LANG_KEY = 'narduh-lang';
  const USER_KEY = 'narduh-user';
  const RESULT_SAVED_KEY = 'narduh-result-saved-v1';
  const GUEST_ENTRY_KEY = 'narduh-guest-entry-v1';
  const GUEST_CREDENTIAL_KEY = 'narduh-guest-credential-v1';
  const GUEST_PROOF_DOMAIN = 'nardu/guest/v1';
  const GUEST_PUBLIC_ID_RE = /^guest:sha256:[0-9a-f]{64}$/;
  const GUEST_PROOF_RE = /^gproof:[0-9a-f]{64}$/;
  const SOUND_KEY = 'narduh-sound';
  const SHOW_RATING_KEY = 'narduh-show-rating';
  const ACCENT_KEY = 'narduh-accent';
  const BOARD_STYLE_KEY = 'narduh-board-style';
  const CHECKER_STYLE_KEYS = { white: 'narduh-checker-white-style', dark: 'narduh-checker-dark-style' };
  const CHECKER_STYLES = { white: new Set(['board', 'white']), dark: new Set(['board', 'black']) };
  const DEFAULT_RATING = 1000;
  const GUEST_PRESENCE_MS = 30000;
  const PRESENCE_RESUME_DEBOUNCE_MS = 1000;
  const PROFILE_PRESENCE_REFRESH_AFTER_MS = 10000;
  const PROFILE_PRESENCE_ATTEMPT_TIMEOUT_MS = 10000;
  const STORED_HISTORY_LIMIT = 50;
  const REAUTH_CONTEXT_KEY = 'narduh-reauth-context';
  function safeStorageSet(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (error) {
      console.warn(`Could not persist ${key}`, error?.message || error);
      return false;
    }
  }
  function pruneBotGameConfigs(keepGameCode = '') {
    const keepKey = keepGameCode ? `narduh-bot-game:${keepGameCode}` : '';
    const staleKeys = [];
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key?.startsWith('narduh-bot-game:') && key !== keepKey) staleKeys.push(key);
      }
      staleKeys.forEach(key => localStorage.removeItem(key));
    } catch (error) {
      console.warn('Could not prune stale bot game settings', error?.message || error);
    }
    return staleKeys.length;
  }
  function persistBotGameConfig(config) {
    const gameCode = String(config?.game || '').trim().toUpperCase();
    if (!gameCode) return false;
    const value = JSON.stringify({ ...config, game: gameCode });
    const gameKey = `narduh-bot-game:${gameCode}`;
    let gameSaved = safeStorageSet(gameKey, value);
    let recentSaved = safeStorageSet('narduh-created-game', value);
    if (gameSaved && recentSaved) return true;

    pruneBotGameConfigs(gameCode);
    if (!gameSaved) gameSaved = safeStorageSet(gameKey, value);
    if (!recentSaved) recentSaved = safeStorageSet('narduh-created-game', value);
    return gameSaved || recentSaved;
  }
  const ACCENTS = {
    amber: { accent: 'oklch(0.78 0.13 78)', soft: 'oklch(0.78 0.13 78 / 0.16)' },
    green: { accent: 'oklch(0.74 0.15 155)', soft: 'oklch(0.74 0.15 155 / 0.16)' },
    turn: { accent: 'oklch(0.65 0.20 25)', soft: 'oklch(0.65 0.20 25 / 0.15)' },
    azure: { accent: 'oklch(0.65 0.18 260)', soft: 'oklch(0.65 0.18 260 / 0.16)' },
    lilac: { accent: 'oklch(0.70 0.16 320)', soft: 'oklch(0.70 0.16 320 / 0.16)' },
  };
  const BOARD_STYLES = new Set(['wood', 'bone', 'stone']);
  const RATING_TIERS = [
    { name: 'Diamond', min: 2100, key: 'tier_diamond' },
    { name: 'Platinum', min: 1800, key: 'tier_platinum' },
    { name: 'Gold', min: 1500, key: 'tier_gold' },
    { name: 'Silver', min: 1200, key: 'tier_silver' },
    { name: 'Bronze', min: 0, key: 'tier_bronze' },
  ];

  /* ── THEME ── */
  function applyTheme(name) {
    document.documentElement.setAttribute('data-theme', name);
    safeStorageSet(THEME_KEY, name);
    document.querySelectorAll('[data-theme-set]').forEach(b =>
      b.classList.toggle('active', b.dataset.themeSet === name));
  }
  function currentTheme() {
    return localStorage.getItem(THEME_KEY) || 'night';
  }
  applyTheme(currentTheme());

  function currentAccent() {
    const saved = localStorage.getItem(ACCENT_KEY);
    return ACCENTS[saved] ? saved : 'amber';
  }
  function applyAccent(name) {
    const key = ACCENTS[name] ? name : 'amber';
    const palette = ACCENTS[key];
    document.documentElement.style.setProperty('--accent', palette.accent);
    document.documentElement.style.setProperty('--accent-soft', palette.soft);
    safeStorageSet(ACCENT_KEY, key);
    document.querySelectorAll('[data-accent-set]').forEach(b =>
      b.classList.toggle('active', b.dataset.accentSet === key));
  }
  applyAccent(currentAccent());

  function currentBoardStyle() {
    const saved = localStorage.getItem(BOARD_STYLE_KEY);
    return BOARD_STYLES.has(saved) ? saved : 'wood';
  }
  function applyBoardStyle(name) {
    const style = BOARD_STYLES.has(name) ? name : 'wood';
    document.documentElement.setAttribute('data-board-style', style);
    safeStorageSet(BOARD_STYLE_KEY, style);
    document.querySelectorAll('[data-board-style-set]').forEach(b =>
      b.classList.toggle('active', b.dataset.boardStyleSet === style));
  }
  applyBoardStyle(currentBoardStyle());

  function currentCheckerStyle(side) {
    if (!Object.hasOwn(CHECKER_STYLES, side)) return 'board';
    const saved = localStorage.getItem(CHECKER_STYLE_KEYS[side]);
    return CHECKER_STYLES[side]?.has(saved) ? saved : 'board';
  }
  function applyCheckerStyle(side, name) {
    if (!Object.hasOwn(CHECKER_STYLES, side)) return;
    const style = CHECKER_STYLES[side].has(name) ? name : 'board';
    document.documentElement.setAttribute(`data-${side}-checker`, style);
    safeStorageSet(CHECKER_STYLE_KEYS[side], style);
    document.querySelectorAll(`[data-checker-side="${side}"]`).forEach(button => {
      const active = button.dataset.checkerStyleSet === style;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }
  applyCheckerStyle('white', currentCheckerStyle('white'));
  applyCheckerStyle('dark', currentCheckerStyle('dark'));

  /* ── LANG ── */
  const dicts = {
    ru: {
      title_login: 'Нарды — Вход',
      title_register: 'Нарды — Регистрация',
      title_lobby: 'Нарды — Лобби',
      title_settings: 'Нарды — Настройки',
      title_account: 'Нарды — Личный кабинет',
      brand_name: 'Нарды',
      brand_mark: 'Н',
      brand_sub: 'длинные · короткие · онлайн',
      nav_lobby: 'Лобби',
      nav_settings: 'Настройки',
      nav_account: 'Личный кабинет',
      day: 'День', night: 'Ночь',
      logout: 'Выйти',
      vs: 'против',
      sound: 'Звук',
      sound_on: 'Звук включён',
      sound_off: 'Звук выключен',
      profile: 'Профиль',
      settings_icon: 'Настройки',
      messages: 'Сообщения',
      new_messages: 'Новых сообщений',
      show_password: 'Показать пароль',
      hide_password: 'Скрыть пароль',
      // lobby
      lobby_title: 'Лобби',
      lobby_ready_prefix: 'Готовы к партии, ',
      lobby_ready_suffix: '?',
      lobby_sub: 'Выберите формат — мы найдём соперника или соберём стол под вас.',
      qs_online: 'сейчас в сети',
      qs_games: 'партий идёт',
      qs_rating: 'ваш рейтинг',
      unrated: 'Без рейтинга',
      tier_bronze: 'Бронза',
      tier_silver: 'Серебро',
      tier_gold: 'Золото',
      tier_platinum: 'Платина',
      tier_diamond: 'Бриллиант',
      play_quick: 'Быстрая игра',
      play_quick_sub: 'Подберём соперника по рейтингу',
      play_create: 'Создать игру',
      play_create_sub: 'Настроить соперника и доступ',
      play_code: 'По коду',
      play_code_sub: 'Сыграть с другом по приглашению',
      long_backgammon: 'Длинные нарды',
      short_backgammon: 'Короткие нарды',
      create_game_title: 'Создать игру',
      bot_game_title: 'Игра с ботом',
      bot_game_start: 'Старт',
      create_game_text: 'Выберите параметры партии перед переходом на игровую доску.',
      hide: 'Скрыть',
      opponent_choice: 'Выбор соперника',
      opponent_player: 'Игрок',
      opponent_bot: 'Бот',
      bot_difficulty: 'Сложность бота',
      difficulty_easy: 'Лёгкий',
      difficulty_medium: 'Средний',
      difficulty_hard: 'Сложный',
      difficulty_hard_neuro: 'Бот-нейро',
      bot_neuro_experimental: 'Экспериментальная нейросеть для длинных нард. Обучение продолжается; сила игры против игроков ещё не подтверждена.',
      bot_neuro_long_only: 'Бот-нейро доступен только в длинных нардах.',
      bot_strategy_update: 'Обновите страницу. Для этой партии требуется защитная стратегия бота.',
      bot_neuro_gate_closed: 'Новые партии с нейроботом временно недоступны до прохождения проверки силы.',
      game_variant: 'Вид нард',
      access: 'Доступ',
      access_open: 'Открытая',
      access_closed: 'Закрытая',
      spectator_access: 'Зрители',
      spectators_allowed: 'Разрешить',
      spectators_denied: 'Запретить',
      spectators: 'Зрители',
      watch: 'Смотреть',
      action: 'Действие',
      player: 'Игрок',
      time_control: 'Время',
      session_state: 'Статус',
      closed_game_password: 'Пароль закрытой игры',
      closed_game_password_ph: 'Например: 1234 или secret',
      closed_game_password_hint: 'Этот пароль сообщите сопернику для входа в закрытую игру.',
      join_by_code_title: 'Войти по коду',
      join_by_code_text: 'Введите код закрытой или открытой комнаты, который сообщил соперник.',
      room_code: 'Код комнаты',
      room_code_ph: 'Например: ABCD-EFGH',
      room_password_ph: 'Если комната закрытая',
      filters_all: 'Все',
      filters_long: 'Длинные',
      filters_short: 'Короткие',
      filters_friends: 'Друзья',
      filters_in_game: 'В игре',
      updated_now: 'Обновлено только что',
      refresh: 'Обновить',
      season_7: 'сезон 7',
      friends_count: 'друзей',
      status_playing: 'играет',
      status_free: 'свободен',
      invite: 'Пригласить',
      game_invitation_notice: 'Вас приглашают на партию',
      game_invitation_accept: 'Принять',
      game_invitation_decline: 'Отклонить',
      game_invitation_answer_failed: 'Не удалось ответить на приглашение. Повторите попытку.',
      game_invitation_room_failed: 'Комната готова. Откройте её в списке игровых сессий.',
      game_invitation_unavailable: 'Приглашение уже недоступно или игрок вышел с сайта.',
      game_invitation_player_busy: 'Один из игроков уже находится в комнате.',
      return_to_room: 'Вернуться',
      in_game: 'В игре',
      waiting: 'Ожидает',
      open_room: 'Открытая',
      closed_room: 'Закрытая',
      opponent_waiting: 'Ожидание соперника',
      room_opponent: 'Соперник',
      bot_easy: 'Бот лёгкий',
      bot_medium: 'Бот средний',
      bot_hard: 'Бот',
      bot_hard_neuro: 'Бот-нейро',
      no_sessions: 'Под этот фильтр сейчас нет игровых сессий.',
      err_session: 'Ошибка игровой сессии.',
      err_closed_password_min: 'Введите пароль закрытой игры минимум из 4 символов.',
      err_create_session: 'Не удалось создать игровую сессию.',
      err_enter_room_code: 'Введите код комнаты.',
      err_join_room: 'Не удалось войти в комнату.',
      open_tables: 'ИГРОВЫЕ СЕССИИ',
      online_now: 'Сейчас в сети',
      leaderboard: 'Лидерборд',
      recent_games: 'Недавние партии',
      join: 'Войти',
      // settings
      settings_title: 'Настройки',
      settings_sub: 'Личные предпочтения и параметры партий',
      account_cabinet_title: 'Личный кабинет',
      account_cabinet_sub: 'Профиль, история, сообщения и настройки',
      account_cabinet_guest_sub: 'Профиль, история и настройки',
      cabinet_overview: 'Обзор',
      cabinet_preferences: 'Настройки',
      sec_appearance: 'Внешний вид',
      sec_game: 'Игра',
      sec_account: 'Аккаунт',
      sec_notify: 'Уведомления',
      sec_privacy: 'Приватность',
      theme: 'Тема',
      theme_hint: 'Выбор сохраняется сразу',
      interface_language: 'Язык интерфейса',
      interface_language_hint: 'Перевод применяется сразу',
      russian: 'Русский',
      english: 'English',
      accent_color: 'Цвет акцента',
      accent_color_hint: 'Подсветка ваших ходов и кнопок',
      amber: 'Янтарь',
      green: 'Зелёный',
      turn: 'Тёрн',
      azure: 'Лазурь',
      lilac: 'Сирень',
      board_style: 'Стиль доски',
      board_style_hint: 'Текстура и тон сукна',
      light_checkers: 'Светлые шашки',
      dark_checkers: 'Тёмные шашки',
      checker_color_hint: 'Подберите контраст к выбранной доске',
      checker_board: 'По стилю доски',
      checker_light: 'Светлые',
      checker_white: 'Белые',
      checker_black: 'Чёрные',
      wood: 'Дерево',
      bone: 'Кость',
      stone: 'Камень',
      animations: 'Анимации',
      animations_hint: 'Плавность ходов и кубиков',
      auto_roll: 'Авто-бросок кубиков',
      match_target_label: 'До скольких очков', match_unlimited: 'Без лимита',
      match_target_hint: 'Оставьте поле пустым, чтобы играть без лимита очков.',
      match_clock_label: 'Контроль времени', match_clock_off: 'Без часов',
      match_clock_duration: '{minutes} мин + 8 с',
      match_clock_hint: 'Выбор времени также задаёт лимит очков. В первые 8 секунд каждого хода основное время не расходуется.',
      match_clock_active: 'У каждого игрока {minutes} мин на матч и 8 с на ход без накопления. Если основное время истечёт, игрок проиграет весь матч.',
      match_target_invalid: 'Укажите целое число от 1 до 100 или оставьте поле пустым.', match_to: 'До {target} очков', match_to_one: 'До {target} очка',
      doubling_cube: 'Куб удвоения', cube_off: 'Без куба', cube_on: 'С кубом',
      cube_roll_hint: 'С ботом — бросок по кнопке. Между игроками с автоброском можно предложить куб во время хода соперника.',
      cube_offer: 'Предложить удвоение', cube_take: 'Принять куб удвоения', cube_drop: 'Сдаться',
      cube_wait: 'Соперник решает, принять ли куб удвоения', cube_prompt: 'Соперник предлагает куб удвоения',
      cube_stake: 'Ставка', cube_crawford: 'Кроуфорд: куб недоступен в этой партии',
      cube_owner: 'Владелец куба', cube_center: 'Куб в центре', cube_before_roll: 'Предложите удвоение или бросьте кубики',
      dice_roll_mode: 'Бросок кубиков',
      dice_roll_auto: 'Автоматически',
      dice_roll_manual: 'По кнопке',
      auto_roll_hint: 'Сразу после хода соперника',
      move_hints: 'Подсветка возможных ходов',
      move_hints_hint: 'Поля, куда можно поставить шашку',
      move_confirm: 'Подтверждать ход',
      move_confirm_hint: 'После перемещений можно подтвердить ход или отменить последнее действие.',
      animation_speed: 'Скорость анимации',
      animation_speed_hint: 'Чем меньше — тем быстрее',
      sounds: 'Звуки',
      sounds_hint: 'Кубики, ходы, уведомления',
      volume: 'Громкость',
      nickname_visible_hint: 'Видно соперникам в партии',
      save: 'Сохранить',
      email_hint: 'Используется для входа и восстановления',
      change: 'Изменить',
      password_change_hint: 'Для смены пароля укажите текущий пароль',
      current_password: 'Текущий пароль',
      new_password: 'Новый пароль',
      repeat_password: 'Повторите пароль',
      save_password: 'Сохранить пароль',
      sign_out_account: 'Выйти из аккаунта',
      sign_out_hint: 'Можно вернуться в любой момент',
      delete_account: 'Удалить аккаунт',
      delete_account_hint: 'Полное удаление профиля и истории',
      delete: 'Удалить',
      delete_account_question: 'Удалить аккаунт?',
      delete_account_irreversible: 'Профиль, история партий и список друзей будут удалены без возможности восстановления.',
      delete_account_unavailable: 'Удаление аккаунта временно недоступно. Попробуйте позже или обратитесь в поддержку.',
      yes: 'Да',
      no: 'Нет',
      tournaments_events: 'Турниры и события',
      weekly: 'Раз в неделю',
      show_rating: 'Показывать рейтинг другим',
      show_rating_hint: 'В лобби и в комнате',
      lobby_rating_visibility_save_failed: 'Не удалось сохранить видимость рейтинга.',
      friends: 'Друзья',
      match_history: 'История партий',
      match_history_hint: 'Партии за последние 96 часов',
      match_history_recent: 'Партии за последние 96 часов',
      match_history_recent_empty: 'За последние 96 часов партий нет.',
      copy: 'Копировать',
      copy_failed: 'Не удалось скопировать.',
      game_copied: 'Партия скопирована.',
      game: 'Партия',
      score: 'Счёт',
      game_award: 'Очки за партию (вы / соперник)',
      game_pips: 'Пройдено пунктов (белые / тёмные)',
      game_resignation: 'Сдача', game_drop: 'Отказ от куба',
      match_resignation: 'Сдача матча', match_timeout: 'Время на матч истекло',
      game_departure: 'Выход из партии', game_timeout: 'Время истекло',
      cube_offered: 'предложили удвоение', cube_taken: 'приняли куб', cube_declined: 'отказались от куба',
      mode: 'Режим',
      winner: 'Победитель',
      match_log: 'Ход партии',
      no_history: 'Истории пока нет.',
      white: 'Белые',
      dark: 'Тёмные',
      players: 'Игроки',
      admin_closed: 'Закрыто администратором',
      network_loss: 'Соединение потеряно',
      resigned: 'сдались',
      left_game: 'покинули игру',
      opening_roll: 'Стартовый бросок',
      opening_move: 'первый ход',
      roll_action: 'бросок',
      pass_action: 'пропуск хода',
      bearoff: 'снято',
      die: 'кубик',
      time: 'Время',
      rerolls: 'Перебросы',
      account_stat_games: 'партий',
      account_stat_wins: 'побед',
      account_stat_losses: 'поражений',
      account_stat_special: 'марс/кокс',
      match_history_title: 'История партий',
      match_review_title: 'Разбор партий',
      match_review_action: 'Разобрать',
      match_history_desc: 'Соперники, победы/поражения, рейтинг и особые результаты.',
      match_history_empty: 'История партий пока пуста.',
      date: 'Дата',
      opponent: 'Соперник',
      result: 'Результат',
      type: 'Тип',
      rating: 'Рейтинг',
      friends_title: 'Друзья',
      friends_desc: 'Добавляйте зарегистрированных игроков по никнейму или email.',
      friend_search_placeholder: 'Никнейм или email',
      add_friend: 'Добавить',
      friends_empty: 'Друзей пока нет.',
      messages_title: 'Сообщения',
      message_sources: 'Разделы сообщений',
      friend_messages_source: 'Сообщения друзей',
      admin_messages_title: 'Сообщения администрации',
      admin_messages_desc: 'Объявления, правила и личные ответы администратора.',
      admin_messages_thread: 'Администрация',
      admin_messages_empty: 'Сообщений администрации пока нет.',
      admin_message_reply_placeholder: 'Ответить администрации…',
      administration: 'Администрация',
      admin_messages_load_failed: 'Не удалось загрузить сообщения администрации',
      messages_desc: 'Выберите друга и отправьте личное сообщение.',
      friend_not_selected: 'Друг не выбран',
      friend_select_prompt: 'Выберите друга из списка слева.',
      friend_message_placeholder: 'Сообщение другу…',
      send: 'Отправить',
      record_voice: 'Записать голосовое сообщение',
      emoji: 'Эмодзи',
      recording: 'Запись…',
      audio_unavailable: 'Аудио недоступно',
      play_voice: 'Воспроизвести голосовое сообщение',
      voice_unsupported: 'Браузер не поддерживает запись голоса',
      mic_denied: 'Доступ к микрофону не получен',
      voice_too_long: 'Голосовое сообщение слишком длинное',
      voice_message: 'Голосовое сообщение',
      voice_supabase_only: 'Голосовые сообщения доступны на публичном сайте через Supabase.',
      friend_voice_schema_missing: 'Голосовые сообщения ещё не включены в Supabase. Выполните обновлённый supabase/schema.sql.',
      friend_voice_unavailable: 'Голосовые сообщения временно недоступны. Попробуйте позже.',
      guest_register_prompt: 'Создайте аккаунт, чтобы история партий, друзья и сообщения сохранялись на всех устройствах.',
      friend_rating: 'Рейтинг',
      win_result: 'Победа',
      loss_result: 'Поражение',
      mars_result: 'Марс',
      koks_result: 'Кокс',
      normal_result: 'Обычная',
      account_guest_notice: 'Чат и голосовые сообщения доступны после регистрации. История гостевых партий хранится только в этом браузере.',
      account_supabase_notice: 'Supabase-профиль подключён. История друзей и сообщений переносится в Supabase.',
      account_profile_load_failed: 'Не удалось загрузить профиль. Показаны локальные данные.',
      account_login_again: 'Войдите в аккаунт заново.',
      account_profile_not_found: 'Профиль Supabase не найден.',
      account_updated: 'Аккаунт обновлён',
      nickname_saved_local: 'Никнейм сохранён локально',
      account_save_failed: 'Не удалось сохранить аккаунт',
      password_registered_only: 'Смена пароля доступна после входа в зарегистрированный аккаунт',
      password_supabase_only: 'Смена пароля на публичном сайте доступна для Supabase-аккаунта',
      password_fill_all: 'Заполните текущий пароль, новый пароль и повтор',
      password_too_short_new: 'Новый пароль должен быть не короче 6 символов',
      password_mismatch_new: 'Новый пароль и повтор не совпадают',
      password_same: 'Новый пароль должен отличаться от текущего',
      account_email_not_found: 'Email аккаунта не найден.',
      current_password_wrong: 'Текущий пароль указан неверно.',
      password_update_failed: 'Не удалось изменить пароль.',
      password_changed: 'Пароль изменён',
      delete_account_schema_missing: 'Удаление аккаунта ещё не включено в Supabase. Выполните обновлённый supabase/schema.sql.',
      delete_account_failed: 'Не удалось удалить аккаунт.',
      friends_list_title: 'Ваши друзья',
      friend_status_current: 'В друзьях',
      remove_friend: 'Убрать из друзей',
      player_fallback: 'Игрок',
      friend_remove_fallback: 'игрока',
      request_accepted: 'Принято',
      request_declined: 'Отклонено',
      request_pending: 'Ожидает ответа',
      incoming_requests: 'Входящие приглашения',
      outgoing_requests: 'Отправленные приглашения',
      accept: 'Принять',
      decline: 'Отклонить',
      cancel: 'Отменить',
      remove_friend_confirm: 'Убрать {name} из друзей? Переписка сохранится, но писать можно будет только после новой дружбы.',
      message_thread_fallback: 'Друг',
      messages_empty: 'Сообщений пока нет.',
      you: 'Вы',
      relationship_friend: 'уже в друзьях',
      relationship_outgoing: 'заявка отправлена',
      relationship_incoming: 'принять заявку',
      friends_registered_only: 'Друзья доступны только зарегистрированным игрокам',
      friend_request_sent: 'Заявка отправлена',
      friend_added: 'Друг добавлен',
      friend_add_failed: 'Не удалось добавить друга',
      player_not_found: 'Игрок не найден.',
      friend_already_added: 'Игрок уже у вас в друзьях.',
      friend_request_already_sent: 'Заявка уже отправлена.',
      friend_request_accepted: 'Заявка принята',
      friend_request_declined: 'Заявка отклонена',
      friend_request_process_failed: 'Не удалось обработать заявку',
      friend_request_cancelled: 'Заявка отменена',
      friend_request_cancel_failed: 'Не удалось отменить заявку',
      friend_removed: 'Друг убран.',
      friend_removed_named: '{name} убран из друзей',
      friend_remove_failed: 'Не удалось убрать из друзей',
      messages_load_failed: 'Не удалось загрузить сообщения',
      message_send_failed: 'Не удалось отправить сообщение',
      // login
      welcome: 'Добро пожаловать',
      welcome_sub: 'Войдите, чтобы начать партию',
      auth_login_eyebrow: 'длинные нарды · онлайн',
      auth_login_headline: 'Играй с друзьями или ищи сильного соперника по рейтингу.',
      auth_login_headline_html: 'Играй с друзьями <em>или ищи</em> сильного соперника по рейтингу.',
      auth_bullet_fair: 'Провабли-фейр кубики с публикуемыми хэшами',
      auth_bullet_chat: 'Чат и голосовые сообщения после регистрации',
      auth_bullet_rating: 'Рейтинг ELO + сезоны и трофеи',
      auth_bullet_variants: 'Поддержка длинных и коротких нард',
      auth_forms: 'Вход и регистрация',
      login_pending: 'Входим…',
      recovery_sending: 'Отправляем…',
      recovery_saving: 'Сохраняем…',
      login: 'Войти',
      register: 'Регистрация',
      identifier: 'Никнейм или email',
      nickname: 'Никнейм',
      email: 'Email',
      password: 'Пароль',
      password_confirm: 'Подтвердите пароль',
      remember: 'Запомнить меня',
      forgot: 'Забыли пароль?',
      recovery_title: 'Восстановление пароля',
      recovery_text: 'Введите email аккаунта. Мы отправим код восстановления.',
      recovery_code: 'Код из письма',
      new_password: 'Новый пароль',
      send_code: 'Отправить код',
      change_password_submit: 'Сменить пароль',
      no_account: 'Нет аккаунта?',
      have_account: 'Уже есть аккаунт?',
      create_account: 'Создать аккаунт',
      continue_guest: 'Продолжить как гость',
      or_continue: 'или продолжите через',
      register_title: 'Нарды онлайн',
      register_creating: 'Создаём аккаунт…',
      register_rating: 'Личный рейтинг',
      register_friends: 'Приватные партии с друзьями',
      register_nickname_ph: 'От 3 до 20 символов',
      register_password_ph: 'Не менее 6 символов',
      register_repeat_ph: 'Повторите пароль',
      register_email: 'Email для восстановления',
      register_optional: 'Необязательно',
      register_agree: 'Я принимаю',
      auth_reg_bullet_name: 'Никнейм останется с вами навсегда',
      auth_reg_bullet_free: 'Бесплатно — и всегда без рекламы',
      auth_reg_bullet_import: 'Импорт прогресса с других платформ',
      tos_html: 'Согласен с <a href="#" class="auth-link">правилами</a> и <a href="#" class="auth-link">политикой конфиденциальности</a>',
      footer_brand: 'Нарды Онлайн',
      rules: 'Правила игры',
      support: 'Поддержка',
      err_auth: 'Ошибка авторизации.',
      err_register: 'Ошибка регистрации.',
      err_passwords_mismatch: 'Пароли не совпадают.',
      msg_recovery_code_sent: 'Код восстановления отправлен.',
      msg_password_changed: 'Пароль изменён. Войдите с новым паролем.',
      msg_account_created: 'Аккаунт создан.',
      msg_confirm_email: 'Аккаунт создан. Проверьте email и подтвердите регистрацию.',
    },
    en: {
      title_login: 'Backgammon — Sign in',
      title_register: 'Backgammon — Sign up',
      title_lobby: 'Backgammon — Lobby',
      title_settings: 'Backgammon — Settings',
      title_account: 'Backgammon — Account',
      brand_name: 'Backgammon',
      brand_mark: 'B',
      brand_sub: 'long · short · online',
      nav_lobby: 'Lobby',
      nav_settings: 'Settings',
      nav_account: 'Account',
      day: 'Day', night: 'Night',
      logout: 'Sign out',
      vs: 'vs',
      sound: 'Sound',
      sound_on: 'Sound on',
      sound_off: 'Sound off',
      profile: 'Profile',
      settings_icon: 'Settings',
      messages: 'Messages',
      new_messages: 'New messages',
      show_password: 'Show password',
      hide_password: 'Hide password',
      lobby_title: 'Lobby',
      lobby_ready_prefix: 'Ready for a game, ',
      lobby_ready_suffix: '?',
      lobby_sub: 'Choose a format — we will find an opponent or set up a table for you.',
      qs_online: 'online now',
      qs_games: 'games live',
      qs_rating: 'your rating',
      unrated: 'Unrated',
      tier_bronze: 'Bronze',
      tier_silver: 'Silver',
      tier_gold: 'Gold',
      tier_platinum: 'Platinum',
      tier_diamond: 'Diamond',
      play_quick: 'Quick match',
      play_quick_sub: 'We will find you a rated opponent',
      play_create: 'Create game',
      play_create_sub: 'Choose opponent and access',
      play_code: 'By code',
      play_code_sub: 'Play with a friend via invite link',
      long_backgammon: 'Long backgammon',
      short_backgammon: 'Short backgammon',
      create_game_title: 'Create game',
      bot_game_title: 'Game against a bot',
      bot_game_start: 'Start',
      create_game_text: 'Choose match settings before moving to the board.',
      hide: 'Hide',
      opponent_choice: 'Opponent',
      opponent_player: 'Player',
      opponent_bot: 'Bot',
      bot_difficulty: 'Bot difficulty',
      difficulty_easy: 'Easy',
      difficulty_medium: 'Medium',
      difficulty_hard: 'Hard',
      difficulty_hard_neuro: 'Neural bot',
      bot_neuro_experimental: 'Experimental neural network for long backgammon. Training continues; strength against players has not yet been confirmed.',
      bot_neuro_long_only: 'The neural bot is available only for long backgammon.',
      bot_strategy_update: 'Refresh the page. This game requires the bot’s defensive strategy.',
      bot_neuro_gate_closed: 'New neural-bot games are temporarily unavailable until the strength gate is passed.',
      game_variant: 'Backgammon type',
      access: 'Access',
      access_open: 'Open',
      access_closed: 'Private',
      spectator_access: 'Spectators',
      spectators_allowed: 'Allow',
      spectators_denied: 'Deny',
      spectators: 'Spectators',
      watch: 'Watch',
      action: 'Action',
      player: 'Player',
      time_control: 'Time',
      session_state: 'Status',
      closed_game_password: 'Private game password',
      closed_game_password_ph: 'For example: 1234 or secret',
      closed_game_password_hint: 'Share this password with your opponent to enter the private game.',
      join_by_code_title: 'Enter by code',
      join_by_code_text: 'Enter the code for the private or open room your opponent shared.',
      room_code: 'Room code',
      room_code_ph: 'For example: ABCD-EFGH',
      room_password_ph: 'If the room is private',
      filters_all: 'All',
      filters_long: 'Long',
      filters_short: 'Short',
      filters_friends: 'Friends',
      filters_in_game: 'In game',
      updated_now: 'Updated just now',
      refresh: 'Refresh',
      season_7: 'season 7',
      friends_count: 'friends',
      status_playing: 'playing',
      status_free: 'available',
      invite: 'Invite',
      game_invitation_notice: 'You have a game invitation',
      game_invitation_accept: 'Accept',
      game_invitation_decline: 'Decline',
      game_invitation_answer_failed: 'Could not answer the invitation. Try again.',
      game_invitation_room_failed: 'The room is ready. Open it from the game sessions list.',
      game_invitation_unavailable: 'The invitation is unavailable or the player has left the site.',
      game_invitation_player_busy: 'One of the players is already in a room.',
      return_to_room: 'Return',
      in_game: 'In game',
      waiting: 'Waiting',
      open_room: 'Open',
      closed_room: 'Private',
      opponent_waiting: 'Waiting for opponent',
      room_opponent: 'Opponent',
      bot_easy: 'Bot easy',
      bot_medium: 'Bot medium',
      bot_hard: 'Bot',
      bot_hard_neuro: 'Neural bot',
      no_sessions: 'No game sessions match this filter right now.',
      err_session: 'Game session error.',
      err_closed_password_min: 'Enter a private game password of at least 4 characters.',
      err_create_session: 'Could not create a game session.',
      err_enter_room_code: 'Enter the room code.',
      err_join_room: 'Could not enter the room.',
      open_tables: 'Game sessions',
      online_now: 'Online now',
      leaderboard: 'Leaderboard',
      recent_games: 'Recent games',
      join: 'Join',
      settings_title: 'Settings',
      settings_sub: 'Personal preferences and match settings',
      account_cabinet_title: 'Account',
      account_cabinet_sub: 'Profile, history, messages, and settings',
      account_cabinet_guest_sub: 'Profile, history, and settings',
      cabinet_overview: 'Overview',
      cabinet_preferences: 'Settings',
      sec_appearance: 'Appearance',
      sec_game: 'Gameplay',
      sec_account: 'Account',
      sec_notify: 'Notifications',
      sec_privacy: 'Privacy',
      theme: 'Theme',
      theme_hint: 'Saved immediately',
      interface_language: 'Interface language',
      interface_language_hint: 'Translation applies immediately',
      russian: 'Russian',
      english: 'English',
      accent_color: 'Accent color',
      accent_color_hint: 'Highlights your moves and buttons',
      amber: 'Amber',
      green: 'Green',
      turn: 'Turn',
      azure: 'Azure',
      lilac: 'Lilac',
      board_style: 'Board style',
      board_style_hint: 'Texture and felt tone',
      light_checkers: 'Light checkers',
      dark_checkers: 'Dark checkers',
      checker_color_hint: 'Choose a contrasting color for your board',
      checker_board: 'Board style',
      checker_light: 'Light',
      checker_white: 'White',
      checker_black: 'Black',
      wood: 'Wood',
      bone: 'Bone',
      stone: 'Stone',
      animations: 'Animations',
      animations_hint: 'Smoothness of moves and dice',
      auto_roll: 'Auto-roll dice',
      match_target_label: 'Points to win', match_unlimited: 'No limit',
      match_target_hint: 'Leave blank to play without a points limit.',
      match_clock_label: 'Time control', match_clock_off: 'Untimed',
      match_clock_duration: '{minutes} min + 8 s',
      match_clock_hint: 'Choosing a time control also sets the points target. Each turn starts with an 8-second delay that does not carry over.',
      match_clock_active: 'Each player has {minutes} min for the match and an 8-second delay per turn. Unused seconds do not carry over. A player who runs out of time loses the match.',
      match_target_invalid: 'Enter a whole number from 1 to 100, or leave this blank.', match_to: 'To {target} points', match_to_one: 'To {target} point',
      doubling_cube: 'Doubling cube', cube_off: 'Without cube', cube_on: 'With cube',
      cube_roll_hint: 'Bot games use the roll button. With automatic rolls between players, you can offer the cube during the opponent’s turn.',
      cube_offer: 'Offer a double', cube_take: 'Accept doubling cube', cube_drop: 'Resign',
      cube_wait: 'Your opponent is deciding whether to accept the cube', cube_prompt: 'Your opponent offers a double',
      cube_stake: 'Stake', cube_crawford: 'Crawford: no doubling in this game',
      cube_owner: 'Cube owner', cube_center: 'Centered cube', cube_before_roll: 'Offer a double or roll the dice',
      dice_roll_mode: 'Dice rolls',
      dice_roll_auto: 'Automatic',
      dice_roll_manual: 'Roll button',
      auto_roll_hint: 'Right after the opponent moves',
      move_hints: 'Highlight legal moves',
      move_hints_hint: 'Points where a checker can move',
      move_confirm: 'Confirm turn',
      move_confirm_hint: 'After moving, you can confirm your turn or undo the last move.',
      animation_speed: 'Animation speed',
      animation_speed_hint: 'Lower means faster',
      sounds: 'Sounds',
      sounds_hint: 'Dice, moves, notifications',
      volume: 'Volume',
      nickname_visible_hint: 'Visible to opponents during a match',
      save: 'Save',
      email_hint: 'Used for sign-in and recovery',
      change: 'Change',
      password_change_hint: 'Enter the current password to change it',
      current_password: 'Current password',
      new_password: 'New password',
      repeat_password: 'Repeat password',
      save_password: 'Save password',
      sign_out_account: 'Sign out of account',
      sign_out_hint: 'You can come back at any time',
      delete_account: 'Delete account',
      delete_account_hint: 'Fully remove profile and history',
      delete: 'Delete',
      delete_account_question: 'Delete account?',
      delete_account_irreversible: 'Your profile, match history, and friends list will be permanently deleted.',
      delete_account_unavailable: 'Account deletion is temporarily unavailable. Try again later or contact support.',
      yes: 'Yes',
      no: 'No',
      tournaments_events: 'Tournaments and events',
      weekly: 'Once a week',
      show_rating: 'Show rating to others',
      show_rating_hint: 'In the lobby and room',
      lobby_rating_visibility_save_failed: 'Could not save rating visibility.',
      friends: 'Friends',
      match_history: 'Match history',
      match_history_hint: 'Games from the last 96 hours',
      match_history_recent: 'Games from the last 96 hours',
      match_history_recent_empty: 'No games in the last 96 hours.',
      copy: 'Copy',
      copy_failed: 'Could not copy.',
      game_copied: 'Game copied.',
      game: 'Game',
      score: 'Score',
      game_award: 'Game points (you / opponent)',
      game_pips: 'Pips moved (White / Dark)',
      game_resignation: 'Resignation', game_drop: 'Double declined',
      match_resignation: 'Match resignation', match_timeout: 'Match time expired',
      game_departure: 'Left the game', game_timeout: 'Time expired',
      cube_offered: 'offered a double', cube_taken: 'accepted the cube', cube_declined: 'declined the cube',
      mode: 'Mode',
      winner: 'Winner',
      match_log: 'Match log',
      no_history: 'No history yet.',
      white: 'White',
      dark: 'Dark',
      players: 'Players',
      admin_closed: 'Closed by admin',
      network_loss: 'Connection lost',
      resigned: 'resigned',
      left_game: 'left the game',
      opening_roll: 'Opening roll',
      opening_move: 'opening move',
      roll_action: 'roll',
      pass_action: 'no legal move',
      bearoff: 'borne off',
      die: 'die',
      time: 'Time',
      rerolls: 'Rerolls',
      account_stat_games: 'games',
      account_stat_wins: 'wins',
      account_stat_losses: 'losses',
      account_stat_special: 'mars/koks',
      match_history_title: 'Match history',
      match_review_title: 'Game review',
      match_review_action: 'Review',
      match_history_desc: 'Opponents, wins/losses, rating, and special results.',
      match_history_empty: 'Match history is empty.',
      date: 'Date',
      opponent: 'Opponent',
      result: 'Result',
      type: 'Type',
      rating: 'Rating',
      friends_title: 'Friends',
      friends_desc: 'Add registered players by nickname or email.',
      friend_search_placeholder: 'Nickname or email',
      add_friend: 'Add',
      friends_empty: 'No friends yet.',
      messages_title: 'Messages',
      message_sources: 'Message sections',
      friend_messages_source: 'Friend messages',
      admin_messages_title: 'Administration messages',
      admin_messages_desc: 'Announcements, rules, and direct replies from administrators.',
      admin_messages_thread: 'Administration',
      admin_messages_empty: 'No administration messages yet.',
      admin_message_reply_placeholder: 'Reply to administration...',
      administration: 'Administration',
      admin_messages_load_failed: 'Could not load administration messages',
      messages_desc: 'Choose a friend and send a private message.',
      friend_not_selected: 'No friend selected',
      friend_select_prompt: 'Choose a friend from the list on the left.',
      friend_message_placeholder: 'Message a friend...',
      send: 'Send',
      record_voice: 'Record a voice message',
      emoji: 'Emoji',
      recording: 'Recording...',
      audio_unavailable: 'Audio unavailable',
      play_voice: 'Play voice message',
      voice_unsupported: 'This browser does not support voice recording',
      mic_denied: 'Microphone access was not granted',
      voice_too_long: 'Voice message is too long',
      voice_message: 'Voice message',
      voice_supabase_only: 'Voice messages are available on the public site through Supabase.',
      friend_voice_schema_missing: 'Voice messages are not enabled in Supabase yet. Run the updated supabase/schema.sql.',
      friend_voice_unavailable: 'Voice messages are temporarily unavailable. Try again later.',
      guest_register_prompt: 'Create an account to keep match history, friends, and messages across devices.',
      friend_rating: 'Rating',
      win_result: 'Win',
      loss_result: 'Loss',
      mars_result: 'Mars',
      koks_result: 'Koks',
      normal_result: 'Normal',
      account_guest_notice: 'Register to use chat and voice messages. Guest game history is stored only in this browser.',
      account_supabase_notice: 'Supabase profile connected. Friend history and messages are synced to Supabase.',
      account_profile_load_failed: 'Could not load the profile. Local data is shown.',
      account_login_again: 'Sign in to your account again.',
      account_profile_not_found: 'Supabase profile was not found.',
      account_updated: 'Account updated',
      nickname_saved_local: 'Nickname saved locally',
      account_save_failed: 'Could not save the account',
      password_registered_only: 'Password changes are available after signing in to a registered account',
      password_supabase_only: 'Password changes on the public site are available for Supabase accounts',
      password_fill_all: 'Fill in the current password, new password, and confirmation',
      password_too_short_new: 'The new password must be at least 6 characters',
      password_mismatch_new: 'The new password and confirmation do not match',
      password_same: 'The new password must be different from the current one',
      account_email_not_found: 'Account email was not found.',
      current_password_wrong: 'The current password is incorrect.',
      password_update_failed: 'Could not change the password.',
      password_changed: 'Password changed',
      delete_account_schema_missing: 'Account deletion is not enabled in Supabase yet. Run the updated supabase/schema.sql.',
      delete_account_failed: 'Could not delete the account.',
      friends_list_title: 'Your friends',
      friend_status_current: 'Friends',
      remove_friend: 'Remove friend',
      player_fallback: 'Player',
      friend_remove_fallback: 'player',
      request_accepted: 'Accepted',
      request_declined: 'Declined',
      request_pending: 'Pending',
      incoming_requests: 'Incoming requests',
      outgoing_requests: 'Sent requests',
      accept: 'Accept',
      decline: 'Decline',
      cancel: 'Cancel',
      remove_friend_confirm: 'Remove {name} from friends? The conversation will stay, but messaging will be available only after becoming friends again.',
      message_thread_fallback: 'Friend',
      messages_empty: 'No messages yet.',
      you: 'You',
      relationship_friend: 'already friends',
      relationship_outgoing: 'request sent',
      relationship_incoming: 'accept request',
      friends_registered_only: 'Friends are available only to registered players',
      friend_request_sent: 'Request sent',
      friend_added: 'Friend added',
      friend_add_failed: 'Could not add friend',
      player_not_found: 'Player was not found.',
      friend_already_added: 'This player is already your friend.',
      friend_request_already_sent: 'Request already sent.',
      friend_request_accepted: 'Request accepted',
      friend_request_declined: 'Request declined',
      friend_request_process_failed: 'Could not process the request',
      friend_request_cancelled: 'Request cancelled',
      friend_request_cancel_failed: 'Could not cancel the request',
      friend_removed: 'Friend removed.',
      friend_removed_named: '{name} removed from friends',
      friend_remove_failed: 'Could not remove friend',
      messages_load_failed: 'Could not load messages',
      message_send_failed: 'Could not send message',
      welcome: 'Welcome back',
      welcome_sub: 'Sign in to start a match',
      auth_login_eyebrow: 'long backgammon · online',
      auth_login_headline: 'Play with friends or find a strong rated opponent.',
      auth_login_headline_html: 'Play with friends <em>or find</em> a strong rated opponent.',
      auth_bullet_fair: 'Provably fair dice with published hashes',
      auth_bullet_chat: 'Text and voice chat for registered players',
      auth_bullet_rating: 'ELO rating, seasons, and trophies',
      auth_bullet_variants: 'Long and short backgammon support',
      auth_forms: 'Sign in or sign up',
      login_pending: 'Signing in…',
      recovery_sending: 'Sending…',
      recovery_saving: 'Saving…',
      login: 'Sign in',
      register: 'Sign up',
      identifier: 'Nickname or email',
      nickname: 'Nickname',
      email: 'Email',
      password: 'Password',
      password_confirm: 'Confirm password',
      remember: 'Remember me',
      forgot: 'Forgot password?',
      recovery_title: 'Password recovery',
      recovery_text: 'Enter your account email. We will send a recovery code.',
      recovery_code: 'Email code',
      new_password: 'New password',
      send_code: 'Send code',
      change_password_submit: 'Change password',
      no_account: 'No account?',
      have_account: 'Already have an account?',
      create_account: 'Create account',
      continue_guest: 'Continue as guest',
      or_continue: 'or continue with',
      register_title: 'Online backgammon',
      register_creating: 'Creating account…',
      register_rating: 'Personal rating',
      register_friends: 'Private games with friends',
      register_nickname_ph: '3 to 20 characters',
      register_password_ph: 'At least 6 characters',
      register_repeat_ph: 'Re-enter your password',
      register_email: 'Recovery email',
      register_optional: 'Optional',
      register_agree: 'I agree to the',
      auth_reg_bullet_name: 'Your nickname stays with you forever',
      auth_reg_bullet_free: 'Free and always ad-free',
      auth_reg_bullet_import: 'Progress import from other platforms',
      tos_html: 'I agree to the <a href="#" class="auth-link">rules</a> and <a href="#" class="auth-link">privacy policy</a>',
      footer_brand: 'Online Backgammon',
      rules: 'Game rules',
      support: 'Support',
      err_auth: 'Authentication error.',
      err_register: 'Registration error.',
      err_passwords_mismatch: 'Passwords do not match.',
      msg_recovery_code_sent: 'Recovery code sent.',
      msg_password_changed: 'Password changed. Sign in with the new password.',
      msg_account_created: 'Account created.',
      msg_confirm_email: 'Account created. Check your email and confirm registration.',
    },
  };

  const serverMessageTranslations = {
    en: {
      'Никнейм должен быть от 3 до 20 символов.': 'Nickname must be 3 to 20 characters long.',
      'Никнейм может содержать буквы, цифры, пробел, дефис и подчёркивание.': 'Nickname may contain letters, numbers, spaces, hyphens, and underscores.',
      'Введите корректный email.': 'Enter a valid email address.',
      'Пароль должен быть не короче 6 символов.': 'Password must be at least 6 characters long.',
      'Пароль должен быть не короче 4 символов.': 'Password must be at least 4 characters long.',
      'На эту электронную почту уже зарегистрирован аккаунт.': 'An account is already registered with this email address.',
      'Такой никнейм уже занят.': 'This nickname is already taken.',
      'Этот никнейм заблокирован администратором.': 'This nickname has been blocked by an administrator.',
      'Неверный никнейм/email или пароль.': 'Incorrect nickname/email or password.',
      'Этот аккаунт заблокирован администратором.': 'This account has been blocked by an administrator.',
      'Если email зарегистрирован, на него отправлен код восстановления.': 'If this email is registered, a recovery code has been sent.',
      'Введите пароль закрытой игры минимум из 4 символов.': 'Enter a private game password of at least 4 characters.',
      'У вас уже есть активная игровая комната. Сначала завершите или покиньте текущую комнату.': 'You already have an active game room. Finish or leave it first.',
      'Активная комната не найдена.': 'Active room was not found.',
      'Комната не найдена.': 'Room was not found.',
      'Некорректное состояние партии.': 'Invalid game state.',
      'Комната с таким кодом не найдена.': 'No room with this code was found.',
      'Эта комната уже занята.': 'This room is already occupied.',
      'Неверный пароль закрытой комнаты.': 'Incorrect private room password.',
      'Этот игрок заблокирован администратором.': 'This player has been blocked by an administrator.',
      'Проверьте email и новый пароль. Пароль должен быть не короче 6 символов.': 'Check the email and new password. The password must be at least 6 characters.',
      'Код восстановления неверный или истёк.': 'The recovery code is incorrect or expired.',
      'Сообщение не может быть пустым.': 'Message cannot be empty.',
    },
  };

  function t(key, fallback = '') {
    const lang = currentLang();
    return (dicts[lang] && dicts[lang][key]) ?? (dicts.ru && dicts.ru[key]) ?? fallback ?? key;
  }

  // Localize a confirmed bot seat without rewriting stored games, proofs or player nicknames.
  function botDisplayName(name) {
    const label = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (/^(?:бот|bot|бот сложный|сложный бот|hard bot|bot hard)(?: 1500)?$/.test(label)) return t('bot_hard');
    if (/^(?:(?:сложный )?бот-нейро|(?:hard )?neural bot)$/.test(label)) return t('bot_hard_neuro');
    return name;
  }

  function formatMatchTarget(target) {
    if (target == null || target === '' || target === -1) return t('match_unlimited');
    const one = new Intl.PluralRules(currentLang() === 'en' ? 'en' : 'ru').select(Number(target)) === 'one';
    return t(one ? 'match_to_one' : 'match_to').replace('{target}', String(target));
  }

  function formatMatchClock(seconds) {
    return seconds > 0 ? t('match_clock_duration').replace('{minutes}', seconds / 60) : t('match_clock_off');
  }

  // Keep the terminal fact in the compact profile, never a translated label
  // or a copy of the move journal. Fresh events always override cached data.
  const END_REASON_KEYS = {
    matchResign: 'match_resignation', matchTimeout: 'match_timeout',
    drop: 'game_drop', resign: 'game_resignation', networkLoss: 'network_loss',
    timeout: 'game_timeout', leave: 'game_departure',
  };
  function gameEndReason(game) {
    const event = game.history?.[0] || game.score?.finalState?.history?.[0];
    if (!event) {
      return typeof game.endReason === 'string' && Object.hasOwn(END_REASON_KEYS, game.endReason)
        ? game.endReason : '';
    }
    if (event.cubeAction === 'drop') return 'drop';
    return ['matchResign', 'matchTimeout', 'resign', 'networkLoss', 'timeout', 'leave'].find(flag => event[flag]) || '';
  }

  // Both the live game and archived rating events store distance in score.white/dark.
  // Never interpret that distance as points won or as the current match score.
  function gameResultSummary(game) {
    const final = game.phase === 'over' ? game : game.score?.finalState;
    const history = Array.isArray(game.history) && game.history.length ? game.history
      : Array.isArray(final?.history) ? final.history : [];
    const last = history[0];
    const endReason = gameEndReason(game);
    const reason = endReason ? t(END_REASON_KEYS[endReason]) : '';
    const key = /^\d+:(white|dark):(normal|mars|koks)$/.exec(game.resultKey || '');
    const winner = game.winner || final?.winner || (reason && last?.winnerColor) || key?.[1];
    const result = { reason, winner: ['white', 'dark'].includes(winner) ? winner : '', points: null };
    const rules = window.NarduCube;
    if (!rules || !result.winner) return result;
    const resultType = game.resultType || final?.resultType || key?.[2] || '';
    const award = {
      winner, resultType, history,
      matchScore: final?.matchScore || game.matchScore,
      variant: final?.variant || game.variant,
    };
    // A compact receipt may omit the points target. Never guess a one-point
    // award from the opening roll or a cube action for a whole-match loss.
    if (last?.matchResign || last?.matchTimeout || last?.matchForfeit) {
      if (award.matchScore?.target > 0) result.points = rules.points(award);
      return result;
    }
    // A compact bot receipt can contain just finishedAt and the journal. A take
    // records the accepted value, a drop the stake *before* the rejected offer.
    const action = history.find(event => event?.cubeAction === 'take' || event?.cubeAction === 'drop');
    const stake = rules.uses(final) ? final.cube?.value : action?.value;
    if (rules.uses(final) || action) {
      if (![1, 2, 4, 8, 16, 32, 64].includes(stake)) return result;
      result.points = rules.points({ ...award, cubeMode: rules.MODE, cube: { value: stake } });
    } else if (final?.phase === 'over' && !final.cubeMode && !final.cube) {
      result.points = rules.points(award);
    } else if (!final?.cubeMode && !final?.cube && (!resultType || resultType === 'normal')) {
      // A retained opening proves the journal includes all accepted doubles.
      // A saved bot game can also end by resignation before either die is rolled.
      const beforeOpening = game.mode === 'bot' && (final?.finishedAt || key?.[1] === winner)
        && history.length === 1 && last?.resign === true && last.winnerColor === winner
        && last.color === (winner === 'white' ? 'dark' : 'white')
        && game.score?.white === 0 && game.score.dark === 0;
      if (beforeOpening || history.some(event => event?.opening)) {
        result.points = rules.points(award);
      }
    }
    return result;
  }

  function translateServerMessage(message) {
    if (message === 'Обновите страницу: для этой партии требуется защитная стратегия сложного бота.') return t('bot_strategy_update');
    if (message === 'Сложный бот-нейро доступен только для длинных нард.') return t('bot_neuro_long_only');
    if (isAuthSessionError(message)) return t('account_login_again');
    const lang = currentLang();
    return serverMessageTranslations[lang]?.[message] || message;
  }

  function isAuthSessionError(error) {
    const code = String(error?.code || '');
    const message = String(error?.message || error || '');
    return code === 'AUTH_SESSION_MISSING' || /auth session missing|refresh token.*(?:missing|not found|invalid)|jwt.*(?:expired|invalid)|invalid jwt/i.test(message);
  }

  function reauthContext() {
    try { return JSON.parse(sessionStorage.getItem(REAUTH_CONTEXT_KEY) || 'null'); }
    catch { return null; }
  }

  function clearReauthContext() {
    try { sessionStorage.removeItem(REAUTH_CONTEXT_KEY); } catch {}
  }

  function redirectForAuthError(error, returnTo = 'index.html') {
    if (!isAuthSessionError(error)) return false;
    const user = getUser();
    const safeReturnTo = /^(?:index|settings)\.html(?:[?#][^\s]*)?$/.test(String(returnTo || '')) ? String(returnTo) : 'index.html';
    try {
      sessionStorage.setItem(REAUTH_CONTEXT_KEY, JSON.stringify({
        identifier: user?.nickname || user?.name || user?.email || '',
        returnTo: safeReturnTo,
        message: t('account_login_again'),
      }));
    } catch {}
    try { localStorage.removeItem(USER_KEY); } catch {}
    location.href = 'login.html?reason=session-expired';
    return true;
  }

  function applyLang(lang) {
    const d = dicts[lang] || dicts.ru;
    document.documentElement.lang = lang;
    safeStorageSet(LANG_KEY, lang);
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const v = d[el.dataset.i18n];
      if (v) el.textContent = v;
    });
    document.querySelectorAll('[data-i18n-html]').forEach(el => {
      const v = d[el.dataset.i18nHtml];
      if (v) el.innerHTML = v;
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(el => {
      const v = d[el.dataset.i18nPh];
      if (v) el.placeholder = v;
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
      const v = d[el.dataset.i18nTitle];
      if (v) el.title = v;
    });
    document.querySelectorAll('[data-i18n-aria]').forEach(el => {
      const v = d[el.dataset.i18nAria];
      if (v) el.setAttribute('aria-label', v);
    });
    document.querySelectorAll('[data-lang-set]').forEach(b => {
      const active = b.dataset.langSet === lang;
      b.classList.toggle('active', active);
      if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', String(active));
    });
    paintUser();
    paintLobbyMessageIndicator();
    window.dispatchEvent(new CustomEvent('nardu:langchange', { detail: { lang } }));
  }
  function currentLang() {
    return localStorage.getItem(LANG_KEY) || 'ru';
  }

  /* ── AUTH ── */
  function guestName() {
    return `Guest${1000 + Math.floor(Math.random() * 9000)}`;
  }

  function clearGuestCredential() {
    try { localStorage.removeItem(GUEST_CREDENTIAL_KEY); } catch (_) {}
  }

  function readGuestCredential(expectedGuestId = '') {
    try {
      const value = JSON.parse(localStorage.getItem(GUEST_CREDENTIAL_KEY) || 'null');
      const guestId = String(value?.guestId || '');
      const proof = String(value?.proof || '');
      if (Number(value?.version) !== 1) return null;
      if (!GUEST_PUBLIC_ID_RE.test(guestId) || !GUEST_PROOF_RE.test(proof)) return null;
      if (expectedGuestId && guestId !== expectedGuestId) return null;
      return { version: 1, guestId, proof };
    } catch {
      return null;
    }
  }

  function guestRequestHeaders(user = null) {
    const currentUser = user || (() => {
      try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); }
      catch { return null; }
    })();
    if (currentUser?.guest !== true) return {};
    const guestId = String(currentUser.id || '');
    const credential = readGuestCredential(guestId);
    if (!credential) return {};
    return {
      'X-Guest-Id': credential.guestId,
      'X-Guest-Proof': credential.proof,
    };
  }

  async function createGuestCredential() {
    if (!window.crypto?.getRandomValues || !window.crypto?.subtle || typeof TextEncoder !== 'function') {
      throw new Error('Secure guest sessions are not supported by this browser.');
    }
    const bytes = new Uint8Array(32);
    window.crypto.getRandomValues(bytes);
    const proof = `gproof:${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
    const input = new TextEncoder().encode(`${GUEST_PROOF_DOMAIN}:${proof}`);
    const digest = await window.crypto.subtle.digest('SHA-256', input);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const credential = { version: 1, guestId: `guest:sha256:${hash}`, proof };
    if (!safeStorageSet(GUEST_CREDENTIAL_KEY, JSON.stringify(credential))) {
      throw new Error('Could not persist the guest credential.');
    }
    return credential;
  }

  function createGuestUser(guestId = '') {
    const publicGuestId = String(guestId || '');
    if (!GUEST_PUBLIC_ID_RE.test(publicGuestId) || !readGuestCredential(publicGuestId)) return null;
    const name = guestName();
    return {
      id: publicGuestId,
      name,
      nickname: name,
      rating: null,
      tier: '',
      ratingEligible: false,
      guest: true,
      createdAt: new Date().toISOString(),
    };
  }
  function normalizeStoredUser(user) {
    if (!user || typeof user !== 'object') return null;
    const name = String(user.name || user.nickname || '').trim();
    if (!name || name === '—' || name === '-') return null;
    const id = String(user.id || '').trim();
    if (user.guest === true && (!GUEST_PUBLIC_ID_RE.test(id) || !readGuestCredential(id))) return null;
    if (user.guest !== true && !id) return null;
    return {
      ...user,
      id,
      name,
      nickname: String(user.nickname || name).trim(),
    };
  }
  function compactStoredScore(score) {
    if (!score || typeof score !== 'object' || Array.isArray(score)) return score || null;
    const compact = {
      white: Number(score.white) || 0,
      dark: Number(score.dark) || 0,
    };
    if (score.roomCode) compact.roomCode = String(score.roomCode).slice(0, 32);
    if (score.off && typeof score.off === 'object') {
      compact.off = {
        white: Number(score.off.white) || 0,
        dark: Number(score.off.dark) || 0,
      };
    }
    return compact;
  }
  function compactStoredHistoryEntry(entry = {}) {
    const { history, finalState, analysis, endReason, ...compact } = entry;
    const reason = gameEndReason(entry);
    if (reason) compact.endReason = reason;
    return {
      ...compact,
      score: compactStoredScore(compact.score),
      historyCount: Array.isArray(history)
        ? history.length
        : Math.max(0, Number(compact.historyCount) || 0),
    };
  }
  function compactStoredUser(user) {
    const compact = { ...user };
    if (Array.isArray(user.history)) {
      compact.history = user.history
        .slice(0, STORED_HISTORY_LIMIT)
        .map(compactStoredHistoryEntry);
    }
    return compact;
  }
  function persistStoredUser(user) {
    const compact = compactStoredUser(user);
    try {
      localStorage.setItem(USER_KEY, JSON.stringify(compact));
      return compact;
    } catch (error) {
      // Replacing an old oversized profile with the smallest valid profile
      // frees its quota without losing the authenticated Supabase account.
      const minimal = { ...compact, history: [] };
      try {
        localStorage.setItem(USER_KEY, JSON.stringify(minimal));
        return minimal;
      } catch (retryError) {
        try {
          localStorage.removeItem(USER_KEY);
          localStorage.setItem(USER_KEY, JSON.stringify(minimal));
          return minimal;
        } catch (finalError) {
          console.warn('Could not persist local user cache', finalError?.message || finalError);
          return minimal;
        }
      }
    }
  }
  function getUser() {
    try { return normalizeStoredUser(JSON.parse(localStorage.getItem(USER_KEY) || 'null')); }
    catch { return null; }
  }
  // A local preference of this player, never a shared room or invitation option.
  function turnConfirmationKey() {
    const id = getUser()?.id;
    return id ? `narduh-confirm-turn:${id}` : null;
  }
  function getTurnConfirmation() {
    const key = turnConfirmationKey();
    try { return Boolean(key) && localStorage.getItem(key) === '1'; }
    catch { return false; }
  }
  function setTurnConfirmation(enabled) {
    const key = turnConfirmationKey();
    return Boolean(key) && safeStorageSet(key, enabled ? '1' : '0');
  }
  function watchTurnConfirmation(onChange) {
    // Another tab of the same player must not run a stale auto-end timer.
    const key = turnConfirmationKey();
    if (!key) return;
    window.addEventListener('storage', event => {
      if (event.key === key && key === turnConfirmationKey()) onChange(getTurnConfirmation());
    });
  }
  // A hint for other tabs only. Readers always fetch the actual result under RLS.
  function validResultSignal(signal, user = getUser()) {
    return isRegisteredUser(user) && signal?.userId === user.id
      && typeof signal.resultKey === 'string' && signal.resultKey.length > 0 && signal.resultKey.length <= 120;
  }
  function notifyGameResultSaved(userId, resultKey) {
    const signal = { userId, resultKey };
    return validResultSignal(signal) && safeStorageSet(RESULT_SAVED_KEY, JSON.stringify(signal));
  }
  function onGameResultSaved(onSaved) {
    const userId = getUser()?.id;
    function receive(event) {
      if (event.key !== RESULT_SAVED_KEY || !event.newValue || event.newValue.length > 1024) return;
      let signal;
      try { signal = JSON.parse(event.newValue); } catch { return; }
      if (signal?.userId === userId && validResultSignal(signal)) {
        onSaved({ userId, resultKey: signal.resultKey });
      }
    }
    window.addEventListener('storage', receive);
    return () => window.removeEventListener('storage', receive);
  }
  function ratingTierFor(rating) {
    const value = Number(rating);
    if (!Number.isFinite(value)) return 'Bronze';
    return RATING_TIERS.find(tier => value >= tier.min)?.name || 'Bronze';
  }
  function isRegisteredUser(user = getUser()) {
    return Boolean(user?.id && !user.guest && !/^guest:/i.test(user.id));
  }
  function isRatedUser(user = getUser()) {
    return Boolean(user && !user.guest && user.ratingEligible !== false && (user.id || user.email || user.nickname));
  }
  function assignProfileRating(user) {
    if (!user) return null;
    if (!isRatedUser(user)) {
      user.rating = null;
      user.tier = '';
      user.ratingEligible = false;
      return user;
    }
    const rating = Math.round(Number(user.rating));
    user.rating = Number.isFinite(rating) && rating > 0 ? rating : DEFAULT_RATING;
    user.tier = ratingTierFor(user.rating);
    user.ratingEligible = true;
    return user;
  }
  function tierLabel(tier) {
    const def = RATING_TIERS.find(item => item.name === tier);
    return def ? t(def.key) : t('unrated');
  }
  function formatRating(user = getUser()) {
    return isRatedUser(user) ? String(user.rating ?? DEFAULT_RATING) : '—';
  }
  function shouldShowRatingToOthers() {
    return localStorage.getItem(SHOW_RATING_KEY) !== '0';
  }
  function publicRating(user = getUser()) {
    return shouldShowRatingToOthers() && isRatedUser(user) ? Number(user.rating ?? DEFAULT_RATING) : null;
  }
  async function writeLobbyRatingVisibility(client, visible, initialize) {
    const { data, error } = await client.rpc('set_lobby_rating_visibility', {
      p_visible: visible,
      p_initialize: initialize,
    });
    if (error) throw error;
    if (typeof data !== 'boolean') throw new Error('Invalid lobby rating preference');
    return data;
  }
  async function syncLobbyRatingVisibility(visible, { initialize = false } = {}) {
    const user = getUser();
    if (!user || user.guest || !window.NarduSupabase?.configured?.()) return visible;
    const client = await window.NarduSupabase.client();
    return writeLobbyRatingVisibility(client, visible, initialize);
  }
  function setUser(u) {
    u = normalizeStoredUser(u);
    if (!u) return null;
    if (getUser()?.id !== u.id || !u.guest) {
      try { localStorage.removeItem('narduh-review-guest-v1'); } catch (_) {}
    }
    assignProfileRating(u);
    persistStoredUser(u);
    if (!u.guest) {
      try { localStorage.removeItem(GUEST_ENTRY_KEY); } catch (_) {}
      clearGuestCredential();
    }
    touchPresence({ force: true });
    return u;
  }
  function guestEntryGranted() {
    try { return localStorage.getItem(GUEST_ENTRY_KEY) === '1'; }
    catch { return false; }
  }
  async function beginGuestSession() {
    let credential;
    try {
      credential = await createGuestCredential();
    } catch (error) {
      console.warn('Could not create secure guest session', error?.message || error);
      clearGuestCredential();
      return null;
    }
    const user = setUser(createGuestUser(credential.guestId));
    if (!getUser() || !safeStorageSet(GUEST_ENTRY_KEY, '1')) {
      try {
        localStorage.removeItem(USER_KEY);
        localStorage.removeItem(GUEST_ENTRY_KEY);
      } catch (_) {}
      clearGuestCredential();
      return null;
    }
    return user;
  }
  function logout() {
    if (window.NarduSupabase?.configured?.()) {
      window.NarduSupabase.client()
        .then(client => client.auth.signOut())
        .catch(() => {});
    } else {
      fetch('/api/logout', { method: 'POST', keepalive: true }).catch(() => {});
    }
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(GUEST_ENTRY_KEY);
    try { localStorage.removeItem('narduh-review-guest-v1'); } catch (_) {}
    clearGuestCredential();
    location.href = 'login.html';
  }
  function requireAuth() {
    const user = getUser();
    if (user && (!user.guest || guestEntryGranted())) return user;
    try {
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem(GUEST_ENTRY_KEY);
    } catch (_) {}
    clearGuestCredential();
    if (typeof location.replace === 'function') location.replace('login.html');
    else location.href = 'login.html';
    return null;
  }
  function requireGuest() {
    const user = getUser();
    if (!user) {
      try {
        const stored = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
        if (stored?.guest === true) {
          localStorage.removeItem(USER_KEY);
          localStorage.removeItem(GUEST_ENTRY_KEY);
          clearGuestCredential();
        }
      } catch {
        localStorage.removeItem(USER_KEY);
        localStorage.removeItem(GUEST_ENTRY_KEY);
        clearGuestCredential();
      }
      return;
    }
    if (user.guest) {
      if (!guestEntryGranted()) {
        try {
          localStorage.removeItem(USER_KEY);
          localStorage.removeItem(GUEST_ENTRY_KEY);
        } catch (_) {}
        clearGuestCredential();
      }
      return;
    }
    const inviteMatch = String(location.search || '').match(/[?&]join=([A-Za-z0-9]{4})-?([A-Za-z0-9]{4})(?:&|$)/);
    const invite = inviteMatch ? `${inviteMatch[1]}-${inviteMatch[2]}`.toUpperCase() : '';
    location.href = invite ? `index.html?join=${encodeURIComponent(invite)}` : 'index.html';
  }

  /* fill user chips on the page */
  function paintUser() {
    const u = getUser();
    document.querySelectorAll('[data-user-name]').forEach(el => el.textContent = u?.name || '—');
    document.querySelectorAll('[data-user-initial]').forEach(el => el.textContent = (u?.name || '?')[0].toUpperCase());
    document.querySelectorAll('[data-user-rating]').forEach(el => el.textContent = formatRating(u));
    document.querySelectorAll('[data-user-tier]').forEach(el => el.textContent = isRatedUser(u) ? tierLabel(u.tier) : t('unrated'));
  }

  let lobbyUnreadMessageCount = 0;
  let lobbyMessageRefreshBusy = false;
  function paintLobbyMessageIndicator(count = lobbyUnreadMessageCount) {
    const indicators = document.querySelectorAll('[data-message-notification]');
    if (!indicators.length) return;
    const registered = isRegisteredUser();
    lobbyUnreadMessageCount = registered ? Math.max(0, Number(count) || 0) : 0;
    indicators.forEach(indicator => {
      indicator.hidden = !registered;
      const badge = indicator.querySelector('[data-message-notification-count]');
      const hasUnread = lobbyUnreadMessageCount > 0;
      const label = hasUnread
        ? `${t('new_messages')}: ${lobbyUnreadMessageCount}`
        : t('messages');
      indicator.classList.toggle('has-unread', hasUnread);
      indicator.setAttribute('aria-label', label);
      indicator.title = label;
      if (badge) {
        badge.textContent = lobbyUnreadMessageCount > 99 ? '99+' : String(lobbyUnreadMessageCount);
        badge.hidden = !hasUnread;
      }
    });
  }
  async function refreshLobbyMessageIndicator() {
    if (!document.querySelector('[data-message-notification]')) return;
    const localUser = getUser();
    if (!isRegisteredUser(localUser)) {
      paintLobbyMessageIndicator(0);
      return;
    }
    if (lobbyMessageRefreshBusy) return;
    lobbyMessageRefreshBusy = true;
    try {
      if (!window.NarduSupabase?.configured?.()) {
        const query = new URLSearchParams({ userId: localUser.id || '' }).toString();
        const response = await fetch(`/api/account/profile?${query}`, { headers: { Accept: 'application/json' } });
        const profile = await response.json().catch(() => ({}));
        if (!response.ok) {
          const error = new Error(translateServerMessage(profile.error || 'Ошибка аккаунта.'));
          error.status = response.status;
          if (response.status === 401) error.code = 'AUTH_SESSION_MISSING';
          if (redirectForAuthError(error, `index.html${location.search || ''}${location.hash || ''}`)) return;
          throw error;
        }
        paintLobbyMessageIndicator((profile.friends || []).reduce((sum, friend) => sum + Math.max(0, Number(friend.unread) || 0), 0));
        return;
      }
      const client = await window.NarduSupabase.client();
      const { data: authData, error: authError } = await client.auth.getUser();
      const userId = authData?.user?.id;
      if (authError || userId !== localUser.id || !isRegisteredUser() || getUser()?.id !== localUser.id) {
        paintLobbyMessageIndicator(0);
        return;
      }
      const [friendResult, adminResult] = await Promise.all([
        client.from('friend_messages')
          .select('id', { count: 'exact', head: true })
          .eq('to_user_id', userId)
          .is('read_at', null),
        client.from('admin_player_messages')
          .select('id', { count: 'exact', head: true })
          .eq('player_user_id', userId)
          .eq('direction', 'admin')
          .is('read_at', null),
      ]);
      if (friendResult.error) console.warn('Could not count unread player messages', friendResult.error.message || friendResult.error);
      if (adminResult.error) console.warn('Could not count unread admin messages', adminResult.error.message || adminResult.error);
      paintLobbyMessageIndicator(
        (friendResult.error ? 0 : Number(friendResult.count) || 0)
        + (adminResult.error ? 0 : Number(adminResult.count) || 0),
      );
    } catch (error) {
      console.warn('Could not refresh message indicator', error.message || error);
    } finally {
      lobbyMessageRefreshBusy = false;
    }
  }

  let lastGuestPresenceAt = 0;
  let lastProfilePresenceAt = 0;
  let lastPresenceResumeAt = 0;
  let initializedLobbyRatingUserId = null;
  let profilePresencePromise = null;
  let profilePresenceStartedAt = 0;
  function presenceHash(value) {
    const text = String(value || '');
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }
  async function upsertGuestPresenceRow(user, id) {
    if (!user || !window.NarduSupabase?.configured?.()) return false;
    const client = await window.NarduSupabase.client();
    const nowIso = new Date().toISOString();
    const guestRow = {
      id: String(id || user.id || '').slice(0, 80),
      name: String(user.name || user.nickname || guestName()).slice(0, 32),
      last_seen_at: nowIso,
      updated_at: nowIso,
    };
    const { error: insertError } = await client
      .from('guest_presence')
      .insert(guestRow);
    if (insertError) {
      if (insertError.code !== '23505') throw insertError;
      // The insert may have been suspended in a backgrounded mobile tab. Use
      // the time of the actual retry so an older request cannot overwrite a
      // newer foreground heartbeat with its stale creation timestamp.
      const updateIso = new Date().toISOString();
      const { error: updateError } = await client
        .from('guest_presence')
        .update({
          name: guestRow.name,
          last_seen_at: updateIso,
          updated_at: updateIso,
        })
        .eq('id', guestRow.id);
      if (updateError) throw updateError;
    }
    return true;
  }
  async function touchLocalPresenceAlias(user) {
    const key = presenceHash(user?.id || user?.email || user?.nickname || user?.name || 'local');
    return upsertGuestPresenceRow(user, `guest:local:${key}`);
  }
  async function updateProfilePresenceRow(client, userId) {
    const writtenAt = new Date().toISOString();
    const result = await client
      .from('profiles')
      .update({ last_seen_at: writtenAt })
      .or(`last_seen_at.is.null,last_seen_at.lt.${writtenAt}`)
      .eq('id', userId);
    return result.error || null;
  }
  async function profilePresenceAuth(client) {
    try {
      if (typeof client.auth.getSession === 'function') {
        const { error: sessionError } = await client.auth.getSession();
        if (sessionError && !isAuthSessionError(sessionError)) {
          return { data: null, error: sessionError };
        }
      }
      let result = await client.auth.getUser();
      const missingUser = !result?.error && !result?.data?.user?.id;
      if ((missingUser || isAuthSessionError(result?.error)) && typeof client.auth.refreshSession === 'function') {
        const refresh = await client.auth.refreshSession();
        if (!refresh?.error && refresh?.data?.session?.user?.id) {
          result = await client.auth.getUser();
        } else if (refresh?.error) {
          return { data: null, error: refresh.error };
        }
      }
      return result || { data: null, error: new Error('Authentication session is unavailable') };
    } catch (error) {
      return { data: null, error };
    }
  }
  let profileRatingRefresh = null;
  function refreshProfileRating() {
    const user = getUser();
    if (!user?.id || user.guest || !window.NarduSupabase?.configured?.()) return Promise.resolve(false);
    if (profileRatingRefresh?.id === user.id) return profileRatingRefresh.promise;

    const refresh = { id: user.id, promise: null };
    profileRatingRefresh = refresh;
    refresh.promise = (async () => {
      const client = await window.NarduSupabase.client();
      const { data: session, error: authError } = await profilePresenceAuth(client);
      if (authError || session?.user?.id !== user.id || getUser()?.id !== user.id) return false;
      const { data, error } = await client
        .from('profiles')
        .select('id,rating,tier,rating_eligible')
        .eq('id', user.id)
        .maybeSingle();
      const current = getUser();
      if (error || data?.id !== user.id || current?.id !== user.id || current.guest
        || current.rating !== user.rating || current.tier !== user.tier
        || current.ratingEligible !== user.ratingEligible) return false;

      const ratingEligible = data.rating_eligible !== false;
      if (ratingEligible && (!Number.isInteger(data.rating) || data.rating <= 0)) return false;
      const rating = ratingEligible ? data.rating : null;
      const tier = ratingEligible ? data.tier || ratingTierFor(rating) : '';
      if (rating !== current.rating || tier !== current.tier || ratingEligible !== current.ratingEligible) {
        persistStoredUser({ ...current, rating, tier, ratingEligible });
      }
      // A restored lobby document may still show the rating it rendered before navigation.
      paintUser();
      return true;
    })().catch(() => false).finally(() => {
      if (profileRatingRefresh === refresh) profileRatingRefresh = null;
    });
    return refresh.promise;
  }

  async function touchGuestPresence({ force = false } = {}) {
    const user = getUser();
    if (!user?.guest || !window.NarduSupabase?.configured?.()) return false;
    const nowMs = Date.now();
    if (!force && nowMs - lastGuestPresenceAt < GUEST_PRESENCE_MS) return true;
    lastGuestPresenceAt = nowMs;
    try {
      await upsertGuestPresenceRow(user, user.id || '');
      return true;
    } catch (error) {
      lastGuestPresenceAt = 0;
      console.warn('Could not update guest presence', error.message || error);
      return false;
    }
  }
  async function touchLobbyPresence(client) {
    if (typeof client.rpc !== 'function') return null;
    const { data, error } = await client.rpc('touch_lobby_presence');
    if (error?.code === 'PGRST202') return null;
    if (error) throw error;
    return data === true;
  }

  function touchProfilePresence({ force = false } = {}) {
    const user = getUser();
    if (!user || user.guest || !window.NarduSupabase?.configured?.()) return false;
    const nowMs = Date.now();
    if (profilePresencePromise && nowMs - profilePresenceStartedAt < PROFILE_PRESENCE_REFRESH_AFTER_MS) {
      return profilePresencePromise;
    }
    if (profilePresencePromise) profilePresencePromise = null;
    if (!force && nowMs - lastProfilePresenceAt < GUEST_PRESENCE_MS) return true;
    lastProfilePresenceAt = nowMs;
    profilePresenceStartedAt = nowMs;
    const attempt = (async () => {
      try {
        const client = await window.NarduSupabase.client();
        let updated = null;
        if (typeof client.rpc === 'function' && typeof client.auth.getSession === 'function') {
          const { data, error } = await client.auth.getSession();
          if (!error && data?.session?.user?.id === user.id && getUser()?.id === user.id) {
            updated = await touchLobbyPresence(client);
          }
        }
        if (updated === false) return false;
        let authenticatedId = user.id;
        if (updated === null) {
          const { data, error: authError } = await profilePresenceAuth(client);
          authenticatedId = data?.user?.id;
          if (authError || !authenticatedId) {
            await touchLocalPresenceAlias(user);
            return false;
          }
          const updateError = await updateProfilePresenceRow(client, authenticatedId);
          if (updateError) {
            await touchLocalPresenceAlias(user);
            throw updateError;
          }
        }
        if (user.id === authenticatedId && getUser()?.id === user.id
          && initializedLobbyRatingUserId !== user.id && typeof client.rpc === 'function') {
          try {
            await writeLobbyRatingVisibility(client, shouldShowRatingToOthers(), true);
            initializedLobbyRatingUserId = user.id;
          } catch (error) {
            if (error?.code !== 'PGRST202') {
              console.warn('Could not initialize lobby rating visibility', error?.message || error);
            }
          }
        }
        return true;
      } catch (error) {
        lastProfilePresenceAt = 0;
        console.warn('Could not update profile presence', error.message || error);
        return false;
      }
    })();
    let timeoutId = null;
    const timeout = typeof setTimeout === 'function'
      ? new Promise(resolve => {
          timeoutId = setTimeout(() => resolve(false), PROFILE_PRESENCE_ATTEMPT_TIMEOUT_MS);
        })
      : null;
    let pending;
    pending = Promise.race(timeout ? [attempt, timeout] : [attempt])
      .then(updated => {
        if (updated === false) lastProfilePresenceAt = 0;
        return updated;
      })
      .finally(() => {
        if (timeoutId) clearTimeout(timeoutId);
        if (profilePresencePromise === pending) {
          profilePresencePromise = null;
          profilePresenceStartedAt = 0;
        }
      });
    profilePresencePromise = pending;
    return pending;
  }
  function touchPresence(options = {}) {
    const user = getUser();
    if (user?.guest) return touchGuestPresence(options);
    return touchProfilePresence(options);
  }

  function resumePresence(event) {
    if (document.visibilityState === 'hidden') {
      profilePresencePromise = null;
      profilePresenceStartedAt = 0;
      lastPresenceResumeAt = 0;
      return;
    }
    const now = Date.now();
    if (now - lastPresenceResumeAt < PRESENCE_RESUME_DEBOUNCE_MS) return;
    lastPresenceResumeAt = now;
    if (event?.type === 'pageshow' || event?.type === 'online' || event?.type === 'visibilitychange') {
      profilePresencePromise = null;
      profilePresenceStartedAt = 0;
    }
    Promise.resolve(touchPresence({ force: true }))
      .then(updated => {
        if (updated === false) lastPresenceResumeAt = 0;
      })
      .catch(error => {
        lastPresenceResumeAt = 0;
        console.warn('Could not resume presence', error?.message || error);
      });
  }

  /* ── SOUND TOGGLE (visual only) ── */
  function currentSound() { return localStorage.getItem(SOUND_KEY) !== '0'; }
  function setSound(on) {
    safeStorageSet(SOUND_KEY, on ? '1' : '0');
    if (on) {
      const vol = parseInt(localStorage.getItem('narduh-vol') || '70', 10);
      if (!Number.isFinite(vol) || vol <= 0) safeStorageSet('narduh-vol', '70');
      window.NarduSound?.prime?.();
      window.NarduSound?.click?.();
    }
    paintSound();
  }
  function paintSound() {
    const on = currentSound();
    document.querySelectorAll('[data-sound-toggle]').forEach(b => {
      b.classList.toggle('off', !on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.title = on ? t('sound_on') : t('sound_off');
      b.setAttribute('aria-label', t('sound'));
    });
  }

  function wirePasswordToggles() {
    document.querySelectorAll('[data-password-toggle]').forEach(button => {
      if (button.dataset.bound === '1') return;
      button.dataset.bound = '1';
      button.addEventListener('click', () => {
        const input = button.closest('.password-field')?.querySelector('input');
        if (!input) return;
        const visible = input.type === 'password';
        input.type = visible ? 'text' : 'password';
        button.setAttribute('aria-pressed', String(visible));
        const label = visible ? 'hide_password' : 'show_password';
        button.dataset.i18nAria = label;
        button.dataset.i18nTitle = label;
        button.setAttribute('aria-label', t(label));
        button.title = t(label);
        input.focus();
      });
    });
  }

  /* ── WIRE-UP ── */
  function wire() {
    document.querySelectorAll('[data-theme-set]').forEach(b => {
      b.addEventListener('click', () => applyTheme(b.dataset.themeSet));
    });
    document.querySelectorAll('[data-lang-set]').forEach(b => {
      b.addEventListener('click', () => applyLang(b.dataset.langSet));
    });
    document.querySelectorAll('[data-accent-set]').forEach(b => {
      b.addEventListener('click', () => applyAccent(b.dataset.accentSet));
    });
    document.querySelectorAll('[data-board-style-set]').forEach(b => {
      b.addEventListener('click', () => applyBoardStyle(b.dataset.boardStyleSet));
    });
    document.querySelectorAll('[data-checker-style-set]').forEach(button => {
      button.addEventListener('click', () => applyCheckerStyle(button.dataset.checkerSide, button.dataset.checkerStyleSet));
    });
    document.querySelectorAll('[data-sound-toggle]').forEach(b => {
      b.addEventListener('click', () => setSound(!currentSound()));
    });
    document.querySelectorAll('[data-go]').forEach(b => {
      b.addEventListener('click', () => location.href = b.dataset.go);
    });
    document.querySelectorAll('[data-logout]').forEach(b => {
      b.addEventListener('click', () => logout());
    });
    document.addEventListener('keydown', (e) => {
      if (e.target.matches('input, textarea')) return;
      if (e.key === 't' || e.key === 'T') {
        applyTheme(currentTheme() === 'day' ? 'night' : 'day');
      }
    });
    applyAccent(currentAccent());
    applyBoardStyle(currentBoardStyle());
    applyCheckerStyle('white', currentCheckerStyle('white'));
    applyCheckerStyle('dark', currentCheckerStyle('dark'));
    applyLang(currentLang());
    // The monitor owns its session. Do not start a player's presence loop
    // when an admin opens a read-only replay inside the dashboard.
    if (window.frameElement?.monitorGame) return;
    refreshLobbyMessageIndicator();
    if (document.querySelector('[data-message-notification]')) {
      window.addEventListener('storage', event => {
        if ((event.key === USER_KEY || event.key === null) && !isRegisteredUser()) paintLobbyMessageIndicator(0);
      });
      if (isRegisteredUser()) setInterval(refreshLobbyMessageIndicator, 5000);
      window.addEventListener('focus', refreshLobbyMessageIndicator);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refreshLobbyMessageIndicator();
      });
    }
    resumePresence();
    setInterval(() => touchPresence(), GUEST_PRESENCE_MS);
    window.addEventListener('focus', resumePresence);
    window.addEventListener('pageshow', resumePresence);
    window.addEventListener('online', resumePresence);
    window.addEventListener('pagehide', () => {
      // A fetch suspended with an iOS BFCache page may never settle. Allow the
      // restored page to start a fresh canonical heartbeat; the old attempt's
      // identity check prevents it from clearing a newer in-flight request.
      profilePresencePromise = null;
      profilePresenceStartedAt = 0;
      lastPresenceResumeAt = 0;
    });
    document.addEventListener('visibilitychange', resumePresence);
    paintSound();
    wirePasswordToggles();
    if (!window.NARDU_ENTRY_BLOCKED) {
      document.documentElement.classList?.remove?.('auth-pending');
    }
  }

  window.NarduApp = {
    applyTheme, currentTheme,
    applyAccent, currentAccent,
    applyBoardStyle, currentBoardStyle,
    applyCheckerStyle, currentCheckerStyle,
    getTurnConfirmation, setTurnConfirmation, watchTurnConfirmation,
    notifyGameResultSaved, onGameResultSaved,
    applyLang, currentLang, dicts,
    getUser, setUser, beginGuestSession, logout, requireAuth, requireGuest,
    ratingTierFor, isRegisteredUser, isRatedUser, assignProfileRating, tierLabel, formatRating,
    botDisplayName, formatMatchTarget, formatMatchClock, gameEndReason, gameResultSummary,
    shouldShowRatingToOthers, publicRating, syncLobbyRatingVisibility,
    createGuestUser, createGuestCredential, readGuestCredential, guestRequestHeaders, clearGuestCredential,
    compactStoredUser, touchGuestPresence, touchProfilePresence, touchPresence, refreshProfileRating,
    safeStorageSet, persistBotGameConfig, pruneBotGameConfigs,
    paintUser, currentSound, setSound, paintSound,
    refreshLobbyMessageIndicator,
    wirePasswordToggles, t, translateServerMessage,
    isAuthSessionError, redirectForAuthError, reauthContext, clearReauthContext,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
