const app = document.querySelector("#admin-app");
const THEME_KEY = "narduh-theme";
const LANG_KEY = "narduh-lang";
const WATCH_KEY = "narduh_admin_watch";
const TAB_KEY = "narduh_admin_tab";
const ROOM_ARCHIVE_RETENTION_HOURS = 96;
const SUPABASE_ROOM_BASE_SELECT = "id,code,variant,access,status,host_user_id,guest_user_id,host_name,guest_name,host_rating,guest_rating,host_registered,guest_registered,game_state,game_version,presence,left_players,created_at,joined_at,updated_at,archived_at,closed_reason";
const SUPABASE_ROOM_LIST_BASE_SELECT = "id,code,variant,access,status,host_user_id,guest_user_id,host_name,guest_name,host_rating,guest_rating,host_registered,guest_registered,game_version,presence,left_players,created_at,joined_at,updated_at,archived_at,closed_reason";
const SUPABASE_ROOM_LIST_SELECT = `${SUPABASE_ROOM_LIST_BASE_SELECT},room_game_archives(id,room_code,result_key,winner,result_type,borne_off,history_count,completed_at),bot_training_games(id,room_code,winner,result_type,bot_color,decision_count,completed_at)`;
const SUPABASE_ROOM_MONITOR_SELECT = `${SUPABASE_ROOM_BASE_SELECT},room_game_archives(id,room_code,variant,host_name,guest_name,result_key,winner,result_type,borne_off,history_count,final_state,completed_at),bot_training_games(id,room_code,winner,result_type,bot_color,decision_count,final_state,completed_at)`;
const SUPABASE_ROOM_DETAIL_SELECT = `${SUPABASE_ROOM_MONITOR_SELECT},room_messages(id,sender_user_id,sender_name,color,kind,text,audio_data,mime_type,duration,created_at)`;
let adminScrollInteractionUntil = 0;
let autoRefreshInFlight = false;
const roomRollStatsCache = new Map();

const state = {
  admin: null,
  backend: "server",
  readonlyAdmin: false,
  configured: true,
  retentionHours: ROOM_ARCHIVE_RETENTION_HOURS,
  adminTab: localStorage.getItem(TAB_KEY) || "rooms",
  adminPasswordOpen: false,
  adminLoginPending: false,
  adminLoginEmail: "",
  active: [],
  archive: [],
  users: [],
  usersError: "",
  archiveCleanupWarning: "",
  trainingLibrary: null,
  trainingLibraryRequest: null,
  learningEffects: undefined,
  pairedReport: undefined,
  selectedMessagePlayerId: "",
  adminMessages: [],
  unreadAdminMessagesByPlayer: {},
  messageLoading: false,
  adminMessageSending: false,
  adminBroadcastSending: false,
  adminMessageDrafts: {
    direct: { subject: "", message: "" },
    broadcast: { minRating: "", maxRating: "", subject: "", message: "" },
  },
  audit: [],
  detail: null,
  detailKey: "",
  watch: JSON.parse(localStorage.getItem(WATCH_KEY) || "[]"),
  notice: "",
  theme: localStorage.getItem(THEME_KEY) || "night",
  lang: localStorage.getItem(LANG_KEY) || "ru",
};

const adminDict = {
  ru: {
    title: "Админ · Нарды Онлайн",
    day: "День",
    night: "Ночь",
    admin_panel: "Админ-панель",
    monitoring: "Мониторинг комнат",
    players: "Игроки",
    messages: "Сообщения",
    direct_message: "Личный диалог",
    broadcast: "Массовая рассылка",
    choose_player: "Выберите игрока",
    write_message: "Написать",
    message_subject: "Тема",
    message_text: "Текст сообщения",
    send: "Отправить",
    rating_from: "Рейтинг от",
    rating_to: "Рейтинг до",
    recipients: "Получателей",
    send_broadcast: "Отправить рассылку",
    no_admin_messages: "Сообщений пока нет.",
    new_messages: "Новые сообщения",
    new_messages_count: "Новых сообщений: {count}",
    rooms: "Комнаты",
    change_password: "Сменить пароль",
    refresh: "Обновить",
    logout: "Выйти",
    login_eyebrow: "Администрирование",
    login_title: "Вход в панель",
    login_supabase_desc: "Войдите аккаунтом администратора Timeweb, чтобы открыть мониторинг комнат и управление игроками.",
    login_server_desc: "Введите пароль администратора, чтобы открыть мониторинг комнат и управление игроками.",
    admin_email: "Email администратора",
    password: "Пароль",
    sign_in: "Войти",
    signing_in: "Входим…",
    err_admin_credentials: "Неверный email или пароль администратора.",
    err_admin_timeout: "Сервер авторизации Timeweb не ответил вовремя. Проверьте соединение и повторите вход.",
    err_admin_network: "Не удалось связаться с сервером авторизации Timeweb. Проверьте соединение или VPN и повторите вход.",
    err_admin_email_confirmation: "Email администратора не подтверждён. Подтвердите адрес через письмо или обратитесь к владельцу портала.",
    err_admin_rate_limit: "Слишком много попыток входа. Подождите немного и повторите.",
    err_admin_access: "Этот аккаунт не входит в список администраторов.",
    err_admin_auth: "Не удалось войти в админ-панель. Повторите попытку.",
    archive_cleanup_unavailable: "Автоматическая очистка архива временно недоступна.",
    room_monitor: "Экран монитора",
    room_detail: "Просмотр комнаты",
    room_archive: "Архив комнат",
    archive: "Архив",
    no_watched_rooms: "Выберите комнаты кнопкой “На монитор”.",
    no_active_rooms: "Архив комнат пуст.",
    no_archive: "Архив пока пуст.",
    players_seen: "Игроки, замеченные сервером",
    nickname: "Никнейм",
    first_login: "Первый вход",
    games_played: "Сыгранные партии",
    wins: "Победы",
    rating: "Рейтинг",
    status: "Статус",
    actions: "Действия",
    online: "В сети",
    offline: "Не в сети",
    readonly: "только просмотр",
    unavailable_actions: "Действия недоступны",
    set_password: "Сменить",
    guest_profile: "Гость",
    ban: "Забанить",
    unban: "Разбанить",
    delete: "Удалить",
    delete_room: "Удалить",
    delete_room_confirm: "Удалить комнату {code} безвозвратно?",
    room_deleted: "Комната {code} удалена.",
    open: "Открыть",
    watch: "На монитор",
    review_game: "Разобрать",
    review_pending: "Разбор доступен для новых завершённых партий с историей ходов",
    review_changed: "Партия изменилась или её история недоступна. Обновите монитор.",
    unwatch: "Убрать",
    source: "Источник",
    active_source: "Активная",
    room_unavailable: "Недоступна",
    room_missing: "Комната исчезла из активного списка и архива.",
    room_code: "Комната",
    variant: "Вид нард",
    long_variant: "Длинные нарды",
    short_variant: "Короткие нарды",
    waiting: "Ожидает",
    joined: "Игра",
    playing: "Игра",
    paused: "Пауза",
    finished: "Завершена",
    abandoned: "Покинута",
    closed: "Закрыта",
    over: "Завершена",
    white: "белые",
    dark: "тёмные",
    no_players: "Нет игроков",
    borne_off: "Снято",
    doubles: "Дубли",
    roll_stats_unavailable: "Нет данных о бросках",
    updated: "Обновлена",
    last_roll: "Последний бросок",
    winner: "Победитель",
    result: "Результат",
    normal_result: "Обычная победа",
    bot: "Бот", neural_bot: "Бот-нейро",
    mars: "Марс",
    koks: "Кокс",
    latest_completed_game: "Последняя завершённая партия",
    current_match_log: "Текущая партия",
    close_reason: "Причина закрытия",
    close_room: "Закрыть",
    match_log: "Ход партии",
    copy_game: "Скопировать партию",
    copy_hash: "Скопировать хэш",
    copy_full_hash: "Скопировать полный SHA-256",
    copy_row: "Строку",
    chat: "Чат",
    no_history: "Истории пока нет.",
    no_chat: "Сообщений пока нет.",
    voice_message: "Голосовое сообщение",
    audio_attached: "аудио",
    open_room_prompt: "Откройте комнату, чтобы увидеть историю, чат и состояние партии.",
    admin_closed: "Комната закрыта админом",
    network_loss: "Потеря связи",
    cube_offer: "предлагает удвоение", cube_take: "принимает куб", cube_drop: "отказывается от куба",
    resigned: "сдались",
    left_game: "покинули игру",
    opening_roll: "Стартовый бросок",
    opening_move: "первый ход",
    roll_action: "бросок",
    pass_action: "нет доступного хода",
    die: "кубик",
    time: "Время",
    rerolls: "Перебросов",
    game: "Партия",
    type: "Тип",
    created: "Создана",
    rolls: "Броски",
    messages_empty: "Сообщений нет.",
    password_set_by_admin: "Задан админом",
    local_profile: "Локальный профиль",
    no_password: "Нет пароля",
    host: "Хост",
    ban_history_appears: "История появится после следующего изменения статуса.",
    no_ban_history: "Истории бана нет.",
    ban_reason: "Причина бана",
    current_password: "Текущий пароль",
    new_password: "Новый пароль",
    repeat_password: "Повторите новый пароль",
    save_password: "Сохранить пароль",
    close: "Закрыть",
    closed_archive_unavailable: "Архив закрытых комнат на GitHub Pages недоступен без server-side admin function.",
    users_unavailable: "Список игроков недоступен",
    no_players_yet: "Игроков пока нет.",
    readonly_admin_mode: "GitHub Pages · Timeweb мониторинг",
  },
  en: {
    title: "Admin · Online Backgammon",
    day: "Day",
    night: "Night",
    admin_panel: "Admin panel",
    monitoring: "Room monitoring",
    players: "Players",
    messages: "Messages",
    direct_message: "Direct conversation",
    broadcast: "Broadcast",
    choose_player: "Choose a player",
    write_message: "Message",
    message_subject: "Subject",
    message_text: "Message text",
    send: "Send",
    rating_from: "Rating from",
    rating_to: "Rating to",
    recipients: "Recipients",
    send_broadcast: "Send broadcast",
    no_admin_messages: "No messages yet.",
    new_messages: "New messages",
    new_messages_count: "New messages: {count}",
    rooms: "Rooms",
    change_password: "Change password",
    refresh: "Refresh",
    logout: "Log out",
    login_eyebrow: "Administration",
    login_title: "Panel login",
    login_supabase_desc: "Sign in with the Timeweb admin account to monitor rooms and manage players.",
    login_server_desc: "Enter the admin password to monitor rooms and manage players.",
    admin_email: "Admin email",
    password: "Password",
    sign_in: "Sign in",
    signing_in: "Signing in…",
    err_admin_credentials: "Invalid administrator email or password.",
    err_admin_timeout: "The Timeweb authentication server did not respond in time. Check your connection and try again.",
    err_admin_network: "Could not reach the Timeweb authentication server. Check your connection or VPN and try again.",
    err_admin_email_confirmation: "The administrator email is not confirmed. Confirm it using the email or contact the portal owner.",
    err_admin_rate_limit: "Too many sign-in attempts. Please wait and try again.",
    err_admin_access: "This account is not on the administrator list.",
    err_admin_auth: "Could not sign in to the admin panel. Please try again.",
    archive_cleanup_unavailable: "Automatic archive cleanup is temporarily unavailable.",
    room_monitor: "Monitor screen",
    room_detail: "Room preview",
    room_archive: "Room archive",
    archive: "Archive",
    no_watched_rooms: "Choose rooms with the “Monitor” button.",
    no_active_rooms: "Room archive is empty.",
    no_archive: "Archive is empty.",
    players_seen: "Players seen by the server",
    nickname: "Nickname",
    first_login: "First login",
    games_played: "Games played",
    wins: "Wins",
    rating: "Rating",
    status: "Status",
    actions: "Actions",
    online: "Online",
    offline: "Offline",
    readonly: "view only",
    unavailable_actions: "Actions unavailable",
    set_password: "Change",
    guest_profile: "Guest",
    ban: "Ban",
    unban: "Unban",
    delete: "Delete",
    delete_room: "Delete",
    delete_room_confirm: "Delete room {code} permanently?",
    room_deleted: "Room {code} deleted.",
    open: "Open",
    watch: "Monitor",
    review_game: "Review",
    review_pending: "Review is available for newly finished games with a move history",
    review_changed: "The result has changed or its history is unavailable. Refresh the monitor.",
    unwatch: "Remove",
    source: "Source",
    active_source: "Active",
    room_unavailable: "Unavailable",
    room_missing: "The room disappeared from active rooms and archive.",
    room_code: "Room",
    variant: "Backgammon type",
    long_variant: "Long backgammon",
    short_variant: "Short backgammon",
    waiting: "Waiting",
    joined: "Game",
    playing: "Game",
    paused: "Paused",
    finished: "Finished",
    abandoned: "Abandoned",
    closed: "Closed",
    over: "Finished",
    white: "white",
    dark: "dark",
    no_players: "No players",
    borne_off: "Borne off",
    doubles: "Doubles",
    roll_stats_unavailable: "Roll data unavailable",
    updated: "Updated",
    last_roll: "Last roll",
    winner: "Winner",
    result: "Result",
    normal_result: "Normal win",
    bot: "Bot", neural_bot: "Neural bot",
    mars: "Mars",
    koks: "Koks",
    latest_completed_game: "Latest completed game",
    current_match_log: "Current game",
    close_reason: "Close reason",
    close_room: "Close room",
    match_log: "Match log",
    copy_game: "Copy game",
    copy_hash: "Copy hash",
    copy_full_hash: "Copy full SHA-256",
    copy_row: "Row",
    chat: "Chat",
    no_history: "No history yet.",
    no_chat: "No messages yet.",
    voice_message: "Voice message",
    audio_attached: "audio",
    open_room_prompt: "Open a room to see history, chat, and game state.",
    admin_closed: "Room closed by admin",
    network_loss: "Connection lost",
    cube_offer: "offers a double", cube_take: "accepts the cube", cube_drop: "drops the cube",
    resigned: "resigned",
    left_game: "left the game",
    opening_roll: "Opening roll",
    opening_move: "opening move",
    roll_action: "roll",
    pass_action: "no legal move",
    die: "die",
    time: "Time",
    rerolls: "Rerolls",
    game: "Game",
    type: "Type",
    created: "Created",
    rolls: "Rolls",
    messages_empty: "No messages.",
    password_set_by_admin: "Set by admin",
    local_profile: "Local profile",
    no_password: "No password",
    host: "Host",
    ban_history_appears: "History will appear after the next status change.",
    no_ban_history: "No ban history.",
    ban_reason: "Ban reason",
    current_password: "Current password",
    new_password: "New password",
    repeat_password: "Repeat new password",
    save_password: "Save password",
    close: "Close",
    closed_archive_unavailable: "Closed-room archive on GitHub Pages needs a server-side admin function.",
    users_unavailable: "Player list unavailable",
    no_players_yet: "No players yet.",
    readonly_admin_mode: "GitHub Pages · Timeweb monitoring",
  },
};

function t(key) {
  return adminDict[state.lang]?.[key] || adminDict.ru[key] || key;
}

function tf(key, params = {}) {
  return Object.entries(params).reduce((text, [name, value]) => (
    text.replaceAll(`{${name}}`, String(value ?? ""))
  ), t(key));
}

function applyAdminTheme(theme) {
  const nextTheme = theme === "day" ? "day" : "night";
  state.theme = nextTheme;
  document.documentElement.setAttribute("data-theme", nextTheme);
  localStorage.setItem(THEME_KEY, nextTheme);
}

function applyAdminLang(lang) {
  const nextLang = lang === "en" ? "en" : "ru";
  state.lang = nextLang;
  document.documentElement.lang = nextLang;
  document.title = t("title");
  localStorage.setItem(LANG_KEY, nextLang);
}

applyAdminTheme(state.theme);
applyAdminLang(state.lang);

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || "GET",
    headers: { "content-type": "application/json" },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Ошибка админ-панели.");
  return data;
}

function supabaseAdminMode() {
  return Boolean(window.NarduSupabase?.configured?.());
}

function adminEmails() {
  const raw = window.NarduSupabase?.config?.().adminEmails || window.NARDU_ENV?.adminEmails || "";
  return new Set(String(raw).split(",").map(item => item.trim().toLowerCase()).filter(Boolean));
}

function adminEmailsText() {
  return [...adminEmails()].join(", ");
}

function isAllowedSupabaseAdmin(user) {
  const allowed = adminEmails();
  return Boolean(user?.email && allowed.has(String(user.email).toLowerCase()));
}

function isAllowedSupabaseAdminEmail(email) {
  return adminEmails().has(String(email || "").trim().toLowerCase());
}

function supabaseAdminActionsEnabled() {
  return state.backend === "supabase" && Boolean(state.admin?.email || state.admin?.login);
}

function isInvalidSupabaseCredentials(error) {
  return error?.code === "invalid_credentials"
    || /invalid (?:login )?credentials/i.test(String(error?.message || ""));
}

function adminAuthErrorMessage(error) {
  const message = String(error?.message || error || "");
  if (isInvalidSupabaseCredentials(error)) {
    return t("err_admin_credentials");
  }
  if (error?.name === "TimeoutError" || /timeout|timed out/i.test(message)) {
    return t("err_admin_timeout");
  }
  if (/failed to fetch|fetch failed|network(?:error| request failed)|load failed|could not reach/i.test(message)) {
    return t("err_admin_network");
  }
  if (/email not confirmed/i.test(message)) {
    return t("err_admin_email_confirmation");
  }
  if (error?.status === 429 || /rate limit|too many requests/i.test(message)) {
    return t("err_admin_rate_limit");
  }
  if (/supabase/i.test(message)) return t("err_admin_auth");
  return message || t("err_admin_auth");
}

async function supabaseClient() {
  if (!window.NarduSupabase?.client) throw new Error("Модуль подключения к серверу Timeweb недоступен.");
  return window.NarduSupabase.client();
}

function setSupabaseAdmin(user) {
  state.admin = { login: user.email, email: user.email, id: user.id };
  state.backend = "supabase";
  state.readonlyAdmin = true;
  state.configured = true;
  state.retentionHours = 0;
}

async function signInTimewebAdmin(client, email, password) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  if (!isAllowedSupabaseAdminEmail(normalizedEmail)) {
    throw new Error(t("err_admin_access"));
  }

  const { data, error } = await client.auth.signInWithPassword({ email: normalizedEmail, password });
  if (error) throw new Error(adminAuthErrorMessage(error));
  if (!data?.user) throw new Error(t("err_admin_auth"));
  return data.user;
}

async function submitAdminLogin(form, data) {
  if (state.adminLoginPending) return;
  state.adminLoginPending = true;
  state.adminLoginEmail = String(data["admin-login-email"] || data.email || "").trim();
  const button = form.querySelector('button[type="submit"]');
  if (button) { button.disabled = true; button.textContent = t("signing_in"); }
  try {
    if (supabaseAdminMode()) {
      const password = String(data.password || "");
      if (!state.adminLoginEmail || !password) throw new Error("Введите email и пароль администратора.");
      const client = await supabaseClient();
      const user = await signInTimewebAdmin(client, state.adminLoginEmail, password);
      if (!isAllowedSupabaseAdmin(user)) {
        await client.auth.signOut();
        throw new Error(t("err_admin_access"));
      }
      setSupabaseAdmin(user);
    } else {
      const response = await api("/api/admin/login", { method: "POST", body: data });
      state.admin = response.admin;
    }
    state.notice = "";
    await refresh();
  } finally {
    state.adminLoginPending = false;
    if (button?.isConnected !== false && button) {
      button.disabled = false;
      button.textContent = t("sign_in");
    }
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function passwordToggleHtml() {
  return `
    <button class="password-toggle" type="button" data-action="toggle-password" aria-label="Показать пароль" aria-pressed="false" title="Показать пароль">
      <span class="password-toggle-eye" aria-hidden="true"></span>
    </button>`;
}

function adminPreferenceControls() {
  return `
    <div class="admin-prefs" aria-label="Настройки интерфейса">
      <div class="theme-switch admin-pref-switch" role="tablist" aria-label="Тема">
        <button type="button" data-admin-theme="day" class="${state.theme === "day" ? "active" : ""}">${t("day")}</button>
        <button type="button" data-admin-theme="night" class="${state.theme === "night" ? "active" : ""}">${t("night")}</button>
      </div>
      <div class="theme-switch lang-switch admin-pref-switch" role="tablist" aria-label="Language">
        <button type="button" data-admin-lang="ru" class="${state.lang === "ru" ? "active" : ""}">RU</button>
        <button type="button" data-admin-lang="en" class="${state.lang === "en" ? "active" : ""}">EN</button>
      </div>
    </div>`;
}

async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.left = "-9999px";
  document.body.appendChild(field);
  field.select();
  document.execCommand("copy");
  field.remove();
}

function fmtTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString(state.lang === "en" ? "en-US" : "ru-RU", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
}

function fmtDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString(state.lang === "en" ? "en-US" : "ru-RU", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function roomKey(room) {
  return `${room.source}:${room.source === "archive" ? room.archiveId : room.id}`;
}

function allRooms() {
  return [...state.active, ...state.archive];
}

function archiveRetentionText() {
  if (state.backend === "supabase") return "Timeweb";
  return state.lang === "en" ? `${state.retentionHours} hours` : `${state.retentionHours} часов`;
}

function roomByKey(key) {
  return allRooms().find(room => roomKey(room) === key) || null;
}

function saveWatch() {
  state.watch = state.watch.filter((key, index, list) => list.indexOf(key) === index);
  localStorage.setItem(WATCH_KEY, JSON.stringify(state.watch));
}

function clearRoomDetail() {
  state.detail = null;
  state.detailKey = "";
}

function statusLabel(status) {
  return {
    waiting: t("waiting"),
    joined: t("joined"),
    playing: t("playing"),
    paused: t("paused"),
    finished: t("finished"),
    abandoned: t("abandoned"),
    closed: t("closed"),
    over: t("over"),
  }[status] || status || "-";
}

function variantLabel(variant) {
  return variant === "short" ? t("short_variant") : t("long_variant");
}

function variantBadgeHtml(room) {
  const variant = room?.variant === "short" ? "short" : "long";
  return `<span class="variant-badge ${variant}">${variantLabel(variant)}</span>`;
}

function colorLabel(color) {
  if (color === "white") return t("white");
  if (color === "dark") return t("dark");
  return color || "";
}

// Only the confirmed bot seat may receive a translated label. Preserve the
// raw names and game state so a language change never alters the archive.
function adminPlayerLabel(player) {
  if (!player?.bot || !player.name) return player?.name;
  if (/нейро|neural/i.test(player.name)) return t("neural_bot");
  if (/^(?:бот|bot|бот сложный|сложный бот|hard bot|bot hard)(?: 1500)?$/i.test(player.name.trim())) return t("bot");
  return player.name;
}

function playerLine(room) {
  const players = room.players || [];
  return players.map(player => `${adminPlayerLabel(player)} (${colorLabel(player.color)})`).join(" · ") || t("no_players");
}

function reasonText(reason) {
  const value = String(reason || "");
  return {
    finished: t("finished"),
    admin_closed: t("admin_closed"),
    abandoned: t("abandoned"),
    closed: t("closed"),
  }[value] || value;
}

function normalizedBorneOff(game = {}) {
  return window.NarduAdminRoomData.borneOff(game);
}

function borneOffText(room) {
  const off = room.borneOff || normalizedBorneOff(room);
  return `${off.white || 0}/${room.borneOffUnknown ? "?" : (off.dark || 0)}`;
}

function doubleText(room) {
  if (room.historyAvailable === false) return t("roll_stats_unavailable");
  const rate = room.rolls ? `${Math.round(room.doubleRate * 1000) / 10}%` : "0%";
  return `${room.doubles || 0}/${room.rolls || 0} (${rate})`;
}

function playerDoubleLines(room) {
  return ["white", "dark"].map(color => {
    const player = (room.players || []).find(item => item.color === color);
    const label = `${t("doubles")} — ${player?.name ? `${adminPlayerLabel(player)} (${colorLabel(color)})` : colorLabel(color)}`;
    const stats = room.byColor?.[color];
    const value = room.historyAvailable !== false && stats
      ? doubleText(stats) : t("roll_stats_unavailable");
    return { label, value };
  });
}

function playerDoubleRows(room, detail = false) {
  return playerDoubleLines(room).map(({ label, value }) => detail
    ? `<div class="detail-row player-doubles"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`
    : `<span class="player-doubles">${escapeHtml(label)}</span><span>${escapeHtml(value)}</span>`).join("");
}

function winnerText(summary) {
  if (!summary?.winner) return "-";
  const winner = adminPlayerLabel(summary.winnerPlayer) || summary.winnerName;
  return winner ? `${winner} (${colorLabel(summary.winner)})` : colorLabel(summary.winner);
}

function resultTypeText(summary) {
  if (!summary?.winner) return "-";
  if (summary.resultType === "mars") return t("mars");
  if (summary.resultType === "koks") return t("koks");
  if (summary.resultType === "unknown") return "-";
  return t("normal_result");
}

function isRecentActivity(value, maxAgeMs = 3 * 60 * 1000) {
  if (!value) return false;
  const time = new Date(value).getTime();
  return Number.isFinite(time) && Date.now() - time <= maxAgeMs;
}

function playerNameKey(value) {
  return String(value || "").trim().toLowerCase();
}

function userStatusText(user) {
  return user.online ? t("online") : t("offline");
}

function userStatusClass(user) {
  return user.online ? "online" : "offline";
}

function passwordStateText(user) {
  if (user.passwordState === "guest") return t("guest_profile");
  if (user.passwordState === "supabase") return "Timeweb Auth";
  if (user.passwordState === "set") return t("password_set_by_admin");
  if (user.passwordState === "client") return t("local_profile");
  return t("no_password");
}

function rollStats(game) {
  return window.NarduAdminRoomData.rollStats(game);
}

function supabasePlayersForRoom(room, game = {}, stats = {}, fallbackBotColor = null) {
  const players = [];
  const botPlayerColor = stats.playerColor || window.NarduAdminRoomData.botPlayerColor(game, fallbackBotColor);
  const hostColor = botPlayerColor === "dark" ? "dark" : "white";
  if (room.host_name) {
    players.push({
      id: room.host_user_id || `host:${room.id}`,
      name: room.host_name,
      color: hostColor,
      rating: room.host_registered ? room.host_rating : null,
      ratingEligible: Boolean(room.host_registered),
    });
  }
  if (room.guest_name) {
    players.push({
      id: room.guest_user_id || `guest:${room.id}`,
      name: room.guest_name,
      bot: Boolean(botPlayerColor || game.mode === "bot" || room.bot_training_games?.length),
      color: hostColor === "white" ? "dark" : "white",
      rating: room.guest_registered ? room.guest_rating : null,
      ratingEligible: Boolean(room.guest_registered),
    });
  }
  return players;
}

function latestSupabaseRoomEventAt(room) {
  const game = room.game_state || {};
  const dates = [
    room.updated_at,
    room.joined_at,
    room.archived_at,
    room.created_at,
    game.finishedAt,
    game.history?.[0]?.at,
  ].filter(Boolean);
  return dates.sort().at(-1) || room.updated_at || room.created_at;
}

function supabaseRoomMessages(room) {
  return (room.room_messages || room.chat_messages || []).map(message => ({
    id: message.id,
    author: message.sender_name || t("players"),
    color: message.color,
    text: message.kind === "voice" ? t("voice_message") : (message.text || ""),
    kind: message.kind || "text",
    audioData: message.audio_data || "",
    mimeType: message.mime_type || "",
    duration: Number(message.duration || 0),
    at: message.created_at,
  })).sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

async function loadRoomRollStats(client, rooms) {
  const versionKey = room => JSON.stringify([
    room.game_version ?? null,
    ...(room.room_game_archives || []).map(a => [a.id, a.result_key, a.completed_at, a.history_count, a.winner]).sort(),
    ...(room.bot_training_games || []).map(a => [a.id, a.completed_at, a.decision_count, a.winner, a.bot_color]).sort(),
  ]);
  const requested = new Map(rooms.filter(room => room.id).map(room => [room.id, versionKey(room)]));
  const byId = new Map();
  for (const [id, cached] of roomRollStatsCache) {
    if (!requested.has(id)) roomRollStatsCache.delete(id);
    else if (cached.version === requested.get(id)) byId.set(id, cached.stats);
  }
  const ids = [...requested.keys()].filter(id => !byId.has(id));
  // Only aggregate counts cross this boundary; list polling never loads the
  // complete histories or signed proofs of every archived room.
  for (let offset = 0; offset < ids.length; offset += 500) {
    try {
      const { data, error } = await client.rpc("admin_room_roll_stats", { p_room_ids: ids.slice(offset, offset + 500) });
      if (error || !Array.isArray(data)) continue;
      for (const stats of data) {
        if (!stats?.roomId || !requested.has(stats.roomId)) continue;
        byId.set(stats.roomId, stats);
        roomRollStatsCache.set(stats.roomId, { version: requested.get(stats.roomId), stats });
      }
    } catch {
      // Detail/monitor snapshots still provide their own counts. A missing
      // aggregate leaves collection values explicitly unavailable, never zero.
    }
  }
  return room => byId.has(room.id) ? { ...room, adminRollStats: byId.get(room.id) } : room;
}

function supabaseRoomReviews(room) {
  return window.NarduAdminRoomData.reviewGames(room, (game, archive) => supabasePlayersForRoom({
    host_name: archive?.host_name || room.host_name,
    guest_name: archive?.guest_name || room.guest_name,
  }, game, {}, archive?.bot_color));
}

function supabaseRoomSummary(room, options = {}) {
  const { game, liveGame, archive: latestArchive, archived } = window.NarduAdminRoomData.displayedGame(room);
  const reviews = options.reviews || supabaseRoomReviews(room);
  const chatMessages = supabaseRoomMessages(room);
  const stats = room.adminRollStats || rollStats(game);
  const players = supabasePlayersForRoom(room, game, stats, archived ? latestArchive?.bot_color : null);
  const winnerColor = game.winner || latestArchive?.winner || null;
  const winnerPlayer = winnerColor ? players.find(player => player.color === winnerColor) : null;
  const borneOff = normalizedBorneOff(game);
  const borneOffUnknown = Boolean(
    game.analysis?.resultRepair?.borneOffUnknown
    || room.closed_reason === "result_repaired"
  );
  const source = options.source || (room.status === "closed" ? "archive" : "active");
  return {
    id: room.id,
    archiveId: source === "archive" ? room.id : null,
    source,
    code: room.code,
    name: `${room.host_name || t("host")}${room.guest_name ? ` vs ${room.guest_name}` : ""}`,
    variant: room.variant,
    status: game.phase === "over" || game.winner ? "over" : room.status,
    privacy: room.access === "closed" ? "password" : "open",
    players,
    createdAt: room.created_at,
    updatedAt: latestSupabaseRoomEventAt(room),
    archivedAt: room.archived_at || null,
    adminCloseReason: room.closed_reason || null,
    winner: winnerColor,
    winnerName: winnerPlayer?.name || null,
    winnerPlayer: winnerPlayer || null,
    resultType: game.resultType || latestArchive?.result_type || null,
    borneOff,
    borneOffUnknown,
    historyCount: game.history?.length || latestArchive?.history_count || 0,
    finishedAt: game.finishedAt || null,
    reviewCount: reviews.length,
    lastReviewKey: reviews.at(-1)?.resultKey || "",
    latestCompletedAt: latestArchive?.completed_at || null,
    displaysCompletedGame: archived,
    chatCount: chatMessages.length || game.chat?.length || 0,
    ...stats,
  };
}

function supabaseRoomDetail(room, review = false) {
  const reviews = review ? supabaseRoomReviews(room) : undefined;
  const summary = supabaseRoomSummary(room, { reviews });
  const selected = window.NarduAdminRoomData.displayedGame(room);
  const liveGame = { ...selected.liveGame };
  liveGame.history = Array.isArray(liveGame.history) ? liveGame.history : [];
  const useArchivedGame = Boolean(selected.archived && selected.archive?.final_state);
  const game = useArchivedGame ? { ...selected.game } : { ...liveGame };
  game.history = Array.isArray(game.history) ? game.history : [];
  const chatMessages = supabaseRoomMessages(room);
  game.chat = chatMessages.length ? chatMessages : (Array.isArray(game.chat) ? game.chat : []);
  game.off = normalizedBorneOff(game);
  game.borneOff = game.off;
  return {
    summary,
    reviews,
    session: {
      id: room.id,
      code: room.code,
      name: summary.name,
      variant: room.variant,
      status: summary.status,
      privacy: summary.privacy,
      players: summary.players,
      createdAt: room.created_at,
      updatedAt: summary.updatedAt,
      joinedAt: room.joined_at || null,
      closedByAdmin: null,
      game,
      liveGame: useArchivedGame ? liveGame : null,
      gameView: useArchivedGame ? "archive" : "live",
    },
  };
}

function banHistoryText(item) {
  const action = item.action === "unban" ? t("unban") : t("ban");
  const by = item.by ? ` · ${escapeHtml(item.by)}` : "";
  const reason = item.reason ? `<span class="ban-reason-text">${escapeHtml(item.reason)}</span>` : "";
  return `
    <li>
      <span>${action}${by} · ${fmtTime(item.at)}</span>
      ${reason}
    </li>`;
}

function banPopoverHtml(user) {
  const history = Array.isArray(user.banHistory) ? [...user.banHistory].reverse() : [];
  const currentReason = user.banReason ? `<p>${escapeHtml(user.banReason)}</p>` : "";
  const historyHtml = history.length
    ? `<ul>${history.map(banHistoryText).join("")}</ul>`
    : `<p class="ban-empty">${user.banReason ? t("ban_history_appears") : t("no_ban_history")}</p>`;
  return `
    <span class="ban-popover" role="tooltip">
      <strong>${t("ban_reason")}</strong>
      ${currentReason}
      ${historyHtml}
    </span>`;
}

function roomCard(room) {
  const key = roomKey(room);
  const selected = state.watch.includes(key);
  const canClose = room.source === "active" && !state.readonlyAdmin;
  const canDelete = state.backend === "supabase" || !state.readonlyAdmin;
  return `
    <article class="room-card ${selected ? "selected" : ""}">
      <div class="room-head">
        <span class="room-code-admin">${escapeHtml(room.code)}</span>
        <span class="room-head-badges">${variantBadgeHtml(room)}<span class="room-status">${statusLabel(room.status)}</span></span>
      </div>
      <div class="room-meta-grid">
        <span>${t("source")}</span>
        <span>${room.source === "archive" ? t("archive") : t("active_source")}</span>
        <span>${t("players")}</span>
        <span>${escapeHtml(playerLine(room))}</span>
        <span>${t("borne_off")}</span>
        <span>${borneOffText(room)}</span>
        <span>${t("winner")}</span>
        <span>${escapeHtml(winnerText(room))}</span>
        <span>${t("result")}</span>
        <span>${escapeHtml(resultTypeText(room))}</span>
        <span>${t("doubles")}</span>
        <span>${doubleText(room)}</span>
        ${playerDoubleRows(room)}
        <span>${t("updated")}</span>
        <span>${fmtTime(room.updatedAt || room.archivedAt)}</span>
      </div>
      ${room.adminCloseReason ? `<p class="room-close-reason">${t("close_reason")}: ${escapeHtml(reasonText(room.adminCloseReason))}</p>` : ""}
      <div class="room-actions">
        <button class="btn ghost small" data-open="${escapeHtml(key)}">${t("open")}</button>
        <button class="btn ghost small" data-watch="${escapeHtml(key)}">${selected ? t("unwatch") : t("watch")}</button>
        ${canClose ? `<button class="btn ghost danger small" data-admin-close="${escapeHtml(key)}">${t("close_room")}</button>` : ""}
        ${canDelete ? `<button class="btn ghost danger small" data-admin-delete-room="${escapeHtml(key)}">${t("delete_room")}</button>` : ""}
      </div>
    </article>`;
}

function monitorReviewKey(room) {
  return room?.lastReviewKey ?? window.NarduAdminRoomData.reviewKey(room);
}

function monitorCard(key) {
  const room = roomByKey(key);
  if (!room) {
    return `
      <article class="room-card monitor-card">
        <div class="room-head"><span class="room-code-admin">${t("room_unavailable")}</span></div>
        <p class="admin-empty">${t("room_missing")}</p>
        <button class="btn ghost small" data-watch="${escapeHtml(key)}">${t("unwatch")}</button>
      </article>`;
  }
  const canClose = room.source === "active" && !state.readonlyAdmin;
  const canDelete = state.backend === "supabase" || !state.readonlyAdmin;
  const canReview = monitorReviewKey(room);
  return `
    <article class="room-card monitor-card selected">
      <div class="room-head">
        <span class="room-code-admin">${escapeHtml(room.code)}</span>
        <span class="room-head-badges">${variantBadgeHtml(room)}<span class="room-status">${statusLabel(room.status)}</span></span>
      </div>
      <div class="room-meta-grid">
        <span>${t("players")}</span>
        <span>${escapeHtml(playerLine(room))}</span>
        <span>${t("last_roll")}</span>
        <span>${room.lastRoll ? `${room.lastRoll.roll} · ${colorLabel(room.lastRoll.color)}` : "-"}</span>
        <span>${t("doubles")}</span>
        <span>${doubleText(room)}</span>
        ${playerDoubleRows(room)}
        <span>${t("borne_off")}</span>
        <span class="monitor-number">${borneOffText(room)}</span>
        <span>${t("winner")}</span>
        <span>${escapeHtml(winnerText(room))}</span>
        <span>${t("result")}</span>
        <span>${escapeHtml(resultTypeText(room))}</span>
      </div>
      <div class="room-actions">
        <button class="btn ghost small" data-open="${escapeHtml(key)}">${t("open")}</button>
        <button type="button" class="btn small" data-review="${escapeHtml(key)}" aria-haspopup="dialog" ${canReview ? "" : `disabled title="${t("review_pending")}"`}>${t("review_game")}${room.reviewCount > 1 ? ` (${room.reviewCount})` : ""}</button>
        <button class="btn ghost small" data-watch="${escapeHtml(key)}">${t("unwatch")}</button>
        ${canClose ? `<button class="btn ghost danger small" data-admin-close="${escapeHtml(key)}">${t("close_room")}</button>` : ""}
        ${canDelete ? `<button class="btn ghost danger small" data-admin-delete-room="${escapeHtml(key)}">${t("delete_room")}</button>` : ""}
      </div>
    </article>`;
}

function shortHash(value) {
  const text = String(value || "");
  return text ? `${text.slice(0, 10)}...${text.slice(-6)}` : "";
}

function historyText(item) {
  if (item.adminClosed) return `${t("admin_closed")}: ${item.reason || "-"}`;
  if (item.networkLoss) return `${t("network_loss")}: ${colorLabel(item.color)}`;
  if (item.cubeAction) return `${colorLabel(item.color)}: ${t("cube_" + ({offer:"offer",take:"take",drop:"drop"}[item.cubeAction] || "offer"))} · ×${item.value}`;
  if (item.resign) return `${colorLabel(item.color)} ${t("resigned")}`;
  if (item.leave) return `${colorLabel(item.color)} ${t("left_game")}`;
  if (item.opening) return t("opening_roll");
  if (item.openingMove) return `${colorLabel(item.color)}: ${t("opening_move")} ${item.roll}`;
  if (item.roll) return `${colorLabel(item.color)}: ${t("roll_action")} ${item.roll}`;
  if (item.pass) return `${colorLabel(item.color)}: ${t("pass_action")}`;
  return `${colorLabel(item.color)}: ${item.from} -> ${item.to}${item.die ? ` · ${t("die")} ${item.die}` : ""}`;
}

function historyCopyText(item, index) {
  const lines = [`#${index} ${historyText(item)}`, `${t("time")}: ${item.at || "-"}`];
  if (item.sha256) lines.push(`SHA-256: ${item.sha256}`);
  if (item.rerolls) lines.push(`${t("rerolls")}: ${item.rerolls}`);
  return lines.join("\n");
}

function historyAdminItem(item, index) {
  const hash = item.sha256 || item.proof?.commit || "";
  const proof = hash ? `
    <div class="history-proof">
      <span>SHA-256</span>
      <code title="${escapeHtml(hash)}">${escapeHtml(shortHash(hash))}</code>
      <button class="mini-copy hash-copy" type="button" data-copy-hash="${escapeHtml(hash)}" title="${t("copy_full_hash")}">${t("copy_hash")}</button>
      ${window.NarduVerifyUI?.rollControls(item, { lang: state.lang }) || ''}
    </div>` : "";
  return `
    <li class="history-row">
      <div class="history-num">${index}</div>
      <div class="history-main">
        <div class="history-line">${escapeHtml(historyText(item))}</div>
        <div class="history-time">${fmtTime(item.at)}</div>
        ${proof}
      </div>
      <button class="mini-copy" type="button" data-copy="${escapeHtml(historyCopyText(item, index))}">${t("copy_row")}</button>
    </li>`;
}

function historyListHtml(history) {
  const chronological = [...(history || [])].reverse();
  return chronological.map((item, index) => historyAdminItem(item, index + 1)).join("") || `<li class="history-row empty">${t("no_history")}</li>`;
}

function adminChatText(item = {}) {
  if (item.kind === "voice") {
    const suffix = item.audioData ? ` · ${t("audio_attached")}` : "";
    return `${t("voice_message")}${suffix}`;
  }
  return item.text || "";
}

function adminChatItemHtml(item = {}) {
  const classes = ["admin-chat-row"];
  if (item.kind === "voice") classes.push("voice");
  if (item.kind === "emoji") classes.push("emoji");
  const voicePlayer = item.kind === "voice" && item.audioData
    ? `<audio class="admin-chat-audio" controls preload="metadata" src="${escapeHtml(item.audioData)}"></audio>`
    : "";
  return `
    <li class="${classes.join(" ")}">
      <div class="admin-chat-meta">${escapeHtml(item.author || t("players"))} · ${fmtTime(item.at)}</div>
      <div class="admin-chat-text">${escapeHtml(adminChatText(item))}</div>
      ${voicePlayer}
    </li>`;
}

function adminChatListHtml(chat) {
  const messages = Array.isArray(chat) ? chat.slice(0, 50) : [];
  return messages.map(adminChatItemHtml).join("") || `<li>${t("no_chat")}</li>`;
}

function gameProtocolText(detail = state.detail) {
  if (!detail) return "";
  const { summary, session } = detail;
  const game = session.game || {};
  const title = summary.players?.some(player => player.bot)
    ? summary.players.map(adminPlayerLabel).join(" vs ") : summary.name;
  const lines = [
    `${t("game")} ${summary.code}`,
    `${t("room_code")}: ${title || "-"}`,
    `${t("type")}: ${variantLabel(summary.variant)}`,
    `${t("status")}: ${statusLabel(summary.status)}`,
    `${t("players")}: ${playerLine(summary)}`,
    `${t("created")}: ${summary.createdAt || "-"}`,
    `${t("updated")}: ${summary.updatedAt || "-"}`,
    `${t("winner")}: ${winnerText(summary)}`,
    `${t("result")}: ${resultTypeText(summary)}`,
    `${t("borne_off")}: ${t("white")} ${summary.borneOff?.white || 0}, ${t("dark")} ${summary.borneOffUnknown ? "?" : (summary.borneOff?.dark || 0)}`,
    `${t("rolls")}: ${summary.rolls || 0}`,
    `${t("doubles")}: ${doubleText(summary)}`,
    ...playerDoubleLines(summary).map(({ label, value }) => `${label}: ${value}`),
    "",
    t("match_log").toUpperCase(),
  ];
  [...(game.history || [])].reverse().forEach((item, index) => {
    lines.push(historyCopyText(item, index + 1));
    lines.push("");
  });
  lines.push(t("chat").toUpperCase());
  if (game.chat?.length) {
    [...game.chat].reverse().forEach((item, index) => {
      lines.push(`#${index + 1} ${item.author || t("players")} · ${item.at || "-"}`);
      lines.push(adminChatText(item));
      lines.push("");
    });
  } else {
    lines.push(t("messages_empty"));
  }
  return lines.join("\n").trim();
}

function scrollSnapshot() {
  const log = document.querySelector("[data-training-log]");
  return {
    history: document.querySelector(".history-admin")?.scrollTop ?? null,
    chat: document.querySelector(".chat-admin")?.scrollTop ?? null,
    training: log?.parentElement.open ? {
      top: log.scrollTop,
      expanded: Array.from(log.querySelectorAll("details[open]"), row => row.dataset.trainingReview),
    } : null,
  };
}

function restoreScrollSnapshot(snapshot) {
  if (!snapshot) return;
  const log = snapshot.training && document.querySelector("[data-training-log]");
  if (log) {
    log.parentElement.open = true;
    for (const row of log.querySelectorAll("[data-training-review]")) {
      if (snapshot.training.expanded.includes(row.dataset.trainingReview)) {
        row.open = true;
        populateTrainingReview(row);
      }
    }
    log.scrollTop = snapshot.training.top;
  }
  const apply = () => {
    const history = document.querySelector(".history-admin");
    const chat = document.querySelector(".chat-admin");
    if (history && snapshot.history !== null) history.scrollTop = snapshot.history;
    if (chat && snapshot.chat !== null) chat.scrollTop = snapshot.chat;
  };
  apply();
  window.requestAnimationFrame(() => window.requestAnimationFrame(apply));
}

function detailHtml() {
  if (!state.detail) return `<p class="admin-empty">${t("open_room_prompt")}</p>`;
  const { summary, session } = state.detail;
  const game = session.game || {};
  const detailKey = roomKey(summary);
  const canDelete = state.backend === "supabase" || !state.readonlyAdmin;
  return `
    <div class="detail-room">
      <div class="detail-section">
        <div class="detail-row"><span>${t("room_code")}</span><strong>${escapeHtml(summary.code)}</strong></div>
        <div class="detail-row"><span>${t("variant")}</span><strong>${variantBadgeHtml(summary)}</strong></div>
        <div class="detail-row"><span>${t("status")}</span><strong>${statusLabel(summary.status)}</strong></div>
        <div class="detail-row"><span>${t("players")}</span><strong>${escapeHtml(playerLine(summary))}</strong></div>
        <div class="detail-row"><span>${t("doubles")}</span><strong>${doubleText(summary)}</strong></div>
        ${playerDoubleRows(summary, true)}
        <div class="detail-row"><span>${t("borne_off")}</span><strong>${borneOffText(summary)}</strong></div>
        <div class="detail-row"><span>${t("winner")}</span><strong>${escapeHtml(winnerText(summary))}</strong></div>
        <div class="detail-row"><span>${t("result")}</span><strong>${escapeHtml(resultTypeText(summary))}</strong></div>
        ${session.gameView === "archive" ? `<div class="detail-row"><span>${t("game")}</span><strong>${t("latest_completed_game")} · ${fmtTime(summary.latestCompletedAt)}</strong></div>` : ""}
        ${summary.adminCloseReason ? `<div class="detail-row"><span>${t("close_reason")}</span><strong>${escapeHtml(reasonText(summary.adminCloseReason))}</strong></div>` : ""}
        ${summary.source === "active" && !state.readonlyAdmin ? `<button class="btn ghost danger small detail-close" type="button" data-admin-close="${escapeHtml(detailKey)}">${t("close_room")}</button>` : ""}
        ${canDelete ? `<button class="btn ghost danger small detail-close" type="button" data-admin-delete-room="${escapeHtml(detailKey)}">${t("delete_room")}</button>` : ""}
      </div>
      <div class="detail-section">
        <div class="detail-section-head">
          <h3>${t("match_log")}</h3>
          <button class="btn ghost small" type="button" data-action="copy-game">${t("copy_game")}</button>
          <button class="btn ghost small" type="button" data-verify-game>${state.lang === 'en' ? 'Check all rolls' : 'Проверить броски'}</button>
        </div>
        <div class="roll-verify-status" data-game-result role="status" aria-live="polite" hidden></div>
        <ul class="history-admin">${historyListHtml(game.history)}</ul>
      </div>
      ${session.liveGame ? `
      <div class="detail-section">
        <div class="detail-section-head"><h3>${t("current_match_log")}</h3></div>
        <ul class="history-admin">${historyListHtml(session.liveGame.history)}</ul>
      </div>` : ""}
      <div class="detail-section">
        <h3>${t("chat")}</h3>
        <ul class="chat-admin">${adminChatListHtml(game.chat)}</ul>
      </div>
    </div>`;
}

function loginView() {
  const supabaseMode = state.backend === "supabase" || supabaseAdminMode();
  const fields = supabaseMode
    ? `
          <div class="field"><label>${t("admin_email")}</label><input name="admin-login-email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" value="${escapeHtml(state.adminLoginEmail)}" autofocus /></div>
          <div class="field"><label>${t("password")}</label><div class="password-field"><input name="password" type="password" autocomplete="current-password" />${passwordToggleHtml()}</div></div>`
    : `
          <input name="login" type="hidden" value="admin" />
          <div class="field"><label>${t("password")}</label><div class="password-field"><input name="password" type="password" autocomplete="current-password" autofocus />${passwordToggleHtml()}</div></div>`;
  return `
    <div class="admin-shell">
      <section class="admin-panel admin-login">
        <div class="admin-login-top">
          <div class="eyebrow">${t("login_eyebrow")}</div>
          ${adminPreferenceControls()}
        </div>
        <h1>${t("login_title")}</h1>
        ${state.configured ? "" : `<p class="admin-warning">На сервере не задан админ-пароль.</p>`}
        <form data-form="admin-login" autocomplete="off">
          ${fields}
          <button type="submit" class="btn full" ${state.adminLoginPending ? "disabled" : ""}>${t(state.adminLoginPending ? "signing_in" : "sign_in")}</button>
        </form>
        ${state.notice ? `<p class="notice">${escapeHtml(state.notice)}</p>` : ""}
      </section>
    </div>`;
}

function adminTabsHtml() {
  const unreadMessages = unreadAdminMessageTotal();
  return `
    <nav class="admin-tabs" aria-label="Разделы админ-панели">
      <button class="${state.adminTab === "rooms" ? "active" : ""}" type="button" data-admin-tab="rooms">${t("rooms")}</button>
      <button class="${state.adminTab === "players" ? "active" : ""}" type="button" data-admin-tab="players">${t("players")}</button>
      ${state.backend === "supabase" ? `<button class="${state.adminTab === "messages" ? "active" : ""}" type="button" data-admin-tab="messages"><span>${t("messages")}</span>${unreadMessages ? `<span class="admin-tab-unread" aria-label="${escapeHtml(tf("new_messages_count", { count: unreadMessages }))}">${unreadMessages > 99 ? "99+" : unreadMessages}</span>` : ""}</button>` : ""}
    </nav>`;
}

function adminPasswordPanelHtml() {
  if (state.readonlyAdmin) return "";
  if (!state.adminPasswordOpen) return "";
  return `
    <section class="admin-panel admin-password-panel">
      <div class="detail-section-head">
        <h2>${t("change_password")}</h2>
        <button class="btn ghost small" type="button" data-action="toggle-admin-password">${t("close")}</button>
      </div>
      <form class="admin-password-form" data-form="admin-password">
        <div class="field">
          <label>${t("current_password")}</label>
          <div class="password-field"><input name="currentPassword" type="password" required autocomplete="current-password" />${passwordToggleHtml()}</div>
        </div>
        <div class="field">
          <label>${t("new_password")}</label>
          <div class="password-field"><input name="newPassword" type="password" required minlength="4" autocomplete="new-password" />${passwordToggleHtml()}</div>
        </div>
        <div class="field">
          <label>${t("repeat_password")}</label>
          <div class="password-field"><input name="repeatPassword" type="password" required minlength="4" autocomplete="new-password" />${passwordToggleHtml()}</div>
        </div>
        <button class="btn small" type="submit">${t("save_password")}</button>
      </form>
    </section>`;
}

function roomsDashboardHtml() {
  const watched = state.watch.map(monitorCard).join("") || `<p class="admin-empty">${t("no_watched_rooms")}</p>`;
  const archiveEmpty = t("no_archive");
  return `
    <section class="admin-grid">
      <div class="admin-column">
        <div class="admin-panel">
          <h2>${t("room_archive")}</h2>
          <div class="room-list">${state.active.map(roomCard).join("") || `<p class="admin-empty">${t("no_active_rooms")}</p>`}</div>
        </div>
        <div class="admin-panel">
          <h2>${t("archive")} ${archiveRetentionText()}</h2>
          <div class="room-list">${state.archive.map(roomCard).join("") || `<p class="admin-empty">${archiveEmpty}</p>`}</div>
        </div>
      </div>
      <div class="admin-column">
        <div class="admin-panel">
          <h2>${t("room_monitor")}</h2>
          <div class="monitor-grid">${watched}</div>
        </div>
        <div class="admin-panel">
          <h2>${t("room_detail")}</h2>
          ${detailHtml()}
        </div>
      </div>
    </section>`;
}

function playerRow(user) {
  const statusClass = userStatusClass(user);
  const isGuestProfile = user.passwordState === "guest" || user.guest;
  const canManageSupabaseUser = supabaseAdminActionsEnabled();
  const canManageServerUser = !state.readonlyAdmin;
  const canManageUser = !isGuestProfile && (canManageServerUser || canManageSupabaseUser);
  const canDeleteGuest = isGuestProfile && state.backend === "supabase";
  const passwordAction = canManageUser
    ? `<button class="mini-copy" type="button" data-user-password="${escapeHtml(user.id)}">${t("set_password")}</button>`
    : `<span class="readonly-note">${t("readonly")}</span>`;
  const userActions = canManageUser
    ? `${user.banned
        ? `<button class="btn ghost small" type="button" data-user-unban="${escapeHtml(user.id)}">${t("unban")}</button>`
        : `<button class="btn ghost danger small" type="button" data-user-ban="${escapeHtml(user.id)}">${t("ban")}</button>`}
        <button class="btn ghost danger small" type="button" data-user-delete="${escapeHtml(user.id)}">${t("delete")}</button>
        ${state.backend === "supabase" ? `<button class="btn ghost small" type="button" data-message-player="${escapeHtml(user.id)}">${t("write_message")}</button>` : ""}`
    : canDeleteGuest
      ? `<button class="btn ghost danger small" type="button" data-user-delete="${escapeHtml(user.id)}">${t("delete")}</button>`
    : `<span class="readonly-note">${t("unavailable_actions")}</span>`;
  return `
    <div class="player-row">
      <div class="player-main">
        <strong>${escapeHtml(user.name)}</strong>
        <span class="player-id">${escapeHtml(user.id)}</span>
      </div>
      <div>${escapeHtml(user.email || "—")}</div>
      <div>${escapeHtml(user.ip || "-")}</div>
      <div class="password-cell">
        <span>${passwordStateText(user)}</span>
        ${passwordAction}
      </div>
      <div>${fmtDate(user.createdAt)}</div>
      <div class="metric-number">${user.gamesPlayed || 0}</div>
      <div class="metric-number">${user.gamesWon || 0}</div>
      <div class="metric-number">${user.rating ?? "-"}</div>
      <div class="status-cell">
        <span class="state-pill ${statusClass}" tabindex="0">${userStatusText(user)}</span>
        ${banPopoverHtml(user)}
      </div>
      <div class="player-actions">
        ${userActions}
      </div>
    </div>`;
}

function playersDashboardHtml() {
  return `
    <section class="admin-panel players-panel">
      <div class="detail-section-head">
        <h2>${t("players_seen")}</h2>
        <span class="admin-count">${state.users.length}</span>
      </div>
      <div class="players-table-wrap">
        <div class="players-table">
          <div class="player-row players-head">
            <div>${t("nickname")}</div>
            <div>Email</div>
            <div>IP</div>
            <div>${t("password")}</div>
            <div>${t("first_login")}</div>
            <div>${t("games_played")}</div>
            <div>${t("wins")}</div>
            <div>${t("rating")}</div>
            <div>${t("status")}</div>
            <div>${t("actions")}</div>
          </div>
          ${state.usersError ? `<p class="admin-empty">${t("users_unavailable")}: ${escapeHtml(state.usersError)}.</p>` : state.users.map(playerRow).join("") || `<p class="admin-empty">${t("no_players_yet")}</p>`}
        </div>
      </div>
    </section>`;
}

function selectedMessagePlayer() {
  return state.users.find(user => user.id === state.selectedMessagePlayerId && !user.guest) || null;
}

function unreadAdminMessageCount(playerId) {
  return Number(state.unreadAdminMessagesByPlayer[playerId] || 0);
}

function unreadAdminMessageTotal() {
  return Object.values(state.unreadAdminMessagesByPlayer).reduce((total, count) => total + Number(count || 0), 0);
}

function setUnreadAdminMessages(messages = []) {
  state.unreadAdminMessagesByPlayer = messages.reduce((counts, message) => {
    if (!message?.player_user_id) return counts;
    counts[message.player_user_id] = Number(counts[message.player_user_id] || 0) + 1;
    return counts;
  }, {});
}

function broadcastRecipientCount(minValue = "", maxValue = "") {
  const min = minValue === "" ? null : Number(minValue);
  const max = maxValue === "" ? null : Number(maxValue);
  return state.users.filter(user => {
    if (user.guest || user.banned || user.rating == null || user.ratingEligible === false) return false;
    if (adminEmails().has(String(user.email || "").toLowerCase())) return false;
    if (min !== null && Number(user.rating) < min) return false;
    if (max !== null && Number(user.rating) > max) return false;
    return user.id !== state.admin?.id;
  }).length;
}

function adminMessageThreadHtml() {
  if (state.messageLoading) return `<div class="admin-empty">…</div>`;
  if (!state.adminMessages.length) return `<div class="admin-empty">${t("no_admin_messages")}</div>`;
  return state.adminMessages.map(message => `
    <article class="admin-direct-message ${message.direction === "admin" ? "outgoing" : "incoming"}">
      <div class="admin-direct-meta">${message.direction === "admin" ? t("admin_panel") : escapeHtml(selectedMessagePlayer()?.name || t("players"))} · ${fmtDate(message.created_at)}</div>
      ${message.subject ? `<strong>${escapeHtml(message.subject)}</strong>` : ""}
      <div>${escapeHtml(message.text)}</div>
    </article>`).join("");
}

function messagesDashboardHtml() {
  const player = selectedMessagePlayer();
  const registered = state.users
    .filter(user => !user.guest && !adminEmails().has(String(user.email || "").toLowerCase()))
    .sort((a, b) => unreadAdminMessageCount(b.id) - unreadAdminMessageCount(a.id));
  const unreadMessages = unreadAdminMessageTotal();
  const directDraft = state.adminMessageDrafts.direct;
  const broadcastDraft = state.adminMessageDrafts.broadcast;
  return `
    <section class="admin-messaging-layout">
      <section class="admin-panel admin-message-panel">
        <div class="detail-section-head">
          <div><h2>${t("direct_message")}</h2><p>${player ? `${escapeHtml(player.name)} · ${escapeHtml(player.rating ?? "—")}` : t("choose_player")}</p></div>
          ${unreadMessages ? `<span class="admin-message-unread-summary">${escapeHtml(tf("new_messages_count", { count: unreadMessages }))}</span>` : ""}
        </div>
        <label class="admin-message-select"><span>${t("players")}</span>
          <select data-message-player-select>
            <option value="">${t("choose_player")}</option>
            ${registered.map(user => {
              const unread = unreadAdminMessageCount(user.id);
              return `<option value="${escapeHtml(user.id)}" ${user.id === state.selectedMessagePlayerId ? "selected" : ""}>${unread ? `● ${unread} · ` : ""}${escapeHtml(user.name)} · ${escapeHtml(user.rating ?? "—")}</option>`;
            }).join("")}
          </select>
        </label>
        <div class="admin-direct-thread">${adminMessageThreadHtml()}</div>
        <form class="admin-message-form" data-form="admin-direct-message">
          <input name="subject" maxlength="160" value="${escapeHtml(directDraft.subject)}" placeholder="${t("message_subject")}" ${player ? "" : "disabled"} />
          <textarea name="message" maxlength="2000" required placeholder="${t("message_text")}" ${player ? "" : "disabled"}>${escapeHtml(directDraft.message)}</textarea>
          <button class="btn small" type="submit" ${player ? "" : "disabled"}>${t("send")}</button>
        </form>
      </section>
      <section class="admin-panel admin-broadcast-panel">
        <div class="detail-section-head"><div><h2>${t("broadcast")}</h2><p>${t("recipients")}: <strong data-broadcast-count>${broadcastRecipientCount(broadcastDraft.minRating, broadcastDraft.maxRating)}</strong></p></div></div>
        <form class="admin-message-form" data-form="admin-broadcast">
          <div class="admin-rating-filter">
            <label><span>${t("rating_from")}</span><input name="minRating" type="number" min="0" max="9999" value="${escapeHtml(broadcastDraft.minRating)}" placeholder="0" data-broadcast-rating /></label>
            <label><span>${t("rating_to")}</span><input name="maxRating" type="number" min="0" max="9999" value="${escapeHtml(broadcastDraft.maxRating)}" placeholder="9999" data-broadcast-rating /></label>
          </div>
          <input name="subject" maxlength="160" required value="${escapeHtml(broadcastDraft.subject)}" placeholder="${t("message_subject")}" />
          <textarea name="message" maxlength="2000" required placeholder="${t("message_text")}">${escapeHtml(broadcastDraft.message)}</textarea>
          <button class="btn small" type="submit">${t("send_broadcast")}</button>
        </form>
      </section>
    </section>`;
}

function dashboardView() {
  const adminModeLabel = state.readonlyAdmin ? t("readonly_admin_mode") : `${t("archive")} ${archiveRetentionText()}`;
  return `
    <div class="admin-shell">
      <header class="admin-top">
        <div>
          <div class="eyebrow">${t("admin_panel")} · ${adminModeLabel}</div>
          <h1>${state.adminTab === "players" ? t("players") : state.adminTab === "messages" ? t("messages") : t("monitoring")}</h1>
        </div>
        <div class="admin-actions">
          ${adminPreferenceControls()}
          ${state.readonlyAdmin ? "" : `<button class="btn ghost small" data-action="toggle-admin-password">${t("change_password")}</button>`}
          <button class="btn ghost small" data-action="refresh">${t("refresh")}</button>
          <button class="btn ghost small" data-action="logout">${t("logout")}</button>
        </div>
      </header>
      ${adminTabsHtml()}
      ${adminPasswordPanelHtml()}
      ${state.notice ? `<p class="notice">${escapeHtml(state.notice)}</p>` : ""}
      ${state.archiveCleanupWarning ? `<p class="notice" role="status">${escapeHtml(state.archiveCleanupWarning)}</p>` : ""}
      ${trainingLibraryHtml()}
      ${state.adminTab === "rooms" ? `<section class="admin-panel admin-learning" data-learning>${learningHtml()}</section>` : ""}
      ${state.adminTab === "players" ? playersDashboardHtml() : state.adminTab === "messages" ? messagesDashboardHtml() : roomsDashboardHtml()}
    </div>`;
}

function trainingLibraryHtml() {
  const data = state.trainingLibrary;
  if (!data?.summary || state.adminTab !== "rooms") return "";
  const s = data.summary;
  const ru = state.lang === "ru";
  const count = trainingCount;
  const metric = trainingMetric;
  const p = data.progress;
  const reasons = Object.entries(p?.rejections || {}).filter(([,n]) => count(n) > 0)
    .sort((a,b) => b[1]-a[1]).map(([code,n]) => metric(trainingReason(code), n));
  const progress = p ? `<div class="admin-learning" data-training-progress>
    <div><h3>${ru ? "С момента обновления" : "Since the update"}</h3>
      <p>${metric(ru ? "Разобрано впервые" : "First reviews", p.first_reviews)} &nbsp; ${metric(ru ? "Повторно" : "Repeat reviews", p.repeat_reviews)}</p>
      <p>${metric(ru ? "Возобновлено разборов" : "Resumed reviews", p.resumed_reviews)}</p>
      <p>${metric(ru ? "Новых советов модели" : "New model advice", p.new_lessons)}</p>
    </div>
    <div><h3>${ru ? "Очередь сейчас" : "Current queue"}</h3>
      ${p.fresh_remaining == null ? "" : `<p>${metric(ru ? "Ещё не изучены" : "Unseen positions", p.fresh_remaining)}
        &nbsp; ${metric(ru ? "На повторный разбор" : "Due for repeat review", p.repeat_remaining)}</p>
        ${p.extended_remaining > 0 ? `<p>${metric(ru ? "Из повторных с расширенным поиском" : "Repeat reviews with wider search", p.extended_remaining)}</p>` : ""}
        <p class="admin-empty">${ru ? "Позиции из партий с полной историей. Отложенные уже входят в очередь." : "Full-history games only. Deferred positions are included."}</p>`}
      <p>${metric(ru ? "Отложено разборов" : "Deferred analyses", p.deferred_analysis)}</p>
      ${p.root_limit > 0 ? `<p>${metric(ru ? "Из них более 256 вариантов" : "Of these, over 256 outcomes", p.root_limit)}</p>` : ""}
      <p>${metric(ru ? "Незавершённых доигрываний" : "Unfinished paired games", p.unfinished_screens)}</p>
    </div>
    <div><h3>${ru ? "Причины отказа после обновления" : "Rejection reasons since the update"}</h3>
      <p>${reasons.join(" &nbsp; ") || (p.rejections ? (ru ? "Отказов пока нет" : "No rejections yet") : "—")}</p>
      ${p.limited_reviews == null ? "" : `<p class="admin-empty">${metric(ru ? "Достигнут лимит в 6 вариантов" : "Reviews reaching the six-candidate limit", p.limited_reviews)}</p>`}
    </div>
  </div>` : "";
  const statuses = ru ? { ready: "Полная история", partial: "Отдельные позиции", unusable: "Недостаточно данных", pending: "Ожидает проверки" }
    : { ready: "Complete history", partial: "Individual positions", unusable: "Insufficient data", pending: "Pending validation" };
  const rows = (data.games || []).map(game => `<tr><td>${escapeHtml(game.room_code)}</td><td>${fmtTime(game.completed_at)}</td>
    <td>${escapeHtml(game.engine_version)}</td><td>${game.outcome === "win" ? (ru ? "Победа" : "Win") : (ru ? "Поражение" : "Loss")}</td>
    <td>${escapeHtml(statuses[game.classification_status] || statuses.pending)}</td><td>${Number(game.reviewed_positions) || 0}/${Number(game.total_turns) || 0}</td>
    <td>${escapeHtml(Object.keys(game.classification?.phases || {}).join(", "))}</td></tr>`).join("");
  return `<section class="admin-panel"><h2>${ru ? "Обучающий архив бота · длинные нарды" : "Bot training library · long backgammon"}</h2>
    <p>${ru ? "Разобрано позиций" : "Reviewed positions"} · <strong>${count(s.reviewed_positions)}/${count(s.positions)}</strong>
      &nbsp; ${metric(ru ? "Уникальных советов за всё время" : "Unique advice to date", data.modelAdvice?.lessons)}
      &nbsp; ${metric(ru ? "Партий с советами" : "Games with advice", data.modelAdvice?.sources)}
      ${p?.history_only == null ? "" : `&nbsp; ${metric(ru ? "Позиций проверено без полной истории за всё время" : "Positions checked without complete history to date", p.history_only)}`}</p>
    <p class="admin-empty">${metric(ru ? "Партий" : "Games", s.total)} &nbsp; ${metric(ru ? "Полная история" : "Complete history", s.complete_history)}
      &nbsp; ${metric(ru ? "Проверенные отдельные позиции" : "Verified individual positions", s.verified_positions)}
      &nbsp; ${metric(ru ? "Недостаточно данных" : "Insufficient data", s.unusable)} &nbsp; ${metric(ru ? "Ожидают проверки" : "Awaiting validation", s.pending)}</p>
    ${progress}
    ${trainingActorsHtml(p?.actors)}
    ${trainingLogHtml(data.recentReviews)}
    <p class="admin-empty">${ru ? "Советы модели проходят оценку ходов. Статистическое подтверждение доигрываниями учитывается отдельно." : "Model advice is evaluated against alternative moves. Terminal statistical confirmation is tracked separately."}</p>
    <details><summary>${ru ? "Каталог партий" : "Game catalogue"}</summary><div style="overflow:auto;max-height:420px"><table><thead><tr>
    ${(ru ? ["Комната", "Дата", "Алгоритм", "Результат бота", "Данные", "Разбор позиций", "Стадии"] : ["Room", "Date", "Engine", "Bot result", "Data", "Positions reviewed", "Phases"]).map(label => `<th>${label}</th>`).join("")}
    </tr></thead><tbody>${rows}</tbody></table></div></details></section>`;
}

const trainingReasonLabels = new Map([
  ["forced-board", ["Один вариант хода", "Only one resulting position"]],
  ["forced-pass", ["Пропуск хода", "Forced pass"]],
  ["score-threshold", ["Недостаточный выигрыш в оценке", "Insufficient improvement"]],
  ["safety", ["Риск для позиции", "Safety check failed"]],
  ["contact", ["Ослаблена защита при контакте", "Weaker contact defence"]],
  ["tail", ["Слишком большой риск при неудачном броске", "Excessive downside risk"]],
  ["screen-tie", ["Равный результат доигрывания", "Equal result in paired play"]],
  ["screen-loss", ["Худший результат доигрывания", "Worse result in paired play"]],
  ["screen-rejected", ["Доигрывание не подтвердило совет", "Unconfirmed in paired play"]],
  ["panel-rejected", ["Дополнительные пары не подтвердили преимущество", "Additional pairs did not confirm the improvement"]],
  ["verified-history-required", ["Нет полной истории", "Missing verified history"]],
  ["not-applied", ["Совет не изменил ход", "No change to the chosen move"]],
  ["duplicate", ["Совет уже учтён", "Advice already counted"]],
  ["context-mismatch", ["Не совпали условия позиции", "Position context mismatch"]],
  ["evidence-conflict", ["Противоречит накопленному опыту", "Conflicting evidence"]],
  ["not-shortlisted", ["Не вошёл в число лучших ходов", "Outside the move shortlist"]],
  ["same-board", ["Та же расстановка", "Same resulting position"]],
  ["structure", ["Ослабляет структуру позиции", "Weakens the position"]],
  ["negative-experience", ["Негативный опыт такого хода", "Negative evidence for this move"]],
  ["result-safety", ["Снижает надёжность результата", "Less safe result"]],
  ["koks-risk", ["Риск кокса", "Koks risk"]],
  ["head-escape", ["Затрудняет выход с головы", "Slower escape from the head"]],
  ["contact-defense", ["Нарушена защита при контакте", "Contact defence failed"]],
  ["deep-safety", ["Обнаружен риск при углублённой проверке", "Risk in deeper search"]],
  ["equity-gain", ["Недостаточный прирост оценки позиции", "Insufficient equity gain"]],
  ["utility-gain", ["Недостаточный прирост полезности", "Insufficient utility gain"]],
  ["tail-risk", ["Риск при худших ответах соперника", "Risk from adverse replies"]],
  ["invalid-lesson", ["Совет не прошёл проверку", "Invalid advice"]],
  ["accepted", ["Совет принят", "Advice accepted"]],
  ["limit", ["Достигнут лимит вариантов", "Candidate limit reached"]],
  ["skipped", ["Вариант пропущен", "Candidate skipped"]],
  ["pending", ["Ожидает расчёта", "Awaiting analysis"]],
  ["screen-pending", ["Доигрывание не завершено", "Paired play in progress"]],
  ["analysis-budget", ["Анализ приостановлен по времени", "Analysis time slice ended"]],
  ["terminal-budget", ["Доигрывание приостановлено по времени", "Paired play time slice ended"]],
  ["root-limit", ["Больше 256 расстановок", "More than 256 resulting positions"]],
]);

function trainingReason(code) {
  const labels = trainingReasonLabels.get(code) || ["Причина не указана", "Unspecified reason"];
  return labels[state.lang === "ru" ? 0 : 1];
}

function trainingCount(n) {
  return Number.isSafeInteger(n) && n >= 0 ? n : "—";
}

function trainingMetric(label, n) {
  return `${label} · <strong>${trainingCount(n)}</strong>`;
}

function trainingActor(actor) {
  const ru = state.lang === "ru";
  if (actor === "bot") return ru ? "Бот" : "Bot";
  if (actor === "opponent") return ru ? "Соперник" : "Opponent";
  return ru ? "Сторона неизвестна" : "Unknown side";
}

function trainingActorsHtml(actors) {
  if (!actors) return "";
  const ru = state.lang === "ru";
  const headers = ru ? ["Чей ход", "Впервые", "Повторно", "Возобновлено", "Новых советов"]
    : ["Side to move", "First reviews", "Repeat reviews", "Resumed", "New advice"];
  const rows = ["bot", "opponent", "unknown"].map(actor => {
    const a = actors[actor];
    if (!a || (actor === "unknown" && !Object.values(a).some(n => trainingCount(n) > 0))) return "";
    return `<tr><th scope="row">${trainingActor(actor)}</th>${[a.first_reviews, a.repeat_reviews, a.resumed_reviews,
      a.new_lessons].map(n => `<td>${trainingCount(n)}</td>`).join("")}</tr>`;
  }).join("");
  return `<div class="players-table-wrap">
    <table style="width:100%;text-align:left;font-variant-numeric:tabular-nums">
      <caption class="eyebrow" style="text-align:left">${ru ? "Разборы по стороне хода после обновления" : "Reviews by side to move since the update"}</caption>
      <thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="admin-empty">${ru ? "Возобновлённые разборы могут ещё идти или уже входить в число завершённых." : "Resumed reviews include both ongoing and completed work."}</p>`;
}

function trainingLogHtml(reviews) {
  if (!Array.isArray(reviews) || !reviews.length) return "";
  const ru = state.lang === "ru";
  const entries = reviews.slice(0,20).map((review, index) => {
    const turn = Number(review.source_turn);
    const turnLabel = review.source_turn != null && Number.isSafeInteger(turn) && turn >= 0 ? turn + 1 : "—";
    const key = escapeHtml([review.room_code,review.source_turn,review.created_at].join("|"));
    return `<details data-training-review="${key}" data-review-index="${index}">
      <summary><strong>${escapeHtml(review.room_code)}</strong> · ${fmtTime(review.created_at)} ·
        ${ru ? "Ход" : "Turn"} ${turnLabel} · ${trainingActor(review.actor)} · ${trainingReason(review.reason)}</summary>
      <div data-review-detail></div>
    </details>`;
  }).join("");
  return `<details><summary>${ru ? "Последние разборы и варианты ходов" : "Recent reviews and move alternatives"}</summary>
    <div class="detail-section" style="max-height:min(480px,60vh);overflow:auto;grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere" data-training-log>
      <p class="admin-empty">${ru ? "До 20 разборов после обновления, до трёх на партию. В скобках указаны значения кубиков. В каждой паре сравниваем вариант с основным ходом при одинаковых бросках."
        : "Up to 20 reviews since the update, up to three per game. Dice appear in parentheses. Each pair compares an alternative against the baseline move with identical rolls."}</p>
      ${entries}
    </div></details>`;
}

function trainingMove(key) {
  if (typeof key !== "string" || !/^\d{1,2}>\d{1,2}@[1-6](,\d{1,2}>\d{1,2}@[1-6]){0,3}$/.test(key)) return "—";
  return key.split(",").map(step => {
    const [from,to,die] = step.split(/[>@]/);
    return `${from}→${to === "0" ? (state.lang === "ru" ? "снятие" : "off") : to} (${die})`;
  }).join(", ");
}

function trainingReviewDetailsHtml(review) {
  const ru = state.lang === "ru";
  if (review.in_progress && review.screened == null && review.completed != null) {
    return `<p>${trainingMetric(ru ? "Оценено расстановок" : "Boards scored",review.completed)} / ${trainingCount(review.total)}</p>`;
  }
  const headers = ru ? ["Вариант хода", "Результат проверки", "Сравнения по парам"]
    : ["Alternative move", "Review result", "Paired comparisons"];
  const outcomes = ru ? ["Хуже", "Равно", "Лучше"] : ["Worse", "Equal", "Better"];
  const candidates = Array.isArray(review.candidates) ? review.candidates.slice(0,256) : [];
  const rows = candidates.map(candidate => {
    const results = Array.isArray(candidate?.comparisons) ? candidate.comparisons.slice(0,3) : [];
    const pairs = results.map((value,i) =>
      `${i+1}. ${[-1,0,1].includes(value) ? outcomes[value+1] : "—"}`).join(" · ");
    const reason = review.reason === "duplicate" && candidate?.reason === "accepted" ? "duplicate" : candidate?.reason;
    return `<tr><td>${trainingMove(candidate?.move)}</td><td>${trainingReason(reason)}</td><td>${pairs || "—"}</td></tr>`;
  }).join("");
  return `<p>${trainingMetric(ru ? "Вариантов с основным ходом" : "Moves including baseline",review.total)}
    &nbsp; ${trainingMetric(ru ? "Прошли оценку" : "Passed scoring",review.promising)}
    &nbsp; ${trainingMetric(ru ? "Допущено" : "Eligible",review.eligible)}
    &nbsp; ${trainingMetric(ru ? "Направлено на доигрывание" : "Sent to paired play",review.screened)}
    ${review.limited === true ? ` · ${trainingReason("limit")}` : ""}</p>
    ${rows ? `<div class="players-table-wrap"><table style="width:100%;text-align:left;border-spacing:8px;font-size:13px">
      <thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
      <tbody>${rows}</tbody></table></div>` : ""}`;
}

// Keep hundreds of alternatives per position out of the five-second render loop.
function populateTrainingReview(row) {
  const holder = row.querySelector("[data-review-detail]");
  const review = state.trainingLibrary?.recentReviews?.[Number(row.dataset.reviewIndex)];
  if (review && holder && !holder.childElementCount) holder.innerHTML = trainingReviewDetailsHtml(review);
}

function validPairedReport(r) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const outcome = o => count(o?.wins) && o.wins <= r.pairs
    && count(o.points) && o.points >= o.wins && o.points <= 3 * o.wins
    && (o.opponentPoints === undefined || (count(o.opponentPoints)
      && o.opponentPoints >= r.pairs - o.wins && o.opponentPoints <= 3 * (r.pairs - o.wins)));
  return r?.version === 1 && r.opponent === "hard-cold"
    && ["production", "reduced"].includes(r.budget)
    && typeof r.engineVersion === "string" && /^[a-f0-9]{64}$/.test(r.policyId)
    && typeof r.fingerprint === "string" && Number.isFinite(Date.parse(r.generatedAt))
    && count(r.experienceSize) && r.experienceSize > 0 && count(r.pairs) && r.pairs > 0
    && outcome(r.withExperience) && outcome(r.withoutExperience)
    && (r.withExperience.opponentPoints === undefined) === (r.withoutExperience.opponentPoints === undefined)
    && (r.changedDecisions == null || (count(r.decisions) && r.decisions >= r.pairs
      && count(r.changedDecisions) && r.changedDecisions <= r.decisions))
    && count(r.changedPairs) && r.changedPairs <= r.pairs
    && count(r.winsOnlyWith) && r.winsOnlyWith <= r.withExperience.wins
    && count(r.winsOnlyWithout) && r.winsOnlyWithout <= r.withoutExperience.wins
    && r.winsOnlyWith + r.winsOnlyWithout <= r.changedPairs
    && r.withExperience.wins - r.winsOnlyWith === r.withoutExperience.wins - r.winsOnlyWithout
    && r.withExperience.wins + r.winsOnlyWithout <= r.pairs;
}

function learningHtml() {
  const ru = state.lang === "ru";
  const s = state.learningEffects;
  const r = state.pairedReport;
  const loading = ru ? "Загрузка…" : "Loading…";
  let live = s === undefined ? loading : (ru ? "Данные журнала недоступны" : "Decision log unavailable");
  if (s && [s.games, s.decisions, s.available, s.applied, s.compared, s.changed, s.withoutExperience]
    .every(n => Number.isSafeInteger(n) && n >= 0) && s.applied <= s.available
    && s.changed <= s.compared && s.compared <= s.available && s.available + s.withoutExperience <= s.decisions) {
    const unknown = s.decisions - s.withoutExperience - s.compared;
    const effect = s.compared ? (ru ? `Опыт изменил решение · ${s.changed} из ${s.compared}`
      : `Experience changed ${s.changed} of ${s.compared} compared moves`)
      : (ru ? "Пока нет подтверждённых сравнений" : "No verified comparisons yet");
    live = `<strong>${effect}</strong>
      <p>${ru ? "Последние партии" : "Latest games"} · ${s.games} &nbsp; ${ru ? "Решения бота" : "Bot decisions"} · ${s.decisions}</p>
      <p>${ru ? "Опыт доступен" : "Experience available"} · ${s.available} &nbsp; ${ru ? "Применено советов модели" : "Model lessons applied"} · ${s.applied}</p>
      <p class="admin-empty">${ru ? "Без опыта" : "No experience"} · ${s.withoutExperience} &nbsp; ${ru ? "Без достоверного сравнения" : "Unverified"} · ${unknown}</p>`;
  }
  let pairs = r === undefined ? loading : (ru ? "Нет проверенного отчёта" : "No validated report available");
  if (validPairedReport(r)) {
    const mode = r.budget === "reduced" ? (ru ? "Сокращённая глубина поиска" : "Reduced search depth")
      : (ru ? "Обычная глубина поиска" : "Production search depth");
    const score = o => {
      const wins = ru ? `побед ${o.wins} из ${r.pairs} · очки ${o.points}` : `wins ${o.wins}/${r.pairs} · points ${o.points}`;
      if (o.opponentPoints === undefined) return wins;
      const margin = o.points - o.opponentPoints;
      return `${wins}:${o.opponentPoints} · ${ru ? "разница" : "margin"} ${margin > 0 ? "+" : ""}${margin}`;
    };
    pairs = `<strong>${ru ? "С опытом" : "With experience"} · ${score(r.withExperience)}</strong>
      <p>${ru ? "Без опыта" : "Without experience"} · ${score(r.withoutExperience)}</p>
      <p>${ru ? "Пары с разными ходами" : "Pairs with different moves"} · ${r.changedPairs}/${r.pairs}</p>
      ${r.changedDecisions == null ? "" : `<p>${ru ? "Опыт изменил решение" : "Moves changed by experience"} · ${r.changedDecisions}/${r.decisions}</p>`}
      <p>${ru ? "Победа только с опытом" : "Won only with experience"} · ${r.winsOnlyWith} · ${ru ? "только без него" : "only without"} · ${r.winsOnlyWithout}</p>
      <p class="admin-empty">${ru ? "Одинаковые броски в паре. Соперник — сложный бот без опыта." : "Identical rolls in each pair against the hard bot without experience."} ${mode}.</p>
      <p class="admin-empty">${fmtDate(r.generatedAt)} · ${escapeHtml(r.engineVersion)} · ${ru ? "советов" : "lessons"} ${r.experienceSize} · ${escapeHtml(r.fingerprint)}</p>
      <p class="admin-empty">${ru ? "Версия стратегии" : "Policy ID"} · <code>${escapeHtml(r.policyId)}</code></p>`;
  }
  return `<div><h3>${ru ? "Сложный бот · длинные нарды" : "Hard bot · long backgammon"}</h3>${live}</div>
    <div><h3>${ru ? "Контрольные пары · локальный тест" : "Paired games · local benchmark"}</h3>${pairs}</div>`;
}

// Keep optional metrics off the refresh critical path. Do not rescan large
// game archives on the dashboard's five-second monitoring timer.
function loadLearningEffects() {
  const latest = state.trainingLibrary?.games?.[0]?.completed_at;
  const admin = state.admin;
  const update = (key, value) => {
    if (state.admin !== admin || (key === "learningEffects" && state.lastLearningGame !== latest)) return;
    state[key] = value;
    const panel = app.querySelector("[data-learning]");
    if (panel) panel.innerHTML = learningHtml();
  };
  if (state.pairedReport === undefined) {
    state.pairedReport = null;
    fetch("long-bot-paired-results.json", { cache: "no-cache" })
      .then(resp => resp.ok ? resp.json() : null)
      .then(report => update("pairedReport", report), () => update("pairedReport", null));
  }
  if (state.backend !== "supabase") {
    if (state.learningEffects !== null) update("learningEffects", null);
    return;
  }
  if (state.lastLearningGame === latest && Date.now() - state.learningCheckedAt < 60000) return;
  state.lastLearningGame = latest;
  state.learningCheckedAt = Date.now();
  supabaseClient().then(client => client.rpc("admin_long_bot_learning_effects"))
    .then(({ data, error }) => update("learningEffects", error ? null : data),
      () => update("learningEffects", null));
}

function render() {
  app.innerHTML = state.admin ? dashboardView() : loginView();
  if (state.admin && state.adminTab === "rooms") loadLearningEffects();
  window.NarduVerifyUI?.setGameContext(app.querySelector?.('.detail-room'), state.detail?.session?.game);
}

function renderPreservingScroll() {
  const snapshot = scrollSnapshot();
  render();
  restoreScrollSnapshot(snapshot);
}

async function loadMe() {
  if (supabaseAdminMode()) {
    state.backend = "supabase";
    state.readonlyAdmin = true;
    state.configured = true;
    try {
      const client = await supabaseClient();
      const { data, error } = await client.auth.getUser();
      if (error && !/session missing/i.test(error.message || "")) throw error;
      if (data.user && isAllowedSupabaseAdmin(data.user)) {
        setSupabaseAdmin(data.user);
        await refresh();
        return;
      }
      if (data.user) await client.auth.signOut();
      state.admin = null;
      render();
      return;
    } catch (error) {
      state.notice = adminAuthErrorMessage(error);
      render();
      return;
    }
  }
  const data = await api("/api/admin/me");
  state.admin = data.admin;
  state.configured = data.configured;
  state.retentionHours = data.retentionHours || 60;
  if (state.admin) await refresh();
  else render();
}

async function pruneRoomArchive(client) {
  state.archiveCleanupWarning = "";
  try {
    const { error } = await client.rpc("admin_prune_room_archive", {
      max_age_hours: ROOM_ARCHIVE_RETENTION_HOURS,
    });
    if (error && !/function .*admin_prune_room_archive|Could not find the function/i.test(error.message || "")) throw error;
  } catch (error) {
    // Maintenance failure must not masquerade as failed sign-in or prevent
    // independent room/player reads. Keep details in the developer console.
    state.archiveCleanupWarning = t("archive_cleanup_unavailable");
    console.warn("Admin archive cleanup failed", error);
  }
}

// The catalogue aggregates the complete archive. Keep the five-second room
// monitor independent of that scan and let the refresh button bypass the TTL.
async function loadTrainingLibrary(client) {
  const admin = state.admin;
  if (!admin) return;
  const previous = state.trainingLibraryRequest;
  if (previous?.admin !== admin) state.trainingLibrary = null;
  else if (Date.now() - previous.at < 60000) return;
  const request = { admin, at: Date.now() };
  state.trainingLibraryRequest = request;
  let timeout;
  try {
    const result = await Promise.race([
      client.rpc("admin_long_bot_training_library", { p_limit: 500, p_offset: 0 }),
      new Promise(resolve => { timeout = setTimeout(() => resolve({ error: true }), 3000); }),
    ]);
    if (state.admin === admin && state.trainingLibraryRequest === request && !result.error && result.data?.summary) {
      state.trainingLibrary = result.data;
    }
  } catch (error) { console.warn("Training library status unavailable", error); }
  finally { clearTimeout(timeout); }
}

async function refresh() {
  const snapshot = scrollSnapshot();
  if (state.backend === "supabase") {
    const client = await supabaseClient();
    await pruneRoomArchive(client);
    const archiveCutoff = new Date(Date.now() - ROOM_ARCHIVE_RETENTION_HOURS * 60 * 60 * 1000).toISOString();
    const [activeResponse, archiveResponse] = await Promise.all([
      client
        .from("rooms")
        .select(SUPABASE_ROOM_LIST_SELECT)
        .neq("status", "closed")
        .order("updated_at", { ascending: false }),
      client
        .from("rooms")
        .select(SUPABASE_ROOM_LIST_SELECT)
        .eq("status", "closed")
        .gte("archived_at", archiveCutoff)
        .order("archived_at", { ascending: false }),
    ]);
    if (activeResponse.error) throw activeResponse.error;
    if (archiveResponse.error) throw archiveResponse.error;
    let rooms = activeResponse.data || [];
    let archivedRooms = archiveResponse.data || [];
    const watchedIds = [...new Set(state.watch.map(key => String(key).split(":").at(-1)).filter(Boolean))];
    if (watchedIds.length) {
      const { data: monitoredRooms, error: monitorError } = await client
        .from("rooms")
        .select(SUPABASE_ROOM_MONITOR_SELECT)
        .in("id", watchedIds);
      if (monitorError) throw monitorError;
      const monitoredById = new Map((monitoredRooms || []).map(room => [room.id, room]));
      rooms = rooms.map(room => monitoredById.get(room.id) || room);
      archivedRooms = archivedRooms.map(room => monitoredById.get(room.id) || room);
    }
    const withRollStats = await loadRoomRollStats(client, [...rooms, ...archivedRooms]);
    rooms = rooms.map(withRollStats);
    archivedRooms = archivedRooms.map(withRollStats);
    state.active = rooms.map(room => supabaseRoomSummary(room, { source: "active" }));
    state.archive = archivedRooms.map(room => supabaseRoomSummary(room, { source: "archive" }));
    state.audit = [];
    state.retentionHours = ROOM_ARCHIVE_RETENTION_HOURS;
    await loadTrainingLibrary(client);
    try {
      const { data: users, error: usersError } = await client
        .from("profiles")
        .select("id,nickname,email,rating,tier,rating_eligible,banned_at,banned_reason,created_at,last_seen_at,updated_at")
        .order("updated_at", { ascending: false });
      if (usersError) throw usersError;
      const { data: guests, error: guestsError } = await client
        .from("guest_presence")
        .select("id,name,created_at,last_seen_at,updated_at")
        .gte("last_seen_at", new Date(Date.now() - ROOM_ARCHIVE_RETENTION_HOURS * 60 * 60 * 1000).toISOString())
        .order("last_seen_at", { ascending: false });
      if (guestsError && !/relation .*guest_presence|Could not find the table/i.test(guestsError.message || "")) throw guestsError;
      const activeRoomCounts = new Map();
      const onlineUserIds = new Set();
      state.active.forEach(room => {
        (room.players || []).forEach(player => {
          if (!player.id) return;
          activeRoomCounts.set(player.id, (activeRoomCounts.get(player.id) || 0) + 1);
        });
      });
      (rooms || []).forEach(room => {
        const presence = room.presence || {};
        [
          [room.host_user_id, presence.white],
          [room.guest_user_id, presence.dark],
        ].forEach(([userId, item]) => {
          if (!userId) return;
          if (isRecentActivity(item?.lastSeen) && !item?.disconnectedAt) onlineUserIds.add(userId);
        });
      });
      const statByUser = new Map();
      const { data: stats, error: statsError } = await client.rpc("admin_player_stats");
      if (statsError && !/function .*admin_player_stats/i.test(statsError.message || "")) throw statsError;
      (stats || []).forEach(item => {
        statByUser.set(item.user_id, {
          gamesPlayed: Number(item.games_played || 0),
          gamesWon: Number(item.games_won || 0),
        });
      });
      const { data: unreadMessages, error: unreadMessagesError } = await client
        .from("admin_player_messages")
        .select("id,player_user_id,created_at")
        .eq("direction", "player")
        .is("read_at", null)
        .order("created_at", { ascending: false })
        .limit(1000);
      if (unreadMessagesError) throw unreadMessagesError;
      setUnreadAdminMessages(unreadMessages || []);
      const guestOnlineByName = new Map();
      (guests || []).forEach(guest => {
        const key = playerNameKey(guest.name);
        if (key && isRecentActivity(guest.last_seen_at)) guestOnlineByName.set(key, true);
      });
      const profileNameKeys = new Set();
      const profileUsers = (users || []).map(user => {
        const name = user.nickname || user.email || user.id;
        const nameKey = playerNameKey(name);
        if (nameKey) profileNameKeys.add(nameKey);
        return ({
        id: user.id,
        name,
        email: user.email || "",
        ip: "-",
        passwordState: "supabase",
        createdAt: user.created_at,
        activeRooms: activeRoomCounts.get(user.id) || 0,
        gamesPlayed: statByUser.get(user.id)?.gamesPlayed || 0,
        gamesWon: statByUser.get(user.id)?.gamesWon || 0,
        rating: user.rating,
        ratingEligible: user.rating_eligible !== false,
        online: onlineUserIds.has(user.id) || isRecentActivity(user.last_seen_at) || guestOnlineByName.has(nameKey) || Number(activeRoomCounts.get(user.id) || 0) > 0,
        banned: Boolean(user.banned_at),
        banReason: user.banned_reason || "",
        banHistory: [],
      });
      });
      const guestUsers = (guests || [])
        .filter(guest => !profileNameKeys.has(playerNameKey(guest.name)))
        .map(guest => ({
        id: guest.id,
        name: guest.name || guest.id,
        email: "",
        ip: "-",
        passwordState: "guest",
        createdAt: guest.created_at,
        activeRooms: 0,
        gamesPlayed: 0,
        gamesWon: 0,
        rating: null,
        online: isRecentActivity(guest.last_seen_at),
        banned: false,
        banReason: "",
        banHistory: [],
        guest: true,
      }));
      state.users = [...guestUsers, ...profileUsers].sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      });
      state.usersError = "";
      if (state.adminTab === "messages" && state.selectedMessagePlayerId) {
        await loadAdminThread({ renderAfter: false });
      }
    } catch (error) {
      state.users = [];
      state.usersError = adminAuthErrorMessage(error);
    }
    saveWatch();
    if (state.detailKey && !roomByKey(state.detailKey)) clearRoomDetail();
    else if (state.detailKey) {
      const detailRoom = roomByKey(state.detailKey);
      if (detailRoom) {
        const { data: detailData, error: detailError } = await client
          .from("rooms")
          .select(SUPABASE_ROOM_DETAIL_SELECT)
          .eq("id", detailRoom.id)
          .maybeSingle();
        if (!detailError && detailData) state.detail = supabaseRoomDetail(detailData);
      }
    }
    render();
    restoreScrollSnapshot(snapshot);
    return;
  }
  const sessionsData = await api("/api/admin/sessions");
  state.active = sessionsData.active || [];
  state.archive = sessionsData.archive || [];
  state.audit = sessionsData.audit || [];
  state.retentionHours = sessionsData.retentionHours || state.retentionHours;
  try {
    const usersData = await api("/api/admin/users");
    state.users = (usersData.users || []).map(user => ({
      ...user,
      online: isRecentActivity(user.lastSeenAt) || Number(user.activeRooms || 0) > 0,
    }));
    state.usersError = "";
  } catch (error) {
    state.users = [];
    state.usersError = adminAuthErrorMessage(error);
  }
  saveWatch();
  if (state.detailKey && !roomByKey(state.detailKey)) clearRoomDetail();
  render();
  restoreScrollSnapshot(snapshot);
}

async function readAdminRoom(room, review = false) {
  if (state.backend === "supabase") {
    const client = await supabaseClient();
    if (review) {
      const { data: allowed, error } = await client.rpc("is_admin_user");
      if (error || allowed !== true) throw new Error(t("err_admin_access"));
    }
    const { data, error } = await client
      .from("rooms")
      .select(review ? SUPABASE_ROOM_MONITOR_SELECT : SUPABASE_ROOM_DETAIL_SELECT)
      .eq("id", room.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("Комната недоступна.");
    return supabaseRoomDetail(data, review);
  }
  const id = room.source === "archive" ? room.archiveId : room.id;
  return api(`/api/admin/sessions/${encodeURIComponent(id)}`);
}

async function openRoom(key) {
  const room = roomByKey(key);
  if (!room) return;
  state.detail = await readAdminRoom(room);
  state.detailKey = key;
  render();
}

async function reviewWatchedRoom(key) {
  const room = roomByKey(key);
  const admin = state.admin;
  const expected = monitorReviewKey(room);
  if (!admin || !state.watch.includes(key) || !expected) return;
  const { session, reviews } = await readAdminRoom(room, true);
  if (state.admin !== admin || !state.watch.includes(key) || state.adminTab !== "rooms"
    || document.getElementById("monitor-review")) return;
  const games = reviews ?? [window.NarduAdminRoomData.reviewGame(room, session)].filter(Boolean);
  const game = games.at(-1);
  if (session?.id !== room.id || session.code !== room.code || session.variant !== room.variant
    || game?.resultKey !== expected || monitorReviewKey(roomByKey(key)) !== expected) {
    throw new Error(t("review_changed"));
  }

  // Keep the viewer outside the dashboard subtree refreshed every five seconds.
  const dialog = document.createElement("dialog");
  dialog.id = "monitor-review";
  const frame = document.createElement("iframe");
  frame.title = `${t("review_game")} · ${room.code}`;
  dialog.setAttribute("aria-label", frame.title);
  frame.monitorGame = game;
  frame.monitorGames = games;
  frame.src = "match-review.html?monitor=1";
  dialog.append(frame);
  document.body.append(dialog);
  const dismiss = () => dialog.close();
  dialog.addEventListener("close", () => {
    window.removeEventListener("pagehide", dismiss);
    dialog.remove();
    app.querySelector(`[data-review="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }, { once: true });
  window.addEventListener("pagehide", dismiss);
  dialog.showModal();
}

async function closeRoom(key) {
  if (state.readonlyAdmin) {
    state.notice = "Закрытие комнаты недоступно: серверная операция Timeweb не настроена.";
    renderPreservingScroll();
    return;
  }
  const room = roomByKey(key);
  if (!room || room.source !== "active") return;
  const reason = window.prompt(`Причина закрытия комнаты ${room.code}`, "");
  if (reason === null) return;
  const cleanReason = reason.trim();
  if (!cleanReason) {
    state.notice = "Укажите причину закрытия комнаты.";
    renderPreservingScroll();
    return;
  }
  const response = await api(`/api/admin/sessions/${encodeURIComponent(room.id)}/close`, {
    method: "POST",
    body: { reason: cleanReason },
  });
  state.notice = `Комната ${room.code} закрыта и отправлена в архив.`;
  await refresh();
  if (response.archive?.id) await openRoom(`archive:${response.archive.id}`);
}

async function deleteRoomPermanently(key) {
  const room = roomByKey(key);
  if (!room) return;
  if (!window.confirm(tf("delete_room_confirm", { code: room.code }))) return;
  if (state.backend === "supabase") {
    const client = await supabaseClient();
    const { error } = await client.rpc("admin_delete_room", {
      target_room_id: room.id,
    });
    if (error) throw error;
  } else {
    if (state.readonlyAdmin) {
      state.notice = "Удаление комнаты недоступно в текущем режиме.";
      renderPreservingScroll();
      return;
    }
    const id = room.source === "archive" ? room.archiveId : room.id;
    await api(`/api/admin/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  state.watch = state.watch.filter(item => item !== key);
  if (state.detailKey === key) clearRoomDetail();
  saveWatch();
  state.notice = tf("room_deleted", { code: room.code });
  await refresh();
}

function userById(id) {
  return state.users.find(user => user.id === id) || null;
}

async function changeUserPassword(userId) {
  const user = userById(userId);
  if (!user) return;
  const password = window.prompt(`Новый пароль для ${user.name}`, "");
  if (password === null) return;
  const cleanPassword = password.trim();
  if (cleanPassword.length < 6) {
    state.notice = "Пароль должен быть не короче 6 символов.";
    renderPreservingScroll();
    return;
  }
  if (state.backend === "supabase") {
    const client = await supabaseClient();
    const { error } = await client.rpc("admin_set_user_password", {
      target_profile_id: userId,
      new_password: cleanPassword,
    });
    if (error) throw error;
    state.notice = `Пароль игрока ${user.name} изменён.`;
    await refresh();
    return;
  }
  if (state.readonlyAdmin) {
    state.notice = "Смена пароля игрока недоступна в текущем режиме.";
    renderPreservingScroll();
    return;
  }
  await api(`/api/admin/users/${encodeURIComponent(userId)}/password`, {
    method: "POST",
    body: { password: cleanPassword },
  });
  state.notice = `Пароль игрока ${user.name} изменён в админской базе.`;
  await refresh();
}

async function banPlayer(userId) {
  const user = userById(userId);
  if (!user) return;
  const reason = window.prompt(`Причина бана для ${user.name}`, "");
  if (reason === null) return;
  const cleanReason = reason.trim();
  if (state.backend === "supabase") {
    const client = await supabaseClient();
    const { error } = await client.rpc("admin_set_profile_ban", {
      target_profile_id: userId,
      should_ban: true,
      ban_reason: cleanReason,
    });
    if (error) throw error;
    state.notice = `Игрок ${user.name} забанен.`;
    await refresh();
    return;
  }
  if (state.readonlyAdmin) {
    state.notice = "Бан игрока недоступен в текущем режиме.";
    renderPreservingScroll();
    return;
  }
  await api(`/api/admin/users/${encodeURIComponent(userId)}/ban`, {
    method: "POST",
    body: { reason: cleanReason },
  });
  state.notice = `Игрок ${user.name} забанен.`;
  await refresh();
}

async function unbanPlayer(userId) {
  const user = userById(userId);
  if (!user) return;
  if (state.backend === "supabase") {
    const client = await supabaseClient();
    const { error } = await client.rpc("admin_set_profile_ban", {
      target_profile_id: userId,
      should_ban: false,
      ban_reason: "",
    });
    if (error) throw error;
    state.notice = `Игрок ${user.name} разбанен.`;
    await refresh();
    return;
  }
  if (state.readonlyAdmin) {
    state.notice = "Разбан игрока недоступен в текущем режиме.";
    renderPreservingScroll();
    return;
  }
  await api(`/api/admin/users/${encodeURIComponent(userId)}/unban`, { method: "POST" });
  state.notice = `Игрок ${user.name} разбанен.`;
  await refresh();
}

async function deletePlayer(userId) {
  const user = userById(userId);
  if (!user) return;
  const isGuestProfile = user.passwordState === "guest" || user.guest;
  const prompt = isGuestProfile
    ? `Удалить гостя ${user.name} из админ-панели?`
    : `Удалить игрока ${user.name}? Активные комнаты игрока будут закрыты.`;
  if (!window.confirm(prompt)) return;
  if (state.backend === "supabase") {
    const client = await supabaseClient();
    if (isGuestProfile) {
      const { error } = await client.rpc("admin_delete_guest", {
        target_guest_id: userId,
      });
      if (error) throw error;
      state.notice = `Гость ${user.name} удалён.`;
      await refresh();
      return;
    }
    const { error } = await client.rpc("admin_delete_profile", {
      target_profile_id: userId,
    });
    if (error) throw error;
    state.notice = `Игрок ${user.name} удалён.`;
    await refresh();
    return;
  }
  if (state.readonlyAdmin) {
    state.notice = "Удаление игрока недоступно в текущем режиме.";
    renderPreservingScroll();
    return;
  }
  await api(`/api/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE" });
  state.notice = `Игрок ${user.name} удалён.`;
  await refresh();
}

function newAdminMessageId(scope) {
  return `${scope}-${Date.now().toString(36)}-${cryptoRandomToken()}`;
}

function cryptoRandomToken() {
  const bytes = new Uint32Array(2);
  crypto.getRandomValues(bytes);
  return [...bytes].map(value => value.toString(36)).join("");
}

async function loadAdminThread({ renderAfter = true } = {}) {
  if (state.backend !== "supabase" || !state.selectedMessagePlayerId) {
    state.adminMessages = [];
    if (renderAfter) renderPreservingScroll();
    return;
  }
  state.messageLoading = true;
  if (renderAfter) renderPreservingScroll();
  const client = await supabaseClient();
  const { data, error } = await client
    .from("admin_player_messages")
    .select("id,admin_user_id,player_user_id,direction,subject,text,read_at,created_at")
    .eq("player_user_id", state.selectedMessagePlayerId)
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw error;
  state.adminMessages = data || [];
  state.messageLoading = false;
  const unread = state.adminMessages.filter(message => message.direction === "player" && !message.read_at).map(message => message.id);
  if (unread.length) {
    const readAt = new Date().toISOString();
    const { error: readError } = await client.from("admin_player_messages").update({ read_at: readAt }).in("id", unread);
    if (readError) throw readError;
    state.adminMessages = state.adminMessages.map(message => unread.includes(message.id) ? { ...message, read_at: readAt } : message);
    state.unreadAdminMessagesByPlayer = { ...state.unreadAdminMessagesByPlayer };
    delete state.unreadAdminMessagesByPlayer[state.selectedMessagePlayerId];
  }
  if (renderAfter) renderPreservingScroll();
}

async function sendAdminDirectMessage(form) {
  if (state.adminMessageSending) return;
  if (!state.selectedMessagePlayerId) throw new Error(t("choose_player"));
  const values = Object.fromEntries(new FormData(form).entries());
  state.adminMessageSending = true;
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    const client = await supabaseClient();
    const { error } = await client.rpc("admin_send_player_message", {
      target_profile_id: state.selectedMessagePlayerId,
      message_text: String(values.message || "").trim(),
      message_subject: String(values.subject || "").trim(),
      p_client_message_id: newAdminMessageId("direct"),
    });
    if (error) throw error;
    state.adminMessageDrafts.direct = { subject: "", message: "" };
    form.reset();
    state.notice = "Сообщение отправлено.";
    await loadAdminThread();
  } finally {
    state.adminMessageSending = false;
    if (button?.isConnected) button.disabled = false;
  }
}

async function sendAdminBroadcast(form) {
  if (state.adminBroadcastSending) return;
  const values = Object.fromEntries(new FormData(form).entries());
  const minRating = values.minRating === "" ? null : Number(values.minRating);
  const maxRating = values.maxRating === "" ? null : Number(values.maxRating);
  const expected = broadcastRecipientCount(values.minRating, values.maxRating);
  if (!expected) throw new Error("В выбранном диапазоне нет игроков.");
  if (!window.confirm(`Отправить сообщение ${expected} игрокам?`)) return;
  state.adminBroadcastSending = true;
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    const client = await supabaseClient();
    const { data, error } = await client.rpc("admin_send_broadcast", {
      message_text: String(values.message || "").trim(),
      message_subject: String(values.subject || "").trim(),
      p_min_rating: minRating,
      p_max_rating: maxRating,
      p_client_message_id: newAdminMessageId("broadcast"),
    });
    if (error) throw error;
    state.adminMessageDrafts.broadcast = { minRating: "", maxRating: "", subject: "", message: "" };
    form.reset();
    state.notice = `Рассылка отправлена. Получателей: ${Number(data?.recipientCount ?? data?.recipient_count ?? expected)}.`;
    renderPreservingScroll();
  } finally {
    state.adminBroadcastSending = false;
    if (button?.isConnected) button.disabled = false;
  }
}

document.addEventListener("submit", async event => {
  const form = event.target;
  if (!["admin-login", "admin-password", "admin-direct-message", "admin-broadcast"].includes(form.dataset.form)) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  try {
    if (form.dataset.form === "admin-direct-message") return await sendAdminDirectMessage(form);
    if (form.dataset.form === "admin-broadcast") return await sendAdminBroadcast(form);
    if (form.dataset.form === "admin-login") {
      return await submitAdminLogin(form, data);
    }
    if (form.dataset.form === "admin-password") {
      if (state.readonlyAdmin) throw new Error("Смена пароля администратора недоступна в режиме GitHub Pages.");
      if (String(data.newPassword || "") !== String(data.repeatPassword || "")) {
        throw new Error("Новый пароль и повтор не совпадают.");
      }
      await api("/api/admin/password", {
        method: "POST",
        body: {
          currentPassword: data.currentPassword,
          newPassword: data.newPassword,
        },
      });
      form.reset();
      state.adminPasswordOpen = false;
      state.notice = "Пароль администратора изменён.";
      await refresh();
    }
  } catch (error) {
    state.notice = adminAuthErrorMessage(error);
    render();
  }
});

document.addEventListener("click", async event => {
  const button = event.target.closest("button");
  if (!button) return;
  try {
    if (button.dataset.action === "toggle-password") {
      const input = button.closest(".password-field")?.querySelector("input");
      if (!input) return;
      const visible = input.type === "password";
      input.type = visible ? "text" : "password";
      button.setAttribute("aria-pressed", visible ? "true" : "false");
      button.setAttribute("aria-label", visible ? "Скрыть пароль" : "Показать пароль");
      button.setAttribute("title", visible ? "Скрыть пароль" : "Показать пароль");
      input.focus();
      return;
    }
    if (button.dataset.adminTheme) {
      applyAdminTheme(button.dataset.adminTheme);
      renderPreservingScroll();
      return;
    }
    if (button.dataset.adminLang) {
      applyAdminLang(button.dataset.adminLang);
      renderPreservingScroll();
      return;
    }
    if (button.dataset.action === "toggle-admin-password") {
      if (state.readonlyAdmin) {
        state.notice = "Смена пароля администратора недоступна в режиме GitHub Pages.";
        renderPreservingScroll();
        return;
      }
      state.adminPasswordOpen = !state.adminPasswordOpen;
      state.notice = "";
      renderPreservingScroll();
      return;
    }
    if (button.dataset.adminTab) {
      state.adminTab = button.dataset.adminTab;
      localStorage.setItem(TAB_KEY, state.adminTab);
      state.notice = "";
      renderPreservingScroll();
      return;
    }
    if (button.dataset.messagePlayer) {
      state.selectedMessagePlayerId = button.dataset.messagePlayer;
      state.adminTab = "messages";
      localStorage.setItem(TAB_KEY, state.adminTab);
      await loadAdminThread();
      return;
    }
    if (button.dataset.action === "refresh") {
      if (state.trainingLibraryRequest) state.trainingLibraryRequest.at = 0;
      state.learningCheckedAt = 0;
      state.pairedReport = undefined;
      await refresh();
    }
    if (button.dataset.action === "logout") {
      if (state.backend === "supabase") {
        const client = await supabaseClient();
        await client.auth.signOut();
      } else {
        await api("/api/admin/logout", { method: "POST" });
      }
      state.admin = null;
      state.detail = null;
      state.trainingLibrary = null;
      state.trainingLibraryRequest = null;
      state.learningEffects = undefined;
      state.learningCheckedAt = 0;
      state.pairedReport = undefined;
      render();
    }
    if (button.dataset.watch) {
      const key = button.dataset.watch;
      const wasWatched = state.watch.includes(key);
      state.watch = wasWatched ? state.watch.filter(item => item !== key) : [...state.watch, key];
      if (wasWatched && state.detailKey === key) clearRoomDetail();
      saveWatch();
      renderPreservingScroll();
    }
    if (button.dataset.open) await openRoom(button.dataset.open);
    if (button.dataset.review) {
      button.disabled = true;
      try { await reviewWatchedRoom(button.dataset.review); }
      finally { button.disabled = false; }
    }
    if (button.dataset.adminClose) await closeRoom(button.dataset.adminClose);
    if (button.dataset.adminDeleteRoom) await deleteRoomPermanently(button.dataset.adminDeleteRoom);
    if (button.dataset.userPassword) await changeUserPassword(button.dataset.userPassword);
    if (button.dataset.userBan) await banPlayer(button.dataset.userBan);
    if (button.dataset.userUnban) await unbanPlayer(button.dataset.userUnban);
    if (button.dataset.userDelete) await deletePlayer(button.dataset.userDelete);
    if (button.dataset.copy) {
      await copyToClipboard(button.dataset.copy);
      state.notice = "Скопировано.";
      renderPreservingScroll();
    }
    if (button.dataset.copyHash) {
      await copyToClipboard(button.dataset.copyHash);
      state.notice = "Хэш хода скопирован.";
      renderPreservingScroll();
    }
    if (button.dataset.action === "copy-game") {
      await copyToClipboard(gameProtocolText());
      state.notice = "Протокол партии скопирован.";
      renderPreservingScroll();
    }
  } catch (error) {
    state.notice = adminAuthErrorMessage(error);
    renderPreservingScroll();
  }
});

app.addEventListener("toggle", event => {
  const row = event.target;
  if (row.open && row.matches("[data-training-review]")) populateTrainingReview(row);
}, true);

document.addEventListener("change", event => {
  if (!event.target.matches("[data-message-player-select]")) return;
  state.selectedMessagePlayerId = event.target.value;
  loadAdminThread().catch(error => {
    state.notice = adminAuthErrorMessage(error);
    state.messageLoading = false;
    renderPreservingScroll();
  });
});

document.addEventListener("input", event => {
  const form = event.target.closest("form");
  const formName = form?.dataset.form;
  const draftName = formName === "admin-direct-message" ? "direct" : formName === "admin-broadcast" ? "broadcast" : "";
  if (draftName && event.target.name && Object.hasOwn(state.adminMessageDrafts[draftName], event.target.name)) {
    state.adminMessageDrafts[draftName][event.target.name] = event.target.value;
  }
  if (!event.target.matches("[data-broadcast-rating]")) return;
  const count = document.querySelector("[data-broadcast-count]");
  if (!form || !count) return;
  count.textContent = String(broadcastRecipientCount(form.minRating.value, form.maxRating.value));
});

function adminMessageEditorActive() {
  return Boolean(document.activeElement?.closest?.('[data-form="admin-direct-message"], [data-form="admin-broadcast"]'));
}

function markAdminScrollInteraction(event) {
  if (event.target?.closest?.(".history-admin, .chat-admin, [data-training-log]")) {
    adminScrollInteractionUntil = Date.now() + 8000;
  }
}

app.addEventListener("wheel", markAdminScrollInteraction, { passive: true });
app.addEventListener("touchstart", markAdminScrollInteraction, { passive: true });
app.addEventListener("touchmove", markAdminScrollInteraction, { passive: true });
app.addEventListener("pointerdown", markAdminScrollInteraction, { passive: true });

window.setInterval(() => {
  if (!state.admin || state.adminLoginPending || document.hidden || adminMessageEditorActive() || Date.now() < adminScrollInteractionUntil || autoRefreshInFlight) return;
  autoRefreshInFlight = true;
  refresh().catch(() => {}).finally(() => {
    autoRefreshInFlight = false;
  });
}, 5000);

loadMe().catch(error => {
  state.notice = adminAuthErrorMessage(error);
  render();
});
