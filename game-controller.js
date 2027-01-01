/* ───────────────────────────────────────────────────────
   game-controller.js — wires NarduGame engine + NarduBot to the room.html UI.
   Owns turn flow, animations, win screen, and rating updates.
   Reads URL params:  ?mode=bot|hotseat   ?opp=Name   ?oppR=number
   Starts with an opening roll: one die per side, higher die moves first.
   ─────────────────────────────────────────────────────── */

window.NarduController = (function () {

  /* ── public state mirror for the existing renderQuad/makePoint code ── */
  let state;
  let mode = 'bot';
  let practiceMode = false;
  let practiceGuideActive = false;
  let practiceTurns = 0;
  let practiceHold = false;
  let practiceBearOff = false;
  let practiceRollHash = '';
  let playerColor = 'white';
  let spectatorMode = false;
  let viewColor = 'white';
  let opponentName = 'Easy bot';
  let opponentRating = 900;
  // Display only. Never publish card data in game state or use it for scoring.
  let cardRoom = null;
  let botDifficulty = 'easy';
  let variant = 'long';
  let pending = null;            /* { from } — currently selected source point */
  let movePreview = null;        /* UI only, scoped to a single board position */
  let isAnimating = false;
  let isRolling = false;
  let fairDiceError = '';
  let botPlannerError = '';
  let activeNeuralDecisionId = '';
  let neuralDecisionSerial = 0;
  let fairDiceInFlight = false;
  let retryDiceNow = null;
  let autoRollTimer = null;
  let roomSettingsPending = false;
  let roomSettingsError = false;
  let roomDiceRollMode = 'auto';
  let individualAnimatedIds = new Set();
  let individualAnimationSerial = 0;
  let individualRollIntent = null;
  let individualAnimationPromise = Promise.resolve();
  let individualAnimationPending = false;
  let autoEndTimer = null;
  let undoneRoll = null; // Undo keeps the remainder of this roll under player control.
  let turnConfirmation = false;
  let onRender = null;           /* the existing renderQuad-chain renderer */
  let timers = [];
  let statTimer = null;
  let clockOffsetMs = 0;
  let clockWarningFor = null;
  let expiryCheckAt = 0;
  let continuationEpoch = null;
  let continuationRetry = null;
  let resignationChoice = null;
  let dragState = null;
  let suppressClickUntil = 0;
  let undoStack = [];
  let isChainingMove = false;
  let remoteCode = '';
  let remoteVersion = 0;
  let incomingMoveTarget = null;
  let remotePublishQueue = Promise.resolve();
  let remotePollTimer = null;
  let remoteResignation = null;
  let remoteResignationFailed = false;
  let isApplyingRemote = false;
  let botAnalysisReady = false;
  let botAnalysisDisabled = false;
  let botAnalysisOwnershipUnknown = false;
  let botAnalysisRestorePending = false;
  let botAnalysisRestoreError = '';
  let botAnalysisRestoreAbort = null;
  let botAnalysisConflictRedirected = false;
  let botAnalysisVersion = 0;
  let botAnalysisEnsurePromise = null;
  let botAnalysisEnsureGeneration = 0;
  let botAnalysisPublishQueue = Promise.resolve();
  let botAnalysisPublishActive = false;
  let botAnalysisPendingPublish = null;
  let botAnalysisPublishSerial = 0;
  let botAnalysisPublishWaiters = [];
  let botAnalysisStartupPromise = null;
  let botAnalysisStartupRetry = null;
  let botAnalysisStartupGeneration = 0;
  let longBotExperienceStartupPending = false;
  let botRatingPersistenceKey = null;
  let botTrainingArchivePending = false;
  let botTrainingArchiveDone = false;
  let botTrainingArchivePromise = Promise.resolve(true);
  let botGameFinalizePromise = Promise.resolve(true);
  let gameOverPublishPromise = null;
  let remoteAnimatedRollTokens = new Set();
  let remoteMoveSoundKeys = new Set();
  let remoteMoveSoundReady = false;
  let localRatingRecordedKey = null;
  let lastRatingResult = null;
  let ratingRetryKey = null;
  let ratingRetryCount = 0;
  let ratingRetryScheduled = false;
  let ratingPendingKey = null;
  let ratingSyncInFlight = null;
  let gameOverSoundKey = null;
  let botLearningRecordedKey = null;
  let rematchRestartToken = null;
  let rematchActionBusy = false;
  let rematchActionFailed = false;
  let gameOverActionStarted = null;
  let cubeBusy = false;
  let cubeBotResponseTimer = null;
  let botTurnActive = false;
  let botTurnGeneration = 0;
  let botTurnPlanPromise = null;
  let botTurnTimer = null;
  let botTurnScheduledAt = 0;
  let botTurnStartedAt = 0;
  let activeBotDecisionId = '';
  let fallbackBotDecisionSerial = 0;
  const ROOM_RELOAD_SNAPSHOT_KEY = 'narduh-room-reload-snapshot';
  const ROOM_PERSIST_SNAPSHOT_PREFIX = 'narduh-room-state:';
  const BOT_GAME_CONFIG_PREFIX = 'narduh-bot-game:';
  const CREATE_GAME_KEY = 'narduh-created-game';
  const ROOM_RELOAD_MAX_AGE_MS = 10 * 60 * 1000;
  const ROOM_PERSIST_MAX_AGE_MS = 96 * 60 * 60 * 1000;
  const ROOM_PERSIST_MAX_SNAPSHOTS = 8;
  const ROOM_PERSIST_SNAPSHOT_SCAN_LIMIT = 256;
  const ROOM_PERSIST_SNAPSHOT_PRUNE_LIMIT = 32;
  const ROOM_PERSIST_QUOTA_RECOVERY_REMOVALS = 4;
  const BOT_MEMORY_MAX_DECISIONS = 180;
  const LONG_BOT_LOCAL_CHECKPOINT_SCHEMA = 'long-local-telemetry-checkpoint-v1';
  const LONG_BOT_LOCAL_DECISION_MAX_BYTES = 8 * 1024;
  const LONG_BOT_LOCAL_LEDGER_MAX_BYTES = 768 * 1024;
  const LONG_BOT_LOCAL_DECISION_FEATURES = [
    'primeRunBefore', 'primeRunAfter', 'primeScoreBefore', 'opponentMoveBlockBefore', 'opponentMoveBlockGain',
    'headLandingBreak', 'latentFenceExposureDelta', 'fenceClosureDelta', 'escapeGatewayDelta',
    'homeShuffleMoves', 'koksRescueOpportunity', 'missedKoksRescue',
    'offGain', 'homeGain', 'pipGain', 'headGain', 'outsideReduction', 'startZoneBefore',
    'startZoneAfter', 'startZoneReduction', 'bearOffMoves',
    'boardModelLessonApplied', 'experienceChangedDecision',
  ];
  const longBotLocalDecisionCache = new WeakMap();
  const LONG_BOT_REPLAY_EXPERIENCE_MAX_PATTERNS = 1024;
  const LONG_BOT_REPLAY_EXPERIENCE_MAX_CHARS = 512 * 1024;
  const OPENING_RESULT_PAUSE_MS = 2600;
  const MOVE_SOUND_SETTLE_MS = 210;
  const BEAR_OFF_SOUND_SETTLE_MS = 190;
  const GAME_OVER_SOUND_GAP_MS = 260;
  const WILDBG_ANALYSIS_TIMEOUT_MS = 30000;
  const LONG_BOT_WORKER_TIMEOUT_MS = 8000;
  const LONG_BOT_WORKER_FAILURES = new Set([
    'worker-unavailable', 'worker-engine-unavailable', 'worker-timeout',
    'worker-transport-error', 'worker-provenance-mismatch', 'worker-invalid-plan',
    'worker-planning-error',
  ]);
  const BOT_TURN_STALE_MS = 15000;
  const DICE_VISUAL_TIMEOUT_MS = 1600;
  const CHECKER_VISUAL_TIMEOUT_MS = 1800;
  const LONG_BOT_EXPERIENCE_LOAD_TIMEOUT_MS = 8000;
  const LONG_BOT_EXPERIENCE_LOAD_ATTEMPTS = 2;
  const NEURAL_TEACHER_EXPERIENCE_WAIT_MS = 900;
  const NEURAL_TEACHER_GUARD_SCHEMA = 'long-neural-hard-teacher-guard-v1';
  const NEURAL_TEACHER_POLICY_IMPLEMENTATION_ID = '4aede916c0f3a219e84582d3a8277f50b1041d6b7ae541bff7b807c42c82f526';
  // Runtime IDs are admitted only after exact source compatibility review.
  // The persisted guard ID above remains the frozen neural-room contract; it
  // must not be relabelled as a new model or new playing-strength evidence.
  const NEURAL_TEACHER_RUNTIME_POLICY_IMPLEMENTATION_ID = '6109e41cae1c8711aed43c7e2f104d621beab314c0e6bcdf277901b2f0c4d690';
  const NEURAL_TEACHER_TACTICAL_POLICY_IMPLEMENTATION_ID = '6c8c2e58287d73f855e4bb5b34fcee4f1e4eec91bb4c2c927370f50ad781fe89';
  const NEURAL_TEACHER_PREVIOUS_JSYS_POLICY_IMPLEMENTATION_ID = '541f4c011df371fe8201de56edd189d49ab40c18bf216c2c4b3dc080cf0733aa';
  const NEURAL_TEACHER_COMPLETE_JSYS_POLICY_IMPLEMENTATION_ID = '904e7062dcb499ed120ab92d3818e1b77227d5df51c8dfdb55d05f238ba52d6a';
  const NEURAL_TEACHER_PREVIOUS_LIVE_POLICY_IMPLEMENTATION_ID = 'c64f47e25f0580f7a42f11c0adf01b42bf60739a4c925039ed33c4d7339049b9';
  const NEURAL_TEACHER_PREVIOUS_CAUSAL_POLICY_IMPLEMENTATION_ID = 'f86ffd7312a574935eaa4dc158aee777336762cd22e701143fa732d86f7a05f2';
  const NEURAL_TEACHER_CURRENT_POLICY_IMPLEMENTATION_ID = '5cc8ff5d3120c3afd257e7cd1a17827814ef3896b20c316f778a6863d12768a0';
  const NEURAL_TEACHER_START_ZONE_ANALYSIS_POLICY_IMPLEMENTATION_ID = '68d4a4f645374a29af252518d4391ddebe7ea200973aeb3852446be2e54a251d';
  const NEURAL_TEACHER_SEPARATED_RACE_POLICY_IMPLEMENTATION_ID = '5b13ec7702cf503c2fee59c3b5b99ca5de630060eb6df03732ab6de4b221a605';
  const NEURAL_TEACHER_OPENING_SUPPORT_POLICY_IMPLEMENTATION_ID = '944b8a98e0e1d75e54ad6a1f89dd915570332ecf06cf29ad1f51ff3307fd4bc3';
  const NEURAL_TEACHER_FIRST_ENTRY_FENCE_DEFENSE_POLICY_IMPLEMENTATION_ID = 'd3065eed7070f4fa763065b58f010bb5823b6830d6fb6f8a6bc3fc692056a109';
  const NEURAL_TEACHER_CONTACT_FENCE_DEFENSE_POLICY_IMPLEMENTATION_ID = '91355600fc8e60029a6093941996c462a73785ba6ffc90318ec4b596de4e7dac';
  const NEURAL_TEACHER_QUARTER_GEOMETRY_POLICY_IMPLEMENTATION_ID = 'd33a1c6219a986aee5e64312d233fa38db5aeb86e84aa13e6cd3578918d38306';
  const NEURAL_TEACHER_ADAPTIVE_COUNTERPLAY_POLICY_IMPLEMENTATION_ID = '1aebb4b1b4ef8cf9fe02f86748d8dc3a9f41376710ac74b475f3b30011821946';
  // A live production load has legitimately taken almost seven seconds.  Do
  // not freeze an empty session until both bounded loader attempts can finish.
  // Restored frozen sessions take the separate immediate/deferred path below.
  const LONG_BOT_EXPERIENCE_STARTUP_WAIT_MS =
    LONG_BOT_EXPERIENCE_LOAD_TIMEOUT_MS * LONG_BOT_EXPERIENCE_LOAD_ATTEMPTS + 500;
  // The Supabase loader may spend 5 s on each of two CDNs before a room read
  // can begin. Keep restore bounded, but long enough for that fallback path.
  const BOT_ANALYSIS_RESTORE_TIMEOUT_MS = 12000;
  const BOT_ANALYSIS_RESTORE_RETRY_DELAY_MS = 400;
  const BOT_ANALYSIS_ENSURE_TIMEOUT_MS = 5000;
  const BOT_ANALYSIS_WRITE_TIMEOUT_MS = 5000;
  // Covers drain + ownership confirmation + the first authoritative final write.
  const BOT_GAME_EXIT_WAIT_MS = 12500;
  const BOT_ANALYSIS_DRAIN_TIMEOUT_MS = 1200;
  const PLAYER_AUTO_END_UNDO_MS = 550;
  const FORCED_MOVE_PAUSE_MS = 300;
  const NO_MOVES_NOTICE_MS = 1200;
  const NEXT_ROLL_DELAY_MS = 20;
  let gameplaySoundBusyUntil = 0;
  const UI_TEXT = {
    ru: {
      doubling_cube: 'Куб удвоения', cube_off: 'Без куба', cube_on: 'С кубом',
      cube_roll_hint: 'С ботом — бросок по кнопке. Между игроками с автоброском можно предложить куб во время хода соперника.',
      cube_offer: 'Предложить удвоение', cube_take: 'Принять куб удвоения', cube_drop: 'Сдаться',
      cube_wait: 'Соперник решает, принять ли куб удвоения', cube_prompt: 'Соперник предлагает куб удвоения',
      cube_points: 'Очки', cube_stake: 'Ставка', cube_crawford: 'Кроуфорд: куб недоступен в этой партии',
      cube_owner: 'Владелец куба', cube_center: 'Куб в центре', cube_before_roll: 'Предложите удвоение или бросьте кубики',
      match_finished: 'Итог матча',
      last_game_points: 'За последнюю партию',
      cube_dead: 'Удвоение недоступно: ставки {value} уже достаточно для победы в матче до {target} очков.',

      bot_easy: 'Бот лёгкий',
      bot_medium: 'Бот средний',
      bot_hard: 'Бот',
      bot_hard_neuro: 'Бот-нейро',
      waiting_opponent: 'Ожидание соперника',
      opponent: 'Соперник',
      guest: 'Гость',
      you: 'Вы',
      side_white: 'Белые',
      side_dark: 'Тёмные',
      unrated: 'Без рейтинга',
      undo_last_title: 'Отменить последний ход',
      no_undo_title: 'Нет хода для отмены',
      resign_title: 'Сдаться',
      resign_game: 'Сдаться в этой партии', resign_match: 'Сдаться во всём матче',
      resign_score: 'Счёт после сдачи партии — {white} : {dark}', resign_cancel: 'Продолжить игру',
      resign_ends: 'Сдача этой партии завершит матч.',
      next_game: 'Следующая партия', next_retry: 'Повторить сохранение',
      clock_main: 'Идёт основное время', clock_expired: 'Время вышло', clock_delay: 'На ход',
      crawford: 'Кроуфорд',
      cannot_resign_title: 'Сдаться сейчас нельзя',
      resigning: 'Подтверждаем сдачу на сервере…',
      resign_failed: 'Сдача не подтверждена. Нажмите «Сдаться» ещё раз.',
      dice_wait_opponent: 'Ожидание соперника',
      dice_opening_board: 'Розыгрыш первого хода на доске…',
      dice_opening_rolling: 'Кубики стартового броска катятся по доске…',
      dice_opponent_turn: 'Ход соперника',
      dice_your_first: 'Ваш первый ход',
      dice_auto_roll: 'Кубики бросаются автоматически…',
      dice_manual_roll: 'Нажмите «Бросить кубики» под доской',
      roll_dice: 'Бросить кубики',
      roll_own_die: 'Бросить свой кубик',
      opening_wait_other_die: 'Ваш кубик брошен. Ждём кубик соперника',
      opening_roll_own_die: 'Для первого хода бросьте свой кубик',
      opening_tie: 'Выпало поровну. Каждый игрок бросает свой кубик ещё раз',
      opening_press_own_die: 'Нажмите «Бросить свой кубик» под доской',
      opening_press_dice: 'Нажмите «Бросить кубики» под доской',
      opening_wait_host: 'Ждём броска создателя комнаты',
      bot_initial: 'Б',
      roll_dice_busy: 'Бросаем…',
      room_settings_failed: 'Не удалось загрузить настройки партии',
      retry_settings: 'Повторить',
      turn_confirm: 'Подтвердите ход',
      practice_paused: 'Пауза · пробная партия',
      dice_done: 'Ход завершён',
      dice_no_moves: 'Нет доступных ходов',
      turn_first: 'Первый ход',
      turn_auto_roll: 'Автобросок кубиков',
      turn_your: 'Ваш ход',
      turn_waiting: 'Ждём подключения соперника',
      turn_opening: 'Определяем право первого хода',
      turn_your_first_roll: 'Ваш первый ход: бросаем кубики',
      turn_opening_dice_move: 'Ваш первый ход: используйте стартовые кубики',
      turn_your_roll: 'Ваш ход: бросаем кубики',
      turn_your_manual_roll: 'Ваш ход: нажмите «Бросить кубики»',
      turn_choose_move: 'Ваш ход: выберите шашку',
      turn_choose_point: 'Выберите пункт',
      turn_point_or_tray: 'Выберите пункт или лоток',
      turn_tap_tray: 'Нажмите на лоток',
      turn_use_more_dice: 'На этом броске нужно сделать {count} хода. Например, {moves}.',
      turn_no_moves: 'Доступных ходов нет',
      turn_played: 'Ход выполнен',
      blocked_roll: 'Нет ходов',
      turn_forced: 'Автоход',
      turn_other: 'Ходит {name}',
      turn_watching: 'Ход: {name}',
      turn_roll_for: '{name}: бросаем кубики',
      turn_move_for: '{name}: выберите шашку',
      turn_complete: 'Партия завершена',
      turn_finished: 'Партия завершена: победил {winner}',
      history_wait_opening: 'Ожидаем стартовый бросок',
      history_wait_opening_sub: 'Оба игрока бросят по одному кубику.',
      history_room_created: 'Комната создана',
      history_code_wait: 'код {code} — ожидаем подключения соперника',
      history_opening_roll: 'Стартовый бросок',
      history_first_turn: 'первый ход',
      history_rerolls: ', перебросов: {count}',
      history_first_move: 'Первый ход',
      history_starting_dice: 'кубики первого хода {roll}',
      history_rolls: '{name} бросает',
      history_connection_lost: 'Соединение потеряно',
      history_victory: 'победа: {winner}',
      history_leaves: '{name} покидает комнату',
      history_resigns: '{name} сдаётся',
      history_moves: '{name} ходит',
      history_die: 'кубик {die}',
      borne_off: 'снято',
      copy_sha: 'Скопировать SHA-256',
      copy: 'Копировать',
      copied: 'Скопировано',
      not_copied: 'Не скопировано',
      bear_locked_title: 'Снятие станет доступно, когда все ваши шашки будут в доме.',
      bear_can_title: 'Снять выбранную шашку с доски',
      bear_pick_title: 'Выберите шашку в доме, которую можно снять по значениям кубиков.',
      mars: 'Марс',
      koks: 'Кокс',
      rematch_again: 'Ещё партия',
      rematch_again_question: 'Ещё партия?',
      lobby: 'В лобби',
      rematch_sent: 'Запрос отправлен. Ждём ответ соперника.',
      rematch_offer: 'Соперник предлагает: Ещё партия?',
      rematch_declined: 'Соперник отказался от новой партии.',
      rematch_unavailable: 'Соперник уже вышел из комнаты. Повторная игра недоступна.',
      rematch_check_failed: 'Не удалось проверить повторную игру. Повторите попытку.',
      rematch_starting: 'Начинаем новую партию...',
      rating_pending: 'Ожидаем подтверждения рейтинга…',
      rating_retry: 'Повторить проверку рейтинга',
      preparing: 'Подготовка',
      restore_failed: 'Не удалось открыть сохранённую партию. Нажмите «Обновить».',
      yes: 'Да',
      no: 'Нет',
      white_won: 'Победили Белые',
      dark_won: 'Победили Тёмные',
      win: 'Победа!',
      lose: 'Поражение',
      pips_done: '{pips} пипов пройдено',
      point_one: 'очко', point_few: 'очка', point_many: 'очков', point_other: 'очка',
    },
    en: {
      doubling_cube: 'Doubling cube', cube_off: 'Without cube', cube_on: 'With cube',
      cube_roll_hint: 'Bot games use the roll button. With automatic rolls between players, you can offer the cube during the opponent’s turn.',
      cube_offer: 'Offer a double', cube_take: 'Accept doubling cube', cube_drop: 'Resign',
      cube_wait: 'Your opponent is deciding whether to accept the cube', cube_prompt: 'Your opponent offers a double',
      cube_points: 'Points', cube_stake: 'Stake', cube_crawford: 'Crawford: no doubling in this game',
      cube_owner: 'Cube owner', cube_center: 'Centered cube', cube_before_roll: 'Offer a double or roll the dice',
      match_finished: 'Final match score',
      last_game_points: 'Last game',
      cube_dead: 'Doubling is unavailable: the current stake of {value} already suffices to win this match to {target}.',

      bot_easy: 'Easy bot',
      bot_medium: 'Medium bot',
      bot_hard: 'Bot',
      bot_hard_neuro: 'Neural bot',
      waiting_opponent: 'Waiting for opponent',
      opponent: 'Opponent',
      guest: 'Guest',
      you: 'You',
      side_white: 'White',
      side_dark: 'Dark',
      unrated: 'Unrated',
      undo_last_title: 'Undo the last move',
      no_undo_title: 'No move to undo',
      resign_title: 'Resign',
      resign_game: 'Resign this game', resign_match: 'Resign the entire match',
      resign_score: 'Score after resigning this game — {white} : {dark}', resign_cancel: 'Continue playing',
      resign_ends: 'Resigning this game will end the match.',
      next_game: 'Next game', next_retry: 'Retry saving',
      clock_main: 'Main time is running', clock_expired: 'Time expired', clock_delay: 'Turn delay',
      crawford: 'Crawford',
      cannot_resign_title: 'You cannot resign right now',
      resigning: 'Confirming resignation with the server…',
      resign_failed: 'Resignation was not confirmed. Try again.',
      dice_wait_opponent: 'Waiting for opponent',
      dice_opening_board: 'Rolling for the first move on the board…',
      dice_opening_rolling: 'Opening dice are rolling on the board…',
      dice_opponent_turn: 'Opponent turn',
      dice_your_first: 'Your first move',
      dice_auto_roll: 'Dice roll automatically…',
      dice_manual_roll: 'Press “Roll dice” below the board',
      roll_dice: 'Roll dice',
      roll_own_die: 'Roll my die',
      opening_wait_other_die: 'Your die is rolled. Waiting for the opponent’s die',
      opening_roll_own_die: 'Roll your own die for the first move',
      opening_tie: 'A tie. Each player rolls their own die again',
      opening_press_own_die: 'Press “Roll my die” below the board',
      opening_press_dice: 'Press “Roll dice” below the board',
      opening_wait_host: 'Waiting for the host to roll',
      bot_initial: 'B',
      roll_dice_busy: 'Rolling…',
      room_settings_failed: 'Could not load match settings',
      retry_settings: 'Retry',
      turn_confirm: 'Confirm your turn',
      practice_paused: 'Practice game paused',
      dice_done: 'Move finished',
      dice_no_moves: 'No available moves',
      turn_first: 'First move',
      turn_auto_roll: 'Auto-roll dice',
      turn_your: 'Your turn',
      turn_waiting: 'Waiting for opponent to connect',
      turn_opening: 'Determining who moves first',
      turn_your_first_roll: 'Your first move: rolling dice',
      turn_opening_dice_move: 'Your first move: use the opening dice',
      turn_your_roll: 'Your turn: rolling dice',
      turn_your_manual_roll: 'Your turn: press “Roll dice”',
      turn_choose_move: 'Your turn: choose a checker',
      turn_choose_point: 'Choose a point',
      turn_point_or_tray: 'Choose a point or the tray',
      turn_tap_tray: 'Tap the tray',
      turn_use_more_dice: 'You must play {count} moves on this roll. Try {moves}.',
      turn_no_moves: 'No available moves',
      turn_played: 'Move completed',
      blocked_roll: 'No moves',
      turn_forced: 'Automatic move',
      turn_other: '{name} is moving',
      turn_watching: 'Turn: {name}',
      turn_roll_for: '{name}: rolling dice',
      turn_move_for: '{name}: choose a checker',
      turn_complete: 'Game over',
      turn_finished: 'Game over: {winner} won',
      history_wait_opening: 'Waiting for the opening roll',
      history_wait_opening_sub: 'Both players will roll one die.',
      history_room_created: 'Room created',
      history_code_wait: 'code {code} — waiting for opponent to connect',
      history_opening_roll: 'Opening roll',
      history_first_turn: 'first move',
      history_rerolls: ', rerolls: {count}',
      history_first_move: 'First move',
      history_starting_dice: 'first-move dice {roll}',
      history_rolls: '{name} rolls',
      history_connection_lost: 'Connection lost',
      history_victory: 'winner: {winner}',
      history_leaves: '{name} leaves the room',
      history_resigns: '{name} resigns',
      history_moves: '{name} moves',
      history_die: 'die {die}',
      borne_off: 'borne off',
      copy_sha: 'Copy SHA-256',
      copy: 'Copy',
      copied: 'Copied',
      not_copied: 'Not copied',
      bear_locked_title: 'Bearing off becomes available when all your checkers are home.',
      bear_can_title: 'Bear the selected checker off the board',
      bear_pick_title: 'Select a checker in your home board that can be borne off with the dice.',
      mars: 'Mars',
      koks: 'Cox',
      rematch_again: 'Another game',
      rematch_again_question: 'Another game?',
      lobby: 'To lobby',
      rematch_sent: 'Request sent. Waiting for opponent response.',
      rematch_offer: 'Opponent offers: another game?',
      rematch_declined: 'Opponent declined a new game.',
      rematch_unavailable: 'Your opponent has left the room. Another game is unavailable.',
      rematch_check_failed: 'Could not check the rematch. Please try again.',
      rematch_starting: 'Starting a new game...',
      rating_pending: 'Waiting for the confirmed rating…',
      rating_retry: 'Check rating again',
      preparing: 'Preparing',
      restore_failed: 'Could not open the saved game. Select Refresh.',
      yes: 'Yes',
      no: 'No',
      white_won: 'White won',
      dark_won: 'Dark won',
      win: 'Victory!',
      lose: 'Defeat',
      pips_done: '{pips} pips moved',
      point_one: 'point', point_other: 'points',
    },
  };
  const NAME_KEYS = {
    'Бот лёгкий': 'bot_easy',
    'Easy bot': 'bot_easy',
    'Бот средний': 'bot_medium',
    'Medium bot': 'bot_medium',
    'Бот': 'bot_hard',
    'Bot': 'bot_hard',
    'Бот-нейро': 'bot_hard_neuro',
    'Neural bot': 'bot_hard_neuro',
    'Ожидание соперника': 'waiting_opponent',
    'Waiting for opponent': 'waiting_opponent',
    'Соперник': 'opponent',
    'Opponent': 'opponent',
    'Гость': 'guest',
    'Guest': 'guest',
  };
  const MESSAGE_KEYS = {
    'Соединение потеряно': 'history_connection_lost',
    'Connection lost': 'history_connection_lost',
  };

  function lang() {
    return localStorage.getItem('narduh-lang') === 'en' ? 'en' : 'ru';
  }

  function tr(key, vars = {}) {
    const pack = UI_TEXT[lang()] || UI_TEXT.ru;
    let text = pack[key] ?? UI_TEXT.ru[key] ?? key;
    Object.entries(vars).forEach(([name, value]) => {
      text = text.replaceAll(`{${name}}`, value);
    });
    return text;
  }

  function localizedName(name) {
    const key = NAME_KEYS[String(name || '')];
    if (typeof key !== 'string' || (key.startsWith('bot_') && mode !== 'bot')) return name;
    return tr(key);
  }

  function localizedMessage(message) {
    if (!message) return '';
    return tr(MESSAGE_KEYS[String(message)] || '') || message;
  }

  function sideName(color) {
    return color === 'white' ? tr('side_white') : tr('side_dark');
  }

  function setRenderer(fn) { onRender = fn; }

  function getState() { return state; }

  function roomReloadSignature() {
    return `${location.pathname}${location.search}`;
  }

  function roomPersistentSnapshotKey(signature = roomReloadSignature()) {
    return `${ROOM_PERSIST_SNAPSHOT_PREFIX}${signature}`;
  }

  function cloneStateForRestore(source) {
    return JSON.parse(JSON.stringify(source || {}));
  }

  function buildRoomSnapshot() {
    if (!state || state.phase === 'waiting') return false;
    try {
      syncTurnClock();
      return {
        v: 1,
        at: Date.now(),
        signature: roomReloadSignature(),
        mode,
        playerColor,
        roomCode: remoteCode || state.roomCode || '',
        // writeRoomSnapshot serializes synchronously before returning. Avoid
        // serializing/parsing the entire archive just to serialize it again;
        // both storage tiers still receive one identical detached JSON text.
        state: {
          ...state,
          analysis: roomSnapshotAnalysis(),
          selected: null,
          hints: [],
          fullHints: [],
        },
      };
    } catch {
      return null;
    }
  }

  function localDecisionCheckpoint(decision) {
    if (!decision || typeof decision !== 'object') return null;
    const { execution, selected, replayInput, stateSnapshotV2 } = decision;
    const cached = longBotLocalDecisionCache.get(decision);
    if (cached && cached.execution === execution) return cached.checkpoint;
    if (decision.source !== 'engine' || decision.actor === 'opponent'
      || decision.fallback === true || decision.fallbackReason
      || decision.engineVersion !== 'long-analytic-v35'
      || typeof decision.id !== 'string' || !decision.id
      || !/^lb4-[a-f0-9]{8}$/.test(decision.positionId || '')
      || stateSnapshotV2?.schema !== 'long-state-v2' || stateSnapshotV2.variant !== 'long'
      || stateSnapshotV2.phase !== 'move' || stateSnapshotV2.turnMoves?.length !== 0
      || stateSnapshotV2.turn !== decision.color || !stateSnapshotV2.points
      || !Array.isArray(stateSnapshotV2.dice) || botDecisionPositionId(stateSnapshotV2) !== decision.positionId
      || !/^lbs2-[a-f0-9]{8}$/.test(decision.stateFingerprintV2 || '')
      || replayInput?.schema !== 'long-shadow-replay-input-v1'
      || replayInput.engineVersion !== decision.engineVersion
      || replayInput.stateFingerprintV2 !== decision.stateFingerprintV2
      || !/^lbe8-[a-f0-9]{8}$/.test(decision.experienceFingerprint || '') || decision.experienceFrozen !== true
      || replayInput.experienceFingerprint !== decision.experienceFingerprint
      || replayInput.experienceSize !== decision.experienceSize || replayInput.experienceFrozen !== true
      || !replayInput.runtime?.strategyProfile || !Number.isSafeInteger(replayInput.runtime.maxCandidates)
      || !Number.isSafeInteger(replayInput.runtime.analysisNodeBudget)
      || execution?.complete !== true || execution.fallback !== false || execution.substituted !== false
      || (Array.isArray(execution.substitutions) && execution.substitutions.length)
      || execution.selectedMatchesExecuted !== true || !selected?.after?.points
      || !execution.executed?.after?.points || !Array.isArray(selected.moves)
      || selected.moves.length < 1 || selected.moves.length > 4
      || !Array.isArray(execution.executed.moves) || execution.executed.moves.length !== selected.moves.length
      || !selected.experience?.contextKey || !selected.experience?.actionKey
      || execution.executedActionKey !== selected.experience.actionKey
      || botExecutionBoardKey(selected.after) !== botExecutionBoardKey(execution.executed.after)
      || JSON.stringify(canonicalBotExecutionMoves(selected.moves))
        !== JSON.stringify(canonicalBotExecutionMoves(execution.executed.moves))) return null;

    // Preserve the actual selection and execution separately for native replay.
    // The local snapshot is a recovery copy and carries no alternative cohort.
    const tactical = selected.tactical;
    const row = {
      id: decision.id,
      positionId: decision.positionId,
      source: decision.source,
      at: decision.at,
      engineVersion: decision.engineVersion,
      policyImplementationId: decision.policyImplementationId,
      color: decision.color,
      dice: decision.dice,
      position: decision.position,
      choiceCount: decision.choiceCount,
      stateSnapshotV2,
      stateFingerprintV2: decision.stateFingerprintV2,
      experienceFingerprint: decision.experienceFingerprint,
      experienceSize: decision.experienceSize,
      experienceFrozen: decision.experienceFrozen,
      ...(Number.isSafeInteger(decision.planningElapsedMs) && decision.planningElapsedMs >= 0
        ? { planningElapsedMs: decision.planningElapsedMs } : {}),
      experience: decision.experience && {
        contextKey: decision.experience.contextKey,
        actionKey: decision.experience.actionKey,
      },
      replayInput: {
        schema: replayInput.schema,
        stateFingerprintV2: replayInput.stateFingerprintV2,
        engineVersion: replayInput.engineVersion,
        experienceFingerprint: replayInput.experienceFingerprint,
        experienceSize: replayInput.experienceSize,
        experienceFrozen: replayInput.experienceFrozen,
        runtime: replayInput.runtime,
      },
      selected: {
        moves: selected.moves,
        after: selected.after,
        // Preserve the native curriculum signals and mechanical teacher inputs.
        features: Object.fromEntries(LONG_BOT_LOCAL_DECISION_FEATURES
          .filter(key => Number.isFinite(selected.features?.[key]))
          .map(key => [key, selected.features[key]])),
        tactical: tactical && {
          distributionComplete: tactical.distributionComplete,
          recoveryDistributionComplete: tactical.recoveryDistributionComplete,
          continuationCoverageComplete: tactical.continuationCoverageComplete,
        },
        experience: { contextKey: selected.experience.contextKey, actionKey: selected.experience.actionKey },
        experienceAdjustment: selected.experienceAdjustment,
      },
      execution: {
        complete: execution.complete,
        fallback: execution.fallback,
        substituted: execution.substituted,
        selectedMatchesExecuted: execution.selectedMatchesExecuted,
        executedActionKey: execution.executedActionKey,
        executed: execution.executed,
        historyAnchor: execution.historyAnchor,
      },
    };
    const bytes = new TextEncoder().encode(JSON.stringify(row)).length;
    const checkpoint = bytes <= LONG_BOT_LOCAL_DECISION_MAX_BYTES ? { row, bytes } : null;
    longBotLocalDecisionCache.set(decision, { execution, checkpoint });
    return checkpoint;
  }

  function roomSnapshotAnalysis() {
    const analysis = state.analysis;
    const memory = analysis?.botMemory;
    if (mode !== 'bot' || variant !== 'long' || botDifficulty !== 'hard' || !remoteCode
      || state.winner || state.phase === 'over' || memory?.engineVersion !== 'long-analytic-v35'
      || !Array.isArray(memory.decisions)) return analysis;
    const decisions = [];
    let bytes = 2;
    for (const decision of memory.decisions.slice(-BOT_MEMORY_MAX_DECISIONS)) {
      const checkpoint = localDecisionCheckpoint(decision);
      if (!checkpoint || bytes + checkpoint.bytes + 1 > LONG_BOT_LOCAL_LEDGER_MAX_BYTES) continue;
      decisions.push(checkpoint.row);
      bytes += checkpoint.bytes + 1;
    }
    return { ...analysis, botMemory: { ...memory, decisions,
      telemetryCheckpoint: LONG_BOT_LOCAL_CHECKPOINT_SCHEMA } };
  }

  function roomSnapshotStorageError(error) {
    const name = String(error?.name || '');
    const message = String(error?.message || '');
    const code = Number(error?.code);
    if (
      name === 'QuotaExceededError' ||
      name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      code === 22 ||
      code === 1014 ||
      /quota/i.test(message)
    ) return 'quota-exceeded';
    return (name || 'storage-error').slice(0, 64);
  }

  function recordRoomSnapshotPersistence(details) {
    if (!state || typeof state !== 'object') return;
    if (!state.analysis || typeof state.analysis !== 'object' || Array.isArray(state.analysis)) {
      state.analysis = {};
    }
    state.analysis.roomSnapshotPersistence = {
      at: Date.now(),
      status: details.status,
      sessionSaved: details.sessionSaved,
      persistentSaved: details.persistentSaved,
      retried: details.retried,
      pruned: details.pruned,
      error: details.error || '',
    };
  }

  function roomSnapshotEntries(preserveKey = '') {
    const entries = [];
    try {
      const length = Math.min(
        ROOM_PERSIST_SNAPSHOT_SCAN_LIMIT,
        Math.max(0, Number(localStorage.length) || 0),
      );
      for (let index = 0; index < length; index += 1) {
        const key = localStorage.key(index);
        if (!key || key === preserveKey || !key.startsWith(ROOM_PERSIST_SNAPSHOT_PREFIX)) continue;
        let at = 0;
        let valid = false;
        try {
          const snapshot = JSON.parse(localStorage.getItem(key) || 'null');
          at = Number(snapshot?.at) || 0;
          valid = Boolean(snapshot?.state && at > 0);
        } catch {}
        entries.push({ key, at, valid });
      }
    } catch {}
    return entries;
  }

  function pruneRoomSnapshots({ preserveKey = '', quotaRecovery = false } = {}) {
    const now = Date.now();
    const entries = roomSnapshotEntries(preserveKey);
    const oldestFirst = entries.slice().sort((left, right) => left.at - right.at);
    const removable = new Set();

    oldestFirst.forEach(entry => {
      if (!entry.valid || now - entry.at > ROOM_PERSIST_MAX_AGE_MS) removable.add(entry.key);
    });

    const validNewestFirst = entries
      .filter(entry => entry.valid && !removable.has(entry.key))
      .sort((left, right) => right.at - left.at);
    const otherSnapshotLimit = Math.max(0, ROOM_PERSIST_MAX_SNAPSHOTS - 1);
    validNewestFirst.slice(otherSnapshotLimit).forEach(entry => removable.add(entry.key));

    if (quotaRecovery) {
      for (const entry of oldestFirst) {
        if (removable.size >= ROOM_PERSIST_QUOTA_RECOVERY_REMOVALS) break;
        removable.add(entry.key);
      }
    }

    let removed = 0;
    for (const key of removable) {
      if (removed >= ROOM_PERSIST_SNAPSHOT_PRUNE_LIMIT) break;
      try {
        localStorage.removeItem(key);
        removed += 1;
      } catch {}
    }
    return removed;
  }

  function setRoomSnapshot(storage, key, json, retryQuota) {
    try {
      storage.setItem(key, json);
      return { ok: true, retried: false, error: '' };
    } catch (error) {
      const firstError = roomSnapshotStorageError(error);
      if (firstError !== 'quota-exceeded') {
        return { ok: false, retried: false, error: firstError };
      }
      try {
        retryQuota?.();
        storage.setItem(key, json);
        return { ok: true, retried: true, error: '' };
      } catch (retryError) {
        return {
          ok: false,
          retried: true,
          error: roomSnapshotStorageError(retryError),
        };
      }
    }
  }

  function writeRoomSnapshot({ session = false, persistent = true } = {}) {
    if (practiceMode) return false;
    const snapshot = buildRoomSnapshot();
    if (!snapshot) return false;
    let json;
    try {
      json = JSON.stringify(snapshot);
    } catch (error) {
      recordRoomSnapshotPersistence({
        status: 'failed',
        sessionSaved: false,
        persistentSaved: false,
        retried: false,
        pruned: 0,
        error: roomSnapshotStorageError(error),
      });
      return false;
    }

    let pruned = 0;
    let sessionResult = { ok: false, retried: false, error: '' };
    let persistentResult = { ok: false, retried: false, error: '' };
    if (session) {
      sessionResult = setRoomSnapshot(
        sessionStorage,
        ROOM_RELOAD_SNAPSHOT_KEY,
        json,
        () => {},
      );
    }
    if (persistent) {
      const persistentKey = roomPersistentSnapshotKey(snapshot.signature);
      pruned += pruneRoomSnapshots({ preserveKey: persistentKey });
      persistentResult = setRoomSnapshot(localStorage, persistentKey, json, () => {
        pruned += pruneRoomSnapshots({ preserveKey: persistentKey, quotaRecovery: true });
      });
    }

    const saved = (session && sessionResult.ok) || (persistent && persistentResult.ok);
    const degraded = saved && (
      (session && !sessionResult.ok) ||
      (persistent && !persistentResult.ok)
    );
    const errors = [
      session && !sessionResult.ok ? `session:${sessionResult.error}` : '',
      persistent && !persistentResult.ok ? `persistent:${persistentResult.error}` : '',
    ].filter(Boolean);
    recordRoomSnapshotPersistence({
      status: saved ? (degraded ? 'degraded' : 'ready') : 'failed',
      sessionSaved: session ? sessionResult.ok : null,
      persistentSaved: persistent ? persistentResult.ok : null,
      retried: sessionResult.retried || persistentResult.retried,
      pruned,
      error: errors.join(','),
    });
    if (!saved && (session || persistent)) {
      console.warn('Could not persist room snapshot', errors.join(',') || 'storage-error');
    }
    return Boolean(saved);
  }

  function prepareRoomReload() {
    if (mode === 'bot' && state?.phase === 'over' && state.gameOverPublishedAt) {
      clearRoomSnapshots();
      return false;
    }
    return writeRoomSnapshot({ session: true, persistent: true });
  }

  function persistRoomSnapshot() {
    return writeRoomSnapshot({ session: true, persistent: true });
  }

  function clearRoomSnapshots() {
    if (practiceMode) return;
    try {
      sessionStorage.removeItem(ROOM_RELOAD_SNAPSHOT_KEY);
    } catch {}
    try {
      localStorage.removeItem(roomPersistentSnapshotKey());
    } catch {}
  }

  function readRoomSnapshot(storage, key) {
    try {
      return JSON.parse(storage.getItem(key) || 'null');
    } catch {
      return null;
    }
  }

  function snapshotMatches(snapshot, expected = {}, maxAge = ROOM_RELOAD_MAX_AGE_MS,
    signature = roomReloadSignature()) {
    if (!snapshot?.state || snapshot.signature !== signature) return false;
    if (Date.now() - (Number(snapshot.at) || 0) > maxAge) return false;
    if (snapshot.mode && expected.mode && snapshot.mode !== expected.mode) return false;
    if (snapshot.playerColor && expected.playerColor && snapshot.playerColor !== expected.playerColor) return false;
    if ((snapshot.roomCode || '') !== (expected.roomCode || '')) return false;
    if (snapshot.state.variant === 'short' && expected.mode === 'bot'
      && (snapshot.state.roomCode !== expected.roomCode || snapshot.state.mode !== 'bot'
        || (snapshot.state.playerColor && snapshot.state.playerColor !== expected.playerColor))) return false;
    return true;
  }

  function consumeRoomReloadSnapshot(expected = {}) {
    const persistentKey = roomPersistentSnapshotKey();
    const sessionSnapshot = readRoomSnapshot(sessionStorage, ROOM_RELOAD_SNAPSHOT_KEY);
    try {
      sessionStorage.removeItem(ROOM_RELOAD_SNAPSHOT_KEY);
    } catch {}
    if (snapshotMatches(sessionSnapshot, expected, ROOM_RELOAD_MAX_AGE_MS)) return sessionSnapshot.state;

    const persistentSnapshot = readRoomSnapshot(localStorage, persistentKey);
    if (snapshotMatches(persistentSnapshot, expected, ROOM_PERSIST_MAX_AGE_MS)) return persistentSnapshot.state;
    if (persistentSnapshot) {
      try {
        localStorage.removeItem(persistentKey);
      } catch {}
    }
    return null;
  }

  function normalizeRestoredState(restored, url) {
    const saved = cloneStateForRestore(restored);
    const base = NarduGame.initialState(saved.variant || variant);
    return {
      ...base,
      ...saved,
      variant: saved.variant || base.variant,
      points: saved.points || base.points,
      bar: { ...base.bar, ...(saved.bar || {}) },
      off: { ...base.off, ...(saved.off || {}) },
      score: { ...base.score, ...(saved.score || {}) },
      dice: Array.isArray(saved.dice) ? saved.dice.slice() : [],
      rolled: Array.isArray(saved.rolled) ? saved.rolled.slice() : [],
      turnMoves: Array.isArray(saved.turnMoves) ? saved.turnMoves.map(move => ({ ...move })) : [],
      firstMoveDone: { ...base.firstMoveDone, ...(saved.firstMoveDone || {}) },
      headPlayedThisTurn: { ...base.headPlayedThisTurn, ...(saved.headPlayedThisTurn || {}) },
      history: Array.isArray(saved.history) ? saved.history.map(item => ({ ...item })) : [],
      openingRoll: saved.openingRoll ? cloneStateForRestore(saved.openingRoll) : null,
      selected: null,
      hints: [],
      fullHints: [],
      mode,
      playerColor,
      viewColor,
      roomCode: url.searchParams.get('room') || url.searchParams.get('game') || '',
      turnClock: normalizedTurnClock(saved.turnClock || base.turnClock),
      matchScore: normalizedMatchScore(saved.matchScore || base.matchScore),
    };
  }

  // A short decision belongs to a specific *played* roll. The same position and
  // dice can recur after hits. Never use the engine's position hash as a turn id.
  function shortPlayedTurns(source, botColor) {
    const history = window.NarduOpeningTurn.forTurnAnalysis(source).history;
    const board = NarduGame.initialState('short');
    const turns = [];
    let turn = null;
    const finish = () => {
      if (!turn) return;
      // A sequence using every die is maximal by construction. If some dice
      // remain, ask the full rules engine about forced passes, maximum moves
      // and the higher-die rule. A pending turn cannot become a training row.
      turn.complete = turn.moves.length === turn.dice.length;
      if (!turn.complete) {
        const before = { ...NarduGame.initialState('short'), ...turn.position, turn: turn.color };
        NarduGame.applyRoll(before, turn.dice);
        turn.complete = NarduGame.bestMoveSequences(before).some(sequence =>
          sequence.length === turn.moves.length && sequence.every((move, index) =>
            move.from === turn.moves[index].from && move.die === turn.moves[index].die));
      }
      if (turn.color === botColor && turn.moves.length) turns.push(turn);
    };
    for (let i = history.length - 1; i >= 0; i--) {
      const event = history[i];
      if (event?.roll) {
        finish();
        if ((turn && (!turn.complete || turn.color === event.color)) || board.winner
          || !['white', 'dark'].includes(event.color) || !/^[1-6]:[1-6]$/.test(event.roll)) {
          throw new Error('Invalid short roll sequence.');
        }
        const dice = event.roll.split(':').map(Number);
        if (dice[0] === dice[1]) dice.push(...dice);
        board.turn = event.color;
        NarduGame.applyRoll(board, dice);
        turn = { color: board.turn, position: compactBotExecutionBoard(board), dice,
          rollEventCount: source.history.length - i, moves: [] };
      } else if (event && ('from' in event || 'die' in event)) {
        const { color, from, die } = event;
        const to = event.to === 'снято' ? 0 : event.to;
        // Validate one known action at a time instead of searching every
        // possible continuation of every double on the UI thread.
        const remaining = board.dice;
        const index = remaining.indexOf(die);
        board.dice = [die];
        if (!turn || color !== turn.color || !Number.isInteger(from)
          || index < 0 || !NarduGame.applyMove(board, from, die, { autoEnd: false })
          || board.history[0].die !== die || board.turnMoves.at(-1)?.to !== to) {
          throw new Error('Invalid short move sequence.');
        }
        remaining.splice(index, 1);
        board.dice = remaining;
        turn.moves.push({ from, to, die });
        board.history.length = 0;
      }
    }
    finish();
    if (botExecutionBoardKey(board) !== botExecutionBoardKey(source)) {
      throw new Error('Short replay does not match the saved position.');
    }
    return turns;
  }

  function matchShortDecisions(turns, decisions, version) {
    const used = new Set();
    return turns.map(turn => turn.complete && decisions.find(decision => {
      if (typeof decision?.id !== 'string' || !decision.id || used.has(decision.id) || decision.color !== turn.color
        || (decision.actor && decision.actor !== 'bot') || (decision.source && decision.source !== 'engine')
        || decision.engineVersion !== version
        || (decision.rollEventCount != null && decision.rollEventCount !== turn.rollEventCount)
        || !Array.isArray(decision.dice) || decision.dice.length !== turn.dice.length
        || !decision.dice.every((die, i) => die === turn.dice[i])
        || !decision.position?.points || !decision.position.bar || !decision.position.off
        || botExecutionBoardKey(decision.position) !== botExecutionBoardKey(turn.position)) return false;
      const moves = decision.selected?.moves;
      if (!Array.isArray(moves) || moves.length !== turn.moves.length
        || !turn.moves.every(({ from, to, die }, i) => moves[i]?.from === from
          && moves[i].to === to && moves[i].die === die)) return false;
      used.add(decision.id);
      return true;
    }));
  }

  function shortDecisionLedger(memory, botColor) {
    const version = memory.engineVersion || window.NarduShortBotEngine?.version;
    const decisions = [];
    const coverage = { expectedBotDecisions: 0, recordedBotDecisions: 0, recoveredBotDecisions: 0,
      complete: false, checkedAt: new Date().toISOString() };
    try {
      const turns = shortPlayedTurns(state, botColor);
      coverage.expectedBotDecisions = turns.length;
      const saved = Array.isArray(memory.decisions) ? memory.decisions : [];
      const recorded = matchShortDecisions(turns, saved, version);
      // The live journal is capped. Preserve measured decisions before filling
      // any free slots from history, and never label a truncated game complete.
      let freeSlots = BOT_MEMORY_MAX_DECISIONS - recorded.filter(Boolean).length;
      turns.forEach((turn, index) => {
        if (!turn.complete || decisions.length >= BOT_MEMORY_MAX_DECISIONS) return;
        if (!recorded[index] && freeSlots <= 0) return;
        const { color, position, moves, dice, rollEventCount } = turn;
        // Only the independent reply reviewer can supply evidence. Recovered
        // turns carry the real board and actions, never fabricated engine output.
        decisions.push(recorded[index] || {
          id: `short-history-${rollEventCount}`, source: 'history-recovery', actor: 'bot',
          historyTurnIndex: index + 1, rollEventCount, engineVersion: version,
          color, position, dice, selected: { moves }, alternatives: [],
        });
        if (recorded[index]) coverage.recordedBotDecisions++;
        else {
          coverage.recoveredBotDecisions++;
          freeSlots--;
        }
      });
      coverage.complete = decisions.length === turns.length
        && (turns.length > 0 || !saved.some(decision => decision?.color === botColor));
    } catch (error) {
      console.warn('Could not verify short training history', error?.message || error);
      return { decisions, coverage, validHistory: false };
    }
    return { decisions, coverage, validHistory: true };
  }

  function retainMatchedBotTelemetry(restored, local, replayShort) {
    // Live checkpoints deliberately omit the large decision archive. A server
    // board must still win on reload, but must not erase an intact local
    // telemetry prefix for that same game. This is UNTRUSTED diagnostic data;
    // the server's native replay/evidence gates remain the training authority.
    const short = variant === 'short';
    if (!local || restored.roomCode !== remoteCode || local.roomCode !== remoteCode
      || local.startedAt !== restored.startedAt
      || !Array.isArray(local.history) || !Array.isArray(restored.history)) return restored;
    const localMemory = local.analysis?.botMemory;
    const remoteMemory = restored.analysis?.botMemory;
    if (short && [local, restored].some(game => game.variant !== 'short' || game.mode !== 'bot'
      || game.botDifficulty !== 'hard' || (game.playerColor && game.playerColor !== playerColor)
      || (game.analysis?.playerColor && game.analysis.playerColor !== playerColor))) return restored;
    if (localMemory?.engineVersion !== remoteMemory.engineVersion
      || !Array.isArray(localMemory.decisions) || !localMemory.decisions.length
      || localMemory.decisions.length > BOT_MEMORY_MAX_DECISIONS
      || String(localMemory.experienceLoad?.fingerprint || '')
        !== String(remoteMemory.experienceLoad?.fingerprint || '')) return restored;
    const checkpoint = localMemory.telemetryCheckpoint === LONG_BOT_LOCAL_CHECKPOINT_SCHEMA;
    const localAhead = local.history.length > restored.history.length;
    if (localAhead && !short && !checkpoint) return restored;
    const canonical = (value, depth = 0) => {
      if (depth > 32) throw new Error('Snapshot event nesting exceeds restore bound.');
      if (Array.isArray(value)) return `[${value.map(item => canonical(item, depth + 1)).join(',')}]`;
      if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => (
        `${JSON.stringify(key)}:${canonical(value[key], depth + 1)}`
      )).join(',')}}`;
      return JSON.stringify(value);
    };
    try {
      const [shorter, longer] = localAhead ? [restored.history, local.history] : [local.history, restored.history];
      const offset = longer.length - shorter.length;
      if (!shorter.some(event => (event?.roll || (short && event?.opening && event.openingMove))
        && /^[0-9a-f]{64}$/.test(event.sha256 || ''))
        || shorter.some((event, index) => canonical(event) !== canonical(longer[index + offset]))) return restored;
      // Repair only an intentionally empty compact checkpoint. Never splice a
      // local list around a nonempty server ledger: its ordering is authoritative.
      const ids = new Set();
      const anchors = new Set();
      const botColor = NarduGame.opponentOf(playerColor);
      const retained = short ? matchShortDecisions(
        replayShort().filter(turn => turn.rollEventCount + turn.moves.length <= shorter.length),
        localMemory.decisions, localMemory.engineVersion,
      ).filter(Boolean) : localMemory.decisions.filter(decision => {
        if (!decision || decision.source !== 'engine' || decision.color !== botColor
          || decision.engineVersion !== localMemory.engineVersion
          || typeof decision.id !== 'string' || !decision.id || ids.has(decision.id)
          || decision.execution?.complete !== true) return false;
        const anchor = decision.execution.historyAnchor;
        if (checkpoint && (!anchor || !localDecisionCheckpoint(decision))) return false;
        if (anchor) {
          if (anchors.has(anchor.eventCount)
            || !matchesDecisionHistory(restored.history, anchor, decision.color,
              decision.execution.executed?.moves)) return false;
          anchors.add(anchor.eventCount);
        } else if (localAhead) return false;
        ids.add(decision.id);
        return true;
      });
      if (!retained.length) return restored;
      return {
        ...restored,
        analysis: {
          ...restored.analysis,
          botMemory: {
            ...remoteMemory,
            decisions: cloneStateForRestore(retained),
            telemetryRestore: { schema: short ? 'short-local-telemetry-prefix-v1' : 'long-local-telemetry-prefix-v1',
              retainedDecisions: retained.length, trustedEvidence: false },
          },
        },
      };
    } catch {
      return restored;
    }
  }

  function restoreBotTelemetry(restored, local) {
    const remoteMemory = restored?.analysis?.botMemory;
    const short = variant === 'short';
    const supported = short
      ? typeof remoteMemory?.engineVersion === 'string' && remoteMemory.engineVersion.startsWith('short-')
      : variant === 'long' && remoteMemory?.engineVersion === 'long-analytic-v35';
    if (mode !== 'bot' || botDifficulty !== 'hard' || spectatorMode || !supported
      || !remoteCode || !restored?.startedAt
      || !Array.isArray(remoteMemory.decisions) || remoteMemory.decisions.length !== 0) return restored;
    let turns;
    const replayShort = () => (turns ||= shortPlayedTurns(restored, NarduGame.opponentOf(playerColor)));
    let best = retainMatchedBotTelemetry(restored, local, replayShort);

    // Creating a room and returning from the lobby generate different query
    // strings. Match saved telemetry by room and verified history, while the
    // exact URL remains the key for restoring a local board before verification.
    const prefix = `${ROOM_PERSIST_SNAPSHOT_PREFIX}${location.pathname}?`;
    const expected = { mode, playerColor, roomCode: remoteCode };
    try {
      const limit = Math.min(ROOM_PERSIST_SNAPSHOT_SCAN_LIMIT, localStorage.length);
      for (let index = 0; index < limit; index += 1) {
        const key = localStorage.key(index);
        if (!key?.startsWith(prefix)) continue;
        const signature = key.slice(ROOM_PERSIST_SNAPSHOT_PREFIX.length);
        const params = new URL(signature, location.href).searchParams;
        if ((params.get('room') || params.get('game')) !== remoteCode) continue;
        const snapshot = readRoomSnapshot(localStorage, key);
        if (!snapshotMatches(snapshot, expected, ROOM_PERSIST_MAX_AGE_MS, signature)
          || snapshot.mode !== mode || snapshot.playerColor !== playerColor
          || (!short && snapshot.state.analysis?.botMemory?.telemetryCheckpoint !== LONG_BOT_LOCAL_CHECKPOINT_SCHEMA)) continue;
        const candidate = retainMatchedBotTelemetry(restored, snapshot.state, replayShort);
        if (candidate.analysis.botMemory.decisions.length > best.analysis.botMemory.decisions.length) best = candidate;
      }
    } catch {}
    return best;
  }

  function attachRuntimeStateFields(roomCode) {
    state.hints = [];
    state.fullHints = [];
    state.selected = null;
    state.variant = state.variant || variant;
    state.mode = mode;
    state.playerColor = playerColor;
    state.spectator = spectatorMode;
    state.botDifficulty = botDifficulty;
    state.viewColor = viewColor;
    state.roomCode = roomCode;
    remoteCode = state.roomCode;
  }

  function longBotExperienceSessionKey(roomCode = remoteCode || state?.roomCode || '') {
    return `${String(roomCode || 'local')}:${Number(state?.startedAt) || 0}`;
  }

  /* ── init ──────────────────────────────────── */
  function init(opts = {}) {
    cancelBotTurnActivity();
    const startupGeneration = ++botAnalysisStartupGeneration;
    resignationChoice = null;
    continuationEpoch = null;
    continuationRetry = null;
    expiryCheckAt = 0;
    clockWarningFor = null;
    if (!opts.previousMatch) clockOffsetMs = 0;
    document.getElementById('match-resign')?.close?.();
    document.getElementById('match-between')?.setAttribute('hidden', '');
    botAnalysisRestoreAbort?.abort();
    botAnalysisRestoreAbort = null;
    const url = new URL(location.href);
    const freshGame = opts.freshGame === true;
    practiceMode = opts.practice === true;
    practiceGuideActive = false;
    practiceTurns = 0;
    practiceHold = false;
    practiceBearOff = false;
    practiceRollHash = '';
    mode = practiceMode ? 'bot' : opts.mode || url.searchParams.get('mode') || 'bot';
    const roomCode = practiceMode ? '' : opts.roomCode || url.searchParams.get('room') || url.searchParams.get('game') || '';
    spectatorMode = !practiceMode && Boolean(opts.spectator || url.searchParams.get('role') === 'spectator' || url.searchParams.get('spectator') === '1');
    turnConfirmation = !practiceMode && !spectatorMode && window.NarduApp?.getTurnConfirmation?.() === true;
    const preference = document.getElementById('turn-confirmation');
    if (preference) preference.checked = turnConfirmation;
    if (!freshGame || mode !== 'remote' || remoteCode !== roomCode) cardRoom = null;
    const waitingForOpponent = !practiceMode && (opts.waiting || url.searchParams.get('waiting') === '1');
    opponentName = opts.opponent || url.searchParams.get('opp') || (waitingForOpponent ? tr('waiting_opponent') : (mode === 'bot' ? tr('bot_hard') : tr('opponent')));
    opponentRating = Number(opts.opponentRating || url.searchParams.get('oppR') || (mode === 'bot' ? 1500 : 900));
    const storedBotConfig = practiceMode ? null : readBotGameConfig(roomCode);
    botDifficulty = practiceMode ? 'hard' : mode === 'bot' ? resolveBotDifficulty(
      opts.difficulty,
      url.searchParams.get('difficulty'),
      storedBotConfig?.difficulty,
      opts.opponent || url.searchParams.get('opp'),
      opts.opponentRating || url.searchParams.get('oppR'),
    ) : 'easy';
    if (mode === 'bot') adoptBotIdentity({ botDifficulty }, true);
    variant = practiceMode ? 'long' : normalizeVariant(opts.variant || url.searchParams.get('variant') || variant);
    playerColor = practiceMode ? 'white' : opts.playerColor || url.searchParams.get('color') || (url.searchParams.get('guest') === '1' ? 'dark' : 'white');
    viewColor = spectatorMode
      ? (opts.viewColor || url.searchParams.get('view') || 'white')
      : (mode === 'remote' ? playerColor : 'white');

    if (statTimer) clearInterval(statTimer);
    statTimer = null;

    if (freshGame) clearRoomSnapshots();
    const restoredState = practiceMode || waitingForOpponent || freshGame
      ? null
      : consumeRoomReloadSnapshot({ mode, playerColor, roomCode });
    state = restoredState ? normalizeRestoredState(restoredState, url)
      : window.NarduOpeningTurn.initialize(NarduGame.initialState(variant));
    if (!restoredState) state.diceRollMode = !practiceMode
      && (opts.rollMode || url.searchParams.get('rollMode') || storedBotConfig?.rollMode) === 'manual' ? 'manual' : 'auto';
    roomDiceRollMode = state.diceRollMode === 'manual' ? 'manual' : 'auto';
    individualAnimatedIds = new Set((window.NarduIndividualOpening?.sources(state)||[]).map(p=>p.request.id));
    individualAnimationSerial += 1;
    individualRollIntent = null;
    individualAnimationPending = false;
    individualAnimationPromise = Promise.resolve();
    if(!restoredState&&state.diceRollMode==='manual'&&(mode==='bot'||(mode==='remote'&&freshGame))&&window.NARDU_ENV?.fairDiceUrl){
      if(!window.NarduIndividualOpening)throw new Error('Reload the page to load individual opening dice.');
      window.NarduIndividualOpening.initialize(state);
    }
    roomSettingsError = false;
    roomSettingsPending = mode === 'remote' && !freshGame && !waitingForOpponent && !spectatorMode
      && typeof window.NarduRooms?.getRoom === 'function';
    if (practiceMode) {
      opponentName = tr('bot_hard');
      opponentRating = 1500;
      state.phase = 'roll';
      state.turn = playerColor;
      state.matchScore.target = 1;
      clearSelection();
    } else if (mode === 'bot') {
      adoptBotIdentity(state);
    }
    if (!practiceMode && !restoredState && !opts.matchScore) {
      const target = opts.matchTarget !== undefined ? opts.matchTarget
        : url.searchParams.has('matchTarget') ? url.searchParams.get('matchTarget') : storedBotConfig?.matchTarget;
      state.matchScore = normalizedMatchScore({ ...state.matchScore, target });
    }
    const carriedMatch = opts.matchScore || (mode === 'bot' ? storedBotConfig?.matchScore : null);
    if (!practiceMode && carriedMatch && !restoredState) {
      state.matchScore = normalizedMatchScore({ ...carriedMatch, recordedWinner: null });
      if (state.matchScore.target > 0 && Math.max(state.matchScore.white, state.matchScore.dark) >= state.matchScore.target) {
        state.matchScore.white = 0; state.matchScore.dark = 0;
      }
    }
    if (!restoredState && !practiceMode && (opts.doublingCube === true
      || url.searchParams.get('doublingCube') === 'true' || storedBotConfig?.doublingCube === true || storedBotConfig?.doublingCube === 'yes')) {
      window.NarduCube.initialize(state, opts.previousCubeState || storedBotConfig?.previousCubeState);
    }
    if (!practiceMode && !restoredState && window.NarduCube?.clockOptions) {
      // With the cube switched off the same one-game notice still applies.
      if (!state.cube && state.matchScore.target > 0) {
        const flags = window.NarduCube.initial(state.matchScore, { cube: { crawfordUsed: opts.previousMatch?.matchCrawfordUsed } });
        state.matchCrawford = flags.crawford;
        state.matchCrawfordUsed = flags.crawfordUsed;
      }
      const seconds = Number(opts.matchClockSeconds ?? url.searchParams.get('matchClockSeconds')
        ?? storedBotConfig?.matchClockSeconds ?? 0);
      if (window.NarduCube.clockOptions(variant, state.matchScore.target).includes(seconds)) {
        window.NarduCube.syncMatchClock(opts.previousMatch, state, matchNow(), seconds);
      }
    }
    cubeBusy = false;
    if (cubeBotResponseTimer) clearTimeout(cubeBotResponseTimer);
    cubeBotResponseTimer = null;
    attachRuntimeStateFields(roomCode);
    if (mode === 'bot') persistBotGameConfig(roomCode, url);
    longBotExperienceStartupPending = !practiceMode && opts.skipAutoStart !== true;
    if (mode === 'bot' && variant === 'long'
      && (botDifficulty === 'hard' || botDifficulty === 'hard-neuro')) {
      window.NarduLongBotEngine?.beginExperienceSession?.(
        longBotExperienceSessionKey(roomCode),
      );
      // The local tutorial has no server room or shared-experience request.
      if (practiceMode) window.NarduLongBotEngine?.freezeExperience?.(longBotExperienceSessionKey(roomCode));
      window.NarduStrongBot?.syncLocalExperience?.();
    }
    remoteVersion = opts.previousRemoteVersion || 0;
    incomingMoveTarget = null;
    isAnimating = false;
    remoteResignation = null;
    remoteResignationFailed = false;
    if (typeof retryDiceNow === 'function') retryDiceNow();
    isRolling = false;
    fairDiceError = '';
    botPlannerError = '';
    activeNeuralDecisionId = '';
    validateNeuralBotAvailability();
    fairDiceInFlight = false;
    botAnalysisReady = false;
    botAnalysisDisabled = false;
    botAnalysisOwnershipUnknown = false;
    botAnalysisRestorePending = false;
    botAnalysisRestoreError = '';
    botAnalysisConflictRedirected = false;
    botAnalysisVersion = opts.previousBotVersion || 0;
    if (opts.reuseBotRoom) botAnalysisReady = true;
    invalidateBotAnalysisEnsureAttempt();
    // An older request may still be awaiting the network while a new game is
    // initialized in the same document. Do not make that old drain look idle
    // or recycle its serial numbers: resolve its callers and let the generation
    // checks below discard its result without touching the new game's version.
    for (const waiter of botAnalysisPublishWaiters) waiter.resolve(false);
    botAnalysisPendingPublish = null;
    botAnalysisPublishWaiters = [];
    botAnalysisStartupPromise = null;
    botAnalysisStartupRetry = null;
    botRatingPersistenceKey = null;
    botTrainingArchivePending = false;
    botTrainingArchiveDone = false;
    botTrainingArchivePromise = Promise.resolve(true);
    botGameFinalizePromise = Promise.resolve(true);
    gameOverPublishPromise = null;
    remoteAnimatedRollTokens = new Set();
    remoteMoveSoundKeys = new Set();
    remoteMoveSoundReady = false;
    localRatingRecordedKey = null;
    lastRatingResult = null;
    ratingRetryKey = null;
    ratingRetryCount = 0;
    ratingRetryScheduled = false;
    ratingPendingKey = null;
    ratingSyncInFlight = null;
    gameOverSoundKey = null;
    botLearningRecordedKey = null;
    gameplaySoundBusyUntil = 0;
    rematchRestartToken = null;
    rematchActionBusy = false;
    rematchActionFailed = false;
    gameOverActionStarted = null;
    if (remotePollTimer) clearInterval(remotePollTimer);
    remotePollTimer = null;
    if (waitingForOpponent) {
      state.phase = 'waiting';
      state.waitingForOpponent = true;
      state.turn = null;
      state.rolled = [];
      state.dice = [];
      state.history = [{
        waiting: true,
        roomCode: state.roomCode,
        at: new Date().toISOString(),
      }];
    }
    const shouldRestoreBotAnalysis = mode === 'bot' && !botPlannerError && !freshGame && canPublishBotAnalysis();
    botAnalysisRestorePending = shouldRestoreBotAnalysis;
    undoStack = [];

    startStatTimer();
    render();
    preloadWildbgForHardShortBot();

    if (practiceMode) {
      if (!opts.skipAutoStart) ensureAutoProgress(650);
      return;
    }
    if (applyLocalBearOffDemo(url)) {
      botAnalysisRestorePending = false;
      render();
      return;
    }
    if (waitingForOpponent || botPlannerError) return;
    if (!opts.skipRemoteSync) startRemoteSync();
    // Local storage makes reloads fast, but the server snapshot remains
    // authoritative. Always verify it before resuming writes under this code.
    if (shouldRestoreBotAnalysis) {
      botAnalysisStartupRetry = () => runBotAnalysisStartup({
        url,
        roomCode,
        startupGeneration,
        publishDelay: restoredState ? 200 : 900,
        skipAutoStart: opts.skipAutoStart === true,
      });
      void retryBotAnalysisStartup();
      return;
    }
    if (mode === 'bot') {
      persistRoomSnapshot();
      if (!opts.reuseBotRoom) queueBotAnalysisPublish(900);
    }
    if (roomSettingsPending) {
      void loadRoomRollMode(startupGeneration, opts.skipAutoStart === true);
      return;
    }
    if (opts.skipAutoStart) return;
    ensureAutoProgressAfterExperience(mode === 'remote' ? 1300 : 650);
  }

  function invalidateBotAnalysisEnsureAttempt() {
    botAnalysisEnsureGeneration += 1;
    botAnalysisEnsurePromise = null;
  }

  // Reconcile old waiting links with the room returned by the existing lobby poll.
  function syncWaitingCube(room) {
    if (mode !== 'remote' || state?.phase !== 'waiting' || !remoteCode || room?.code !== remoteCode
      || room.status !== 'waiting' || typeof room.doublingCube !== 'boolean'
      || window.NarduCube.uses(state) === room.doublingCube) return;
    if (room.doublingCube) window.NarduCube.initialize(state);
    else {
      delete state.cube;
      delete state.cubeMode;
    }
    render();
  }

  async function loadRoomRollMode(generation = botAnalysisStartupGeneration, skipAutoStart = false) {
    const code = remoteCode;
    roomSettingsPending = true;
    roomSettingsError = false;
    render();
    try {
      const { room } = await window.NarduRooms.getRoom(code);
      if (!room) throw new Error('Room settings unavailable');
      if (generation !== botAnalysisStartupGeneration || code !== remoteCode) return;
      cardRoom = room.code?.toUpperCase() === code.toUpperCase() ? room : null;
      roomDiceRollMode = room.rollMode === 'manual' ? 'manual' : 'auto';
      state.diceRollMode = roomDiceRollMode;
      if (!room.gameInitialized && state.phase === 'opening') {
        state.matchScore = normalizedMatchScore({ ...state.matchScore, target: room.matchTarget });
        window.NarduCube?.syncMatchClock?.(null, state, matchNow(), room.matchClockSeconds);
      }
      if (room.doublingCube && !room.gameInitialized && state.phase === 'opening') window.NarduCube.initialize(state);
      if(roomDiceRollMode==='manual'&&window.NARDU_ENV?.fairDiceUrl){
        if(!window.NarduIndividualOpening)throw new Error('Individual opening dice unavailable');
        if(!room.gameInitialized&&state.phase==='opening'&&!state.history.length){
          window.NarduIndividualOpening.initialize(state);
          if(isRemoteHost())await publishRemoteState();
          if(generation!==botAnalysisStartupGeneration||code!==remoteCode)return;
        }else if(room.individualOpeningMode===window.NarduIndividualOpening.MODE){
          const current=await window.NarduRooms.getGameState(code);
          if(generation!==botAnalysisStartupGeneration||code!==remoteCode)return;
          applyRemoteState(current.state,current.version);
        }else if(room.gameInitialized&&typeof window.NarduRooms.resumeManualOpening==='function'){
          const current=await window.NarduRooms.resumeManualOpening(code);
          if(generation!==botAnalysisStartupGeneration||code!==remoteCode)return;
          applyRemoteState(current.state,current.version);
        }
      }
      roomSettingsPending = false;
      render();
      if (!skipAutoStart) ensureAutoProgressAfterExperience(650);
    } catch (error) {
      if (generation !== botAnalysisStartupGeneration || code !== remoteCode) return;
      roomSettingsError = true;
      render();
    }
  }

  function retryBotAnalysisStartup() {
    if (
      mode !== 'bot' ||
      !remoteCode ||
      !botAnalysisRestorePending ||
      botAnalysisConflictRedirected ||
      typeof botAnalysisStartupRetry !== 'function'
    ) return Promise.resolve(false);
    if (botAnalysisStartupPromise) return botAnalysisStartupPromise;

    // A timed-out ensure request cannot be reused forever. Its eventual result
    // is ignored, while the database constraint keeps a new retry idempotent.
    invalidateBotAnalysisEnsureAttempt();
    return botAnalysisStartupRetry();
  }

  function runBotAnalysisStartup({
    url,
    roomCode,
    startupGeneration,
    publishDelay,
    skipAutoStart,
  }) {
    if (botAnalysisStartupPromise) return botAnalysisStartupPromise;
    if (
      startupGeneration !== botAnalysisStartupGeneration ||
      botAnalysisConflictRedirected
    ) return Promise.resolve(false);

    botAnalysisReady = false;
    botAnalysisDisabled = false;
    botAnalysisOwnershipUnknown = false;
    botAnalysisRestorePending = true;
    botAnalysisRestoreError = '';
    render();
    const attempt = restoreBotAnalysisState(url, roomCode, startupGeneration).then(restored => {
      if (startupGeneration !== botAnalysisStartupGeneration) return false;
      if (!botAnalysisReady) {
        throw new Error('Bot room reservation was not confirmed.');
      }
      if (restored?.phase === 'over' && ['white', 'dark'].includes(restored.winner)) {
        state = restored;
        adoptBotIdentity(state, true);
        attachRuntimeStateFields(roomCode);
        return leaveRestoredBotResult(startupGeneration);
      }
      if (restored) {
        state = restoreBotTelemetry(restored, state);
        adoptBotIdentity(state, true);
        attachRuntimeStateFields(roomCode);
        validateNeuralBotAvailability();
        if (variant === 'long' && (botDifficulty === 'hard' || botDifficulty === 'hard-neuro')) {
          window.NarduLongBotEngine?.beginExperienceSession?.(
            longBotExperienceSessionKey(roomCode),
          );
          window.NarduStrongBot?.syncLocalExperience?.();
        }
        persistBotGameConfig(roomCode, url);
        pending = null;
        undoStack = restoreCurrentTurnUndo(state);
        persistRoomSnapshot();
      }

      botAnalysisDisabled = false;
      botAnalysisOwnershipUnknown = false;
      botAnalysisRestorePending = false;
      render();
      // An authoritative restore already has an accepted board and version.
      // Echoing it in the background can pause known dice on an unrelated
      // metadata write failure. New games still publish their initial state;
      // protected roll boundaries retain their awaited checkpoints.
      if (!restored) queueBotAnalysisPublish(publishDelay);
      if (!skipAutoStart) {
        ensureAutoProgressAfterExperience(
          650,
          LONG_BOT_EXPERIENCE_STARTUP_WAIT_MS,
        );
      }
      return true;
    }).catch(error => {
      if (startupGeneration !== botAnalysisStartupGeneration) return false;
      invalidateBotAnalysisEnsureAttempt();
      botAnalysisDisabled = true;
      botAnalysisOwnershipUnknown = true;
      botAnalysisRestorePending = true;
      botAnalysisRestoreError = retryableBotRoomRead(error) ? 'transient' : 'locked';
      render();
      console.warn('Could not restore bot room before startup', error?.message || error);
      return false;
    }).finally(() => {
      if (botAnalysisStartupPromise === attempt) botAnalysisStartupPromise = null;
    });
    botAnalysisStartupPromise = attempt;
    return attempt;
  }

  async function leaveRestoredBotResult(startupGeneration) {
    const finished = state;
    state.gameOverPublishedAt = new Date().toISOString();
    if (window.NarduCube?.betweenGames?.(state)) {
      botAnalysisRestorePending = false;
      render();
      onGameOver();
      return true;
    }
    clearRoomSnapshots();
    try {
      const player = window.NarduApp?.getUser?.();
      if (player && !player.guest && player.ratingEligible !== false && botDifficulty !== 'hard-neuro'
        && Number.isSafeInteger(state.finishedAt) && state.finishedAt > 0) {
        const rating = submitRoomRating(gameResultKey(), true);
        await waitForResultRating(rating?.syncPromise);
      }
    } catch (error) {
      console.warn('Could not check rating of restored result', error?.message || error);
    }
    if (state !== finished || startupGeneration !== botAnalysisStartupGeneration) return false;
    clearAll();
    location.replace('index.html');
    return true;
  }

  function waitingForLongBotExperience() {
    return longBotExperienceStartupPending && mode === 'bot' && variant === 'long'
      && botDifficulty === 'hard';
  }

  function ensureAutoProgressAfterExperience(delay, maxExperienceWaitMs = LONG_BOT_EXPERIENCE_STARTUP_WAIT_MS) {
    if (mode !== 'bot' || (botDifficulty !== 'hard' && botDifficulty !== 'hard-neuro')) {
      ensureAutoProgress(delay);
      return;
    }
    const startupGeneration = botAnalysisStartupGeneration;
    const sessionKey = longBotExperienceSessionKey();
    const isCurrent = () => startupGeneration === botAnalysisStartupGeneration
      && sessionKey === longBotExperienceSessionKey();
    const startWithFrozenExperience = () => {
      if (!isCurrent()) return;
      try {
        if (variant === 'long') {
          window.NarduStrongBot?.syncLocalExperience?.();
          const snapshot = window.NarduLongBotEngine?.freezeExperience?.(sessionKey);
          recordLongBotExperienceLoad({
            frozen: true,
            fingerprint: snapshot?.fingerprint || '',
            experienceSize: Number(snapshot?.size) || 0,
          });
        }
      } catch (error) {
        console.warn('Could not freeze bot experience before resuming', error?.message || error);
      } finally {
        longBotExperienceStartupPending = false;
        // Manual play may have no automatic action left to repaint a button
        // disabled during experience loading (including a restored bot die).
        render({ diceTransition: true });
        ensureAutoProgress(delay);
      }
    };
    if (variant === 'long') {
      const restoredExperience = window.NarduLongBotEngine?.experienceSnapshot?.()?.frozen === true;
      longBotExperienceStartupPending = botDifficulty === 'hard' && !restoredExperience;
      const loadExperience = loadLongBotExperienceBeforeStart({
        isCurrent,
        refresh: waitingForLongBotExperience(),
      }).catch(error => {
        console.warn('Could not load shared bot experience', error?.message || error);
      });
      // A restored game already owns an immutable evidence snapshot. Network
      // refreshes are intentionally queued for the next session, so waiting
      // here cannot improve this game's decisions and only stalls its resume.
      if (restoredExperience) {
        loadExperience.catch(() => {});
        startWithFrozenExperience();
        return;
      }
      Promise.race([
        loadExperience,
        new Promise(resolve => setTimeout(resolve, botDifficulty === 'hard-neuro'
          ? NEURAL_TEACHER_EXPERIENCE_WAIT_MS
          : Math.max(0, Number(maxExperienceWaitMs) || 0))),
      ]).finally(startWithFrozenExperience);
      return;
    }
    const load = window.NarduRooms?.loadShortBotExperience?.();
    if (!load?.then) {
      startWithFrozenExperience();
      return;
    }
    Promise.race([
      load.catch(error => console.warn('Could not load shared bot experience', error?.message || error)),
      new Promise(resolve => setTimeout(resolve, 4500)),
    ]).finally(startWithFrozenExperience);
  }

  async function loadLongBotExperienceBeforeStart({ isCurrent = () => true, refresh = false } = {}) {
    if (!isCurrent()) return [];
    const loader = window.NarduRooms?.loadLongBotExperience;
    const startedAt = Date.now();
    if (typeof loader !== 'function') {
      recordLongBotExperienceLoad({
        status: 'unavailable',
        durationMs: 0,
        attempts: 0,
      });
      throw new Error('Long-bot experience loader is unavailable');
    }

    const startedAtRound = Number(state?.startedAt);
    const signedRound = botDifficulty === 'hard' && botAnalysisReady && remoteCode
      && window.NarduApp?.getUser?.()?.guest !== true
      && Number.isSafeInteger(startedAtRound) && startedAtRound > 0
      ? { roomCode: remoteCode, roundStartedAt: startedAtRound }
      : undefined;
    let lastError = null;
    for (let attempt = 1; attempt <= LONG_BOT_EXPERIENCE_LOAD_ATTEMPTS; attempt += 1) {
      recordLongBotExperienceLoad({
        status: 'loading',
        startedAt: new Date(startedAt).toISOString(),
        attempt,
        attempts: attempt,
      });
      try {
        const patterns = await promiseWithTimeout(
          loader({ refresh: refresh || attempt > 1, isCurrent, signedRound }),
          LONG_BOT_EXPERIENCE_LOAD_TIMEOUT_MS,
          'Long-bot experience request timed out',
        );
        if (!isCurrent()) return [];
        const experienceSize = Number(window.NarduLongBotEngine?.experienceSize?.()) || 0;
        const engineSnapshot = window.NarduLongBotEngine?.experienceSnapshot?.();
        const experienceDeferred = Number(engineSnapshot?.pendingPatternCount) > 0;
        if (
          Array.isArray(patterns)
          && patterns.length > 0
          && engineSnapshot?.frozen === true
          && experienceDeferred
        ) {
          recordLongBotExperienceLoad({
            status: 'deferred',
            deferred: true,
            durationMs: Date.now() - startedAt,
            attempts: attempt,
            patternCount: patterns.length,
            experienceSize,
            error: '',
          });
          return patterns;
        }
        if (
          Array.isArray(patterns)
          && patterns.length > 0
          && (experienceSize <= 0 || experienceDeferred)
        ) {
          throw new Error('Long-bot experience was fetched but not applied');
        }
        recordLongBotExperienceLoad({
          status: 'ready',
          lessonAvailability: experienceSize > 0 ? 'available' : 'empty',
          policyImplementationId: String(window.NarduLongBotEngine?.policyImplementationId || ''),
          durationMs: Date.now() - startedAt,
          attempts: attempt,
          patternCount: Array.isArray(patterns) ? patterns.length : 0,
          experienceSize,
          deferred: false,
          error: '',
        });
        return patterns;
      } catch (error) {
        if (!isCurrent()) return [];
        lastError = error;
        recordLongBotExperienceLoad({
          status: attempt < LONG_BOT_EXPERIENCE_LOAD_ATTEMPTS ? 'retrying' : 'failed',
          durationMs: Date.now() - startedAt,
          attempts: attempt,
          error: String(error?.message || error || 'Unknown experience error').slice(0, 240),
        });
      }
    }
    throw lastError || new Error('Could not load long-bot experience');
  }

  function promiseWithTimeout(promise, timeoutMs, message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      Promise.resolve(promise).then(
        value => {
          clearTimeout(timer);
          resolve(value);
        },
        error => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  function recordLongBotExperienceLoad(update) {
    if (variant !== 'long' || mode !== 'bot'
      || (botDifficulty !== 'hard' && botDifficulty !== 'hard-neuro') || !state) return;
    state.analysis ||= {};
    if (botDifficulty === 'hard-neuro') {
      state.analysis.neuralTeacherExperience = {
        ...(state.analysis.neuralTeacherExperience || {}),
        ...update,
        engineVersion: String(window.NarduLongBotEngine?.version || ''),
        updatedAt: new Date().toISOString(),
      };
      return;
    }
    const memory = state.analysis.botMemory && typeof state.analysis.botMemory === 'object'
      ? state.analysis.botMemory
      : {};
    state.analysis.botMemory = {
      ...memory,
      experienceLoad: {
        ...(memory.experienceLoad || {}),
        ...update,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  function preloadWildbgForHardShortBot() {
    if (mode !== 'bot' || variant !== 'short' || botDifficulty !== 'hard') return;
    const preload = window.NarduShortBotWildbg?.preload;
    if (typeof preload !== 'function') return;
    Promise.resolve(preload.call(window.NarduShortBotWildbg))
      .catch(error => console.warn('Could not preload WildBG', error?.message || error));
  }

  function resolveBotDifficulty(...hints) {
    const levels = { easy: 1, medium: 2, hard: 3, 'hard-neuro': 4 };
    let resolved = null;
    hints.flat().forEach(value => {
      const raw = String(value ?? '').trim().toLowerCase();
      let candidate = null;
      const numeric = Number(raw);
      if (levels[raw]) candidate = raw;
      else if (/нейро|neuro|neural/.test(raw)) candidate = 'hard-neuro';
      else if (/hard|слож|трудн/.test(raw) || numeric >= 1450) candidate = 'hard';
      else if (/medium|средн/.test(raw) || numeric >= 1100) candidate = 'medium';
      else if (/easy|л[её]гк/.test(raw) || (numeric > 0 && numeric < 1100)) candidate = 'easy';
      if (candidate && (!resolved || levels[candidate] > levels[resolved])) resolved = candidate;
    });
    return resolved || 'hard';
  }

  function readBotGameConfig(roomCode) {
    if (!roomCode) return null;
    try {
      const direct = JSON.parse(localStorage.getItem(`${BOT_GAME_CONFIG_PREFIX}${roomCode}`) || 'null');
      if (direct?.game === roomCode) return direct;
      const recent = JSON.parse(localStorage.getItem(CREATE_GAME_KEY) || 'null');
      return recent?.game === roomCode ? recent : null;
    } catch {
      return null;
    }
  }

  function adoptBotIdentity(source = {}, authoritative = false) {
    botDifficulty = resolveBotDifficulty(
      botDifficulty,
      source.botDifficulty,
      source.analysis?.difficulty,
      source.analysis?.botName,
      opponentName,
      opponentRating,
    );
    // A verified server room owns its policy. Stale URL/name/config hints may
    // restore a neural room, but must not upgrade an existing ordinary room.
    if (authoritative) {
      const stored = [source.botDifficulty, source.analysis?.difficulty]
        .find(value => ['easy', 'medium', 'hard', 'hard-neuro'].includes(value));
      if (stored) botDifficulty = stored;
    }
    const botNames = {
      easy: tr('bot_easy'),
      medium: tr('bot_medium'),
      hard: tr('bot_hard'),
      'hard-neuro': tr('bot_hard_neuro'),
    };
    const botRatings = { easy: 900, medium: 1200, hard: 1500, 'hard-neuro': 1500 };
    opponentName = botNames[botDifficulty];
    opponentRating = botRatings[botDifficulty];
  }

  function persistBotGameConfig(roomCode, url = null, identity = null) {
    if (mode !== 'bot' || !roomCode) return;
    const config = {
      game: roomCode,
      opponent: 'bot',
      difficulty: identity?.difficulty || botDifficulty,
      variant,
      botName: identity?.botName || opponentName,
      botRating: identity?.botRating || opponentRating,
      rollMode: state?.diceRollMode === 'manual' ? 'manual' : 'auto',
      doublingCube: window.NarduCube?.uses(state) === true,
      matchTarget: state?.matchScore?.target === -1 ? null : state?.matchScore?.target ?? 5,
      matchScore: normalizedMatchScore(state?.matchScore),
      matchClockSeconds: state.matchClock?.seconds || 0,
      previousCubeState: state?.cube ? { cube: { ...state.cube } } : null,
      updatedAt: new Date().toISOString(),
    };
    if (window.NarduApp?.persistBotGameConfig) {
      window.NarduApp.persistBotGameConfig(config);
    } else {
      try {
        localStorage.setItem(`${BOT_GAME_CONFIG_PREFIX}${roomCode}`, JSON.stringify(config));
        localStorage.setItem(CREATE_GAME_KEY, JSON.stringify(config));
      } catch {}
    }
    if (!url) return;
    url.searchParams.set('difficulty', botDifficulty);
    url.searchParams.set('rollMode', config.rollMode);
    url.searchParams.set('doublingCube', String(config.doublingCube));
    url.searchParams.set('matchTarget', String(config.matchTarget === null ? -1 : config.matchTarget));
    if (config.matchClockSeconds) url.searchParams.set('matchClockSeconds', String(config.matchClockSeconds));
    url.searchParams.set('opp', opponentName);
    url.searchParams.set('oppR', String(opponentRating));
    if (url.href !== location.href) history.replaceState(null, '', url);
  }

  function normalizeVariant(value) {
    return value === 'short' ? 'short' : 'long';
  }

  function applyLocalBearOffDemo(url) {
    const host = location.hostname;
    const localHost = host === 'localhost' || host === '127.0.0.1' || host === '';
    if (!localHost || url.searchParams.get('demo') !== 'bearoff') return false;
    mode = 'hotseat';
    playerColor = 'white';
    state.points = {
      1: { color: 'white', count: 1 },
      12: { color: 'dark', count: 15 },
    };
    state.off = { white: 14, dark: 0 };
    state.score = { white: 0, dark: 0 };
    state.turn = 'white';
    state.phase = 'move';
    state.rolled = [1];
    state.dice = [1];
    state.selected = null;
    state.hints = [];
    state.fullHints = [];
    state.winner = null;
    state.resultType = null;
    state.turnMoves = [];
    state.firstMoveDone = { white: true, dark: true };
    state.headPlayedThisTurn = { white: false, dark: false };
    state.history = [{
      color: 'white',
      roll: '1',
      at: new Date().toISOString(),
    }];
    render();
    onPointClick(1);
    return true;
  }

  /* ── re-render orchestration ──────────────── */
  function render({ diceTransition = false } = {}) {
    const notice = document.getElementById('no-moves-notice');
    if (notice && !notice.hidden && turnCompletion() !== 'blocked') notice.hidden = true;
    if (diceTransition) {
      // The checkers have not moved. Update the waiting controls without
      // reprocessing the signed journal before the request or animation.
      renderDice();
      renderTurn();
      renderUndo();
      renderResign();
      return;
    }
    clearStaleDragClones();
    if (onRender) onRender();
    renderDice();
    renderBoardDice();
    renderTurn();
    renderPlayerStats();
    renderHistory();
    renderBearTargets();
    renderBearButton();
    renderUndo();
    renderResign();
    /* ensure auth/user paint is current */
    window.NarduApp?.paintUser?.();
    if (practiceMode) renderPracticeControls();
  }

  // The position, dice and signed history do not change when choosing a
  // checker. Keep the original checker nodes, including the drag source.
  function renderSelection() {
    clearStaleDragClones();
    onRender?.({ selectionOnly: true });
    renderTurnStatus();
    renderBearTargets();
    renderBearButton();
    if (practiceMode) renderPracticeControls();
  }

  function clearStaleDragClones() {
    if (dragState) return;
    removeDragClones();
  }

  function removeDragClones(except = null) {
    document.querySelectorAll('.board-drag-checker').forEach(clone => {
      if (clone !== except) clone.remove();
    });
  }

  function startRemoteSync() {
    if (mode !== 'remote' || !remoteCode) return;
    pollRemoteState();
    remotePollTimer = setInterval(pollRemoteState, 900);
  }

  function remoteStatePayload() {
    return JSON.parse(JSON.stringify({
      ...state,
      selected: null,
      hints: [],
      fullHints: [],
      playerColor: undefined,
      viewColor: undefined,
    }));
  }

  function stampBotAnalysisPayload(payload) {
    payload.mode = 'bot';
    payload.variant = variant;
    payload.roomCode = remoteCode;
    payload.botDifficulty = botDifficulty;
    payload.opponent = 'bot';
    payload.analysis = {
      ...(payload.analysis || {}),
      mode: 'bot',
      opponent: 'bot',
      difficulty: botDifficulty,
      botName: opponentName,
      playerColor,
      updatedAt: new Date().toISOString(),
    };
    if (botDifficulty === 'hard-neuro' && !botPlannerError) {
      payload.analysis.neuralModel = { ...window.NarduNeuralBot.getModelMetadata() };
    }
    return payload;
  }

  function botAnalysisPayload() {
    return stampBotAnalysisPayload(remoteStatePayload());
  }

  function botLiveStatePayload() {
    const sourceAnalysis = state.analysis && typeof state.analysis === 'object' && !Array.isArray(state.analysis)
      ? state.analysis
      : {};
    const memory = sourceAnalysis.botMemory;
    const analysis = { ...sourceAnalysis };
    if (memory && typeof memory === 'object') {
      // Full alternatives, snapshots and replay inputs are the durable training
      // artifact, not live room state. In KRBS-J4UU they grew the payload to
      // megabytes. Remove them BEFORE the deep clone so the hot roll path never
      // serializes the archive merely to throw it away afterwards.
      analysis.botMemory = {
        ...memory,
        decisions: [],
      };
      delete analysis.botMemory.replayExperience;
    }
    const payload = JSON.parse(JSON.stringify({
      ...state,
      analysis,
      selected: null,
      hints: [],
      fullHints: [],
      playerColor: undefined,
      viewColor: undefined,
    }));
    return stampBotAnalysisPayload(payload);
  }

  function botFinalStatePayload() {
    const payload = botAnalysisPayload();
    const memory = payload.analysis?.botMemory;
    const isGuest = window.NarduApp?.getUser?.()?.guest === true;
    if (!isGuest && memory && typeof memory === 'object') {
      payload.analysis.botMemory = {
        ...memory,
        decisions: [],
      };
    }
    return payload;
  }

  function botTrainingStatePayload() {
    const payload = botAnalysisPayload();
    const replayExperience = boundedLongBotReplayExperience();
    if (replayExperience && payload.analysis?.botMemory) {
      payload.analysis.botMemory.replayExperience = replayExperience;
    }
    const isGuest = window.NarduApp?.getUser?.()?.guest === true;
    if (isGuest || botDifficulty === 'hard-neuro') return payload;
    // Decisions are the durable training record. The move history stays in the
    // compact room snapshot and would only duplicate bytes in the training half.
    payload.history = [];
    payload.turnMoves = [];
    return payload;
  }

  function boundedLongBotReplayExperience() {
    if (variant !== 'long' || botDifficulty !== 'hard') return null;
    const snapshot = window.NarduLongBotEngine?.experienceReplaySnapshot?.();
    if (!snapshot || typeof snapshot !== 'object') return null;
    const patterns = Array.isArray(snapshot.patterns) ? snapshot.patterns : [];
    const identity = {
      schema: 'long-experience-replay-v1',
      engineVersion: String(snapshot.engineVersion || window.NarduLongBotEngine?.version || ''),
      fingerprint: String(snapshot.fingerprint || ''),
      size: Math.max(0, Number(snapshot.size) || 0),
      frozen: snapshot.frozen === true,
      patternCount: patterns.length,
    };
    let serialized = '';
    try {
      serialized = JSON.stringify(patterns);
    } catch {
      return { ...identity, complete: false, reason: 'experience-patterns-not-serializable' };
    }
    if (
      patterns.length > LONG_BOT_REPLAY_EXPERIENCE_MAX_PATTERNS
      || serialized.length > LONG_BOT_REPLAY_EXPERIENCE_MAX_CHARS
    ) {
      return {
        ...identity,
        complete: false,
        reason: 'experience-snapshot-size-limit',
        serializedChars: serialized.length,
      };
    }
    return {
      ...identity,
      complete: true,
      serializedChars: serialized.length,
      patterns: JSON.parse(serialized),
    };
  }

  function validBotTrainingStatePayload(payload) {
    if (mode !== 'bot' || botDifficulty !== 'hard' || !payload) return false;
    const memory = payload.analysis?.botMemory;
    const decisions = Array.isArray(memory?.decisions) ? memory.decisions : [];
    if (!decisions.length) return false;
    if (payload.variant !== 'long') return true;
    const coverage = memory?.coverage;
    const expected = Number(coverage?.expectedBotDecisions);
    const recorded = Number(coverage?.recordedBotDecisions);
    const recovered = Number(coverage?.recoveredBotDecisions);
    const engineVersion = String(memory?.engineVersion || '');
    const requiresCompleteCoverage = /long-analytic-v(?:29|30|31|32|33|34|35)$/.test(engineVersion);
    const requiresHomogeneousV35Ledger = engineVersion === 'long-analytic-v35';
    const v35BotDecisions = requiresHomogeneousV35Ledger
      ? decisions.filter(decision => {
        const actor = String(decision?.actor || 'bot');
        return actor === 'bot';
      })
      : [];
    return coverage?.complete === true &&
      Number.isInteger(expected) && expected >= 0 &&
      Number.isInteger(recorded) && recorded >= 0 &&
      Number.isInteger(recovered) && recovered >= 0 &&
      expected === recorded + recovered &&
      (!requiresCompleteCoverage || expected > 0) &&
      (!requiresHomogeneousV35Ledger || (
        v35BotDecisions.length === expected &&
        v35BotDecisions.every(decision => String(decision?.engineVersion || '') === engineVersion)
      ));
  }

  function canPublishBotAnalysis(options = {}) {
    return mode === 'bot' &&
      Boolean(remoteCode) &&
      !botAnalysisOwnershipUnknown &&
      (options.force || !botAnalysisDisabled) &&
      Boolean(window.NarduRooms?.ensureBotAnalysisRoom);
  }

  function isBotAnalysisState(source) {
    if (!source) return false;
    const savedMode = source.mode || source.analysis?.mode;
    if (savedMode && savedMode !== 'bot') return false;
    return source.mode === 'bot' ||
      source.opponent === 'bot' ||
      source.analysis?.mode === 'bot' ||
      source.analysis?.opponent === 'bot' ||
      Boolean(source.botDifficulty);
  }

  function retryableBotRoomRead(error) {
    // Some Supabase errors expose only a code, and the room client supplies
    // status 500 as a fallback. Authentication and conflicts stay locked.
    if (['AUTH_SESSION_MISSING', '42501', '23505', '40001', 'PGRST300', 'PGRST301', 'PGRST302', 'PGRST303']
      .includes(error?.code) || /\b(?:JWT|unauthorized|forbidden)\b|auth session missing/i.test(error?.message || '')) return false;
    const status = Number(error?.status);
    if (Number.isInteger(status) && status > 0) return status === 408 || status === 429 || (status >= 500 && status < 600);
    return /timed out|timeout|network(?:error| request failed| error)|failed to fetch|load failed|не удалось загрузить модуль подключения/i
      .test(error?.message || '');
  }

  async function readBotAnalysisState(roomCode, startupGeneration) {
    const current = () => roomCode === remoteCode && startupGeneration === botAnalysisStartupGeneration;
    for (let retry = 0; current(); retry += 1) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      botAnalysisRestoreAbort = controller;
      try {
        return await promiseWithTimeout(
          window.NarduRooms.getGameState(roomCode, { signal: controller?.signal }),
          BOT_ANALYSIS_RESTORE_TIMEOUT_MS,
          'Bot room restore timed out',
        );
      } catch (error) {
        controller?.abort();
        if (!current()) return null;
        if (retry >= 2 || !retryableBotRoomRead(error)) throw error;
      } finally {
        if (botAnalysisRestoreAbort === controller) botAnalysisRestoreAbort = null;
      }
      await wait(BOT_ANALYSIS_RESTORE_RETRY_DELAY_MS * (retry + 1));
    }
    return null;
  }

  async function restoreBotAnalysisState(url, roomCode, startupGeneration = botAnalysisStartupGeneration) {
    if (!canPublishBotAnalysis()) return null;
    try {
      let data = await readBotAnalysisState(roomCode, startupGeneration);
      if (startupGeneration !== botAnalysisStartupGeneration || roomCode !== remoteCode) return null;
      if(data?.state?.phase==='opening'&&data.state.diceRollMode==='manual'&&!data.state.individualOpening
        &&window.NARDU_ENV?.fairDiceUrl&&typeof window.NarduRooms?.resumeManualOpening==='function'){
        data=await window.NarduRooms.resumeManualOpening(roomCode);
        if(startupGeneration!==botAnalysisStartupGeneration||roomCode!==remoteCode)return null;
      }
      if (!data?.state || !isBotAnalysisState(data.state)) {
        throw new Error('Bot room state was not confirmed.');
      }
      if (Number.isFinite(data.version)) botAnalysisVersion = data.version;
      botAnalysisReady = true;
      return normalizeRestoredState({
        ...data.state,
        roomCode: roomCode || data.state.roomCode || remoteCode,
      }, url);
    } catch (error) {
      if (startupGeneration !== botAnalysisStartupGeneration || roomCode !== remoteCode) throw error;
      if (error?.status === 404 && !state.history?.some(event => event?.fairDiceProof)
        && !state.openingRoll?.fairDiceProof) {
        // A new bot game must reserve its server room before the board becomes
        // interactive. This closes the cross-tab race between the lobby guard
        // and the database's authoritative single-room constraint.
        const reserved = await promiseWithTimeout(
          ensureBotAnalysisRoomReady(botAnalysisPayload()),
          BOT_ANALYSIS_RESTORE_TIMEOUT_MS,
          'Bot analysis room confirmation timed out',
        );
        if (!reserved || !botAnalysisReady) {
          throw new Error('Bot room reservation was not confirmed.');
        }
        return null;
      }
      console.warn('Could not restore bot room state', error?.message || error);
      throw error;
    }
  }

  async function ensureBotAnalysisRoomReady(initialPayload = null) {
    if (!canPublishBotAnalysis()) return false;
    if (botAnalysisReady) return true;
    if (botAnalysisEnsurePromise) return botAnalysisEnsurePromise;
    const ensureGeneration = ++botAnalysisEnsureGeneration;
    const ensurePromise = Promise.resolve().then(async () => {
      try {
        const data = await window.NarduRooms.ensureBotAnalysisRoom({
          code: remoteCode,
          variant,
          botName: opponentName,
          botRating: opponentRating,
          difficulty: botDifficulty,
          playerColor,
          state: initialPayload || botAnalysisPayload(),
        });
        if (ensureGeneration !== botAnalysisEnsureGeneration) return false;
        if (!data || data.ok === false || data.skipped) return false;
        if (data?.existing) {
          botAnalysisDisabled = true;
          botAnalysisOwnershipUnknown = true;
          console.warn('Bot analysis room appeared before restore completed; keeping its server state unchanged');
          return false;
        }
        botAnalysisReady = true;
        botAnalysisVersion = Number.isFinite(data?.version) ? data.version : Number(data?.version || 0);
        if (state.matchClock) receiveMatchClock(data);
        return true;
      } catch (error) {
        if (ensureGeneration !== botAnalysisEnsureGeneration) return false;
        botAnalysisDisabled = true;
        botAnalysisOwnershipUnknown = true;
        if (Number(error?.status) === 409 && error?.data?.room) {
          botAnalysisConflictRedirected = true;
          botAnalysisRestorePending = true;
          try {
            window.NarduApp?.safeStorageSet?.('narduh-active-room-conflict', JSON.stringify(error.data.room));
          } catch {}
          const lobbyUrl = new URL('index.html', location.href);
          lobbyUrl.searchParams.set('roomConflict', '1');
          location.href = lobbyUrl.toString();
        }
        console.warn('Could not enable bot analysis sync', error?.message || error);
        return false;
      }
    }).finally(() => {
      if (ensureGeneration === botAnalysisEnsureGeneration) {
        botAnalysisEnsurePromise = null;
      }
    });
    botAnalysisEnsurePromise = ensurePromise;
    return ensurePromise;
  }

  function queueBotAnalysisPublish(delay = 0) {
    if (!canPublishBotAnalysis()) return;
    window.setTimeout(() => publishBotAnalysisState(), Math.max(0, Number(delay) || 0));
  }

  function settleBotAnalysisPublishWaiters(serial, result) {
    const settled = [];
    const pending = [];
    for (const waiter of botAnalysisPublishWaiters) {
      (waiter.serial <= serial ? settled : pending).push(waiter);
    }
    botAnalysisPublishWaiters = pending;
    for (const waiter of settled) waiter.resolve(result);
  }

  async function writeBotAnalysisPayload(current) {
    const { payload, generation, code } = current;
    const currentGame = () => generation === botAnalysisStartupGeneration && code === remoteCode;
    if (!currentGame()) return false;
    if (gameOverPublishPromise || state.phase === 'over' || state.winner) return false;
    const ready = await ensureBotAnalysisRoomReady(payload);
    if (!ready || !currentGame()) return false;
    if (gameOverPublishPromise || state.phase === 'over' || state.winner) return false;
    try {
      const data = await window.NarduRooms.putGameState(code, payload, botAnalysisVersion, { waitForRetry: current.waitForRetry, isCurrent: currentGame, reserveRoll: current.reserveRoll });
      if (!currentGame()) return false;
      if (Number.isFinite(data?.version)) botAnalysisVersion = data.version;
      if (state.matchClock) receiveMatchClock(data);
      return true;
    } catch (error) {
      if (!currentGame()) return false;
      if (error?.status !== 409) {
        console.warn('Could not save bot analysis state', error?.message || error);
        await handleFairDiceFailure(error);
        return false;
      }
      if (gameOverPublishPromise || state.phase === 'over' || state.winner) return false;
      try {
        const savedState = await window.NarduRooms.getGameState(code);
        if (!currentGame()) return false;
        if (Number.isFinite(savedState?.version)) botAnalysisVersion = savedState.version;
        if (state.matchClock) acceptTimedBotResult(savedState);
        if (
          savedState?.state?.phase === 'over' ||
          savedState?.state?.winner ||
          gameOverPublishPromise ||
          state.phase === 'over' ||
          state.winner
        ) return false;
        const saved = await window.NarduRooms.putGameState(code, payload, botAnalysisVersion, { waitForRetry: current.waitForRetry, isCurrent: currentGame, reserveRoll: current.reserveRoll });
        if (!currentGame()) return false;
        if (Number.isFinite(saved?.version)) botAnalysisVersion = saved.version;
        if (state.matchClock) receiveMatchClock(saved);
        return true;
      } catch (retryError) {
        if (!currentGame()) return false;
        console.warn('Could not recover bot analysis sync', retryError?.message || retryError);
        await handleFairDiceFailure(retryError);
        return false;
      }
    }
  }

  function drainBotAnalysisPublishes() {
    if (botAnalysisPublishActive) return botAnalysisPublishQueue;
    botAnalysisPublishActive = true;
    botAnalysisPublishQueue = (async () => {
      let lastResult = false;
      while (botAnalysisPendingPublish) {
        const current = botAnalysisPendingPublish;
        botAnalysisPendingPublish = null;
        lastResult = await writeBotAnalysisPayload(current);
        settleBotAnalysisPublishWaiters(current.serial, lastResult);
      }
      return lastResult;
    })().catch(error => {
      const serial = botAnalysisPublishSerial;
      settleBotAnalysisPublishWaiters(serial, false);
      console.warn('Could not drain bot analysis sync', error?.message || error);
      return false;
    }).finally(() => {
      botAnalysisPublishActive = false;
      if (botAnalysisPendingPublish) drainBotAnalysisPublishes();
    });
    return botAnalysisPublishQueue;
  }

  async function publishBotAnalysisState(options = {}) {
    const force = options.force === true;
    if (
      botAnalysisRestorePending ||
      !canPublishBotAnalysis({ force }) ||
      state.phase === 'waiting' ||
      state.phase === 'over' ||
      Boolean(state.winner) ||
      gameOverPublishPromise ||
      isApplyingRemote
    ) return false;
    if (force) botAnalysisDisabled = false;
    syncTurnClock();
    const serial = ++botAnalysisPublishSerial;
    const payload = botLiveStatePayload();
    const result = new Promise(resolve => {
      botAnalysisPublishWaiters.push({ serial, resolve });
    });
    // Only the newest state which has not started uploading matters. Calls
    // already in flight stay immutable; all superseded callers resolve when
    // the latest replacement has been accepted.
    botAnalysisPendingPublish = {
      waitForRetry: options.waitForRetry,
      reserveRoll: options.reserveRoll === true,
      serial,
      payload,
      generation: botAnalysisStartupGeneration,
      code: remoteCode,
    };
    drainBotAnalysisPublishes();
    return result;
  }

  function wait(ms) {
    return new Promise(resolve => window.setTimeout(resolve, ms));
  }

  function ensureBotFinalStatePublished(trainingPayload = null) {
    if (botAnalysisRestorePending || botAnalysisOwnershipUnknown) return Promise.resolve(false);
    if (gameOverPublishPromise) return gameOverPublishPromise;
    if (state?.gameOverPublishedAt) return Promise.resolve(true);
    // Registered games send the compact room state and the compact training
    // record through one atomic RPC. Guests still publish the exact full state
    // first because their archive RPC verifies it byte-for-byte.
    const payload = botFinalStatePayload();
    const code = remoteCode;
    const generation = botAnalysisStartupGeneration;
    const currentGame = () => generation === botAnalysisStartupGeneration && code === remoteCode
      && state?.startedAt === payload.startedAt && state?.winner === payload.winner;
    const trainingState = validBotTrainingStatePayload(trainingPayload)
      ? trainingPayload
      : null;
    const pendingAnalysisPublishes = botAnalysisPublishQueue;
    gameOverPublishPromise = (async () => {
      await Promise.race([
        Promise.resolve(pendingAnalysisPublishes).catch(() => false),
        wait(BOT_ANALYSIS_DRAIN_TIMEOUT_MS),
      ]);
      if (botAnalysisOwnershipUnknown) return false;
      if (!botAnalysisReady) {
        let ready = false;
        try {
          ready = await promiseWithTimeout(
            ensureBotAnalysisRoomReady(payload),
            BOT_ANALYSIS_ENSURE_TIMEOUT_MS,
            'Bot analysis room confirmation timed out',
          );
        } catch (error) {
          botAnalysisDisabled = true;
          botAnalysisOwnershipUnknown = true;
          console.warn('Could not confirm bot analysis room before finalization', error?.message || error);
          return false;
        }
        if (!ready || botAnalysisOwnershipUnknown) return false;
      }
      let lastError = null;
      for (let attempt = 1; attempt <= 3 && currentGame(); attempt += 1) {
        if (botAnalysisOwnershipUnknown) return false;
        try {
          const saved = await promiseWithTimeout(
            window.NarduRooms.finishRoomGame(
              code,
              payload,
              botAnalysisVersion,
              trainingState,
            ),
            BOT_ANALYSIS_WRITE_TIMEOUT_MS,
            'Finished bot game write timed out',
          );
          if (!currentGame()) return false;
          if (Number.isFinite(saved?.version)) botAnalysisVersion = saved.version;
          if (state.matchClock) receiveMatchClock(saved);
          state.gameOverPublishedAt = new Date().toISOString();
          if (saved?.trainingArchived === true) {
            botTrainingArchiveDone = true;
            return true;
          }
          if (trainingState && saved?.trainingArchived === false) {
            // The authoritative finished room is already committed. Start the
            // legacy archive fallback without delaying rating confirmation;
            // navigation still waits for botTrainingArchivePromise below.
            archiveBotTrainingGame(trainingState, { finalStateReady: true });
          }
          return true;
        } catch (error) {
          lastError = error;
          // The protected state write and archive can commit before the
          // separate finalization call or its response fails.
          if (currentGame() && window.NarduRooms?.getGameState) {
            try {
              const current = await promiseWithTimeout(window.NarduRooms.getGameState(code),
                BOT_ANALYSIS_WRITE_TIMEOUT_MS, 'Finished bot game confirmation timed out');
              if (!currentGame()) return false;
              if (current?.state?.startedAt && current.state.startedAt !== payload.startedAt) return false;
              if (current?.state?.history?.[0]?.matchTimeout) {
                acceptTimedBotResult(current);
                return false;
              }
              if (Number.isFinite(current?.version)) botAnalysisVersion = current.version;
              if (rememberFinishedResult(current?.state, payload)) {
                if (trainingState) {
                  archiveBotTrainingGame(trainingState, { finalStateReady: true });
                }
                return true;
              }
            } catch (refreshError) {
              lastError = refreshError;
            }
          }
          await wait(500 * attempt);
        }
      }
      console.warn('Could not persist finished bot game', lastError?.message || lastError);
      return false;
    })().finally(() => {
      if (!state?.gameOverPublishedAt) gameOverPublishPromise = null;
    });
    return gameOverPublishPromise;
  }

  function waitForFinishedBotPersistence() {
    if (mode !== 'bot' || !state?.winner) return Promise.resolve(true);
    return Promise.race([
      Promise.resolve(botGameFinalizePromise).catch(() => false),
      wait(BOT_GAME_EXIT_WAIT_MS).then(() => false),
    ]);
  }

  function waitForResultRating(pending = ratingSyncInFlight) {
    if (!pending) return Promise.resolve();
    return Promise.race([pending, wait(3000)]);
  }

  function ensureRemoteFinalStatePublished() {
    if (mode !== 'remote' || !remoteCode || !state?.winner || state.phase !== 'over') return Promise.resolve(false);
    if (state.gameOverPublishedAt) return Promise.resolve(true);
    if (gameOverPublishPromise) return gameOverPublishPromise;
    const code = remoteCode;
    const payload = remoteStatePayload();
    const currentGame = () => mode === 'remote' && remoteCode === code && state?.phase === 'over'
      && state.startedAt === payload.startedAt && state.winner === payload.winner
      && (state.resultType || 'normal') === (payload.resultType || 'normal');
    const publish = (async () => {
      await remotePublishQueue.catch(() => {});
      let lastError;
      for (let attempt = 1; attempt <= 3 && currentGame(); attempt += 1) {
        if (state.gameOverPublishedAt) return true;
        try {
          const saved = await window.NarduRooms.finishRoomGame(code, payload, remoteVersion);
          if (!currentGame()) return false;
          if (Number.isFinite(saved?.version)) remoteVersion = Math.max(remoteVersion, saved.version);
          if (state.matchClock) receiveMatchClock(saved);
          state.gameOverPublishedAt = new Date().toISOString();
          return true;
        } catch (error) {
          lastError = error;
          try {
            const current = await window.NarduRooms.getGameState(code);
            if (!currentGame()) return false;
            if (current?.state?.history?.[0]?.matchTimeout && current.state.startedAt === payload.startedAt) {
              receiveRemoteState(current.state, current.version);
              return false;
            }
            if (Number.isFinite(current?.version)) remoteVersion = Math.max(remoteVersion, current.version);
            if (rememberFinishedResult(current?.state, payload)) return true;
          } catch (readError) {
            lastError = readError;
          }
          if (attempt < 3) await wait(250 * attempt);
        }
      }
      if (lastError && currentGame()) console.warn('Could not persist finished remote game', lastError?.message || lastError);
      return false;
    })();
    const pendingPublish = publish.finally(() => {
      if (gameOverPublishPromise === pendingPublish) gameOverPublishPromise = null;
    });
    gameOverPublishPromise = pendingPublish;
    return pendingPublish;
  }

  function rememberFinishedResult(savedState, expected = state) {
    if (savedState?.phase !== 'over' || !Number.isSafeInteger(savedState.finishedAt) || savedState.finishedAt <= 0
      || !['white', 'dark'].includes(savedState.winner) || savedState.winner !== expected.winner
      || (savedState.resultType || 'normal') !== (expected.resultType || 'normal')
      || (savedState.roomCode && savedState.roomCode !== remoteCode)) return false;
    // Only an identical game epoch can replace a competing browser timestamp.
    if (expected.startedAt && savedState.startedAt !== expected.startedAt) return false;
    if (!expected.startedAt && savedState.finishedAt !== expected.finishedAt) return false;
    state.finishedAt = savedState.finishedAt;
    state.gameOverPublishedAt = new Date().toISOString();
    return true;
  }

  async function publishRemoteState(options = {}) {
    if (practiceMode) return false;
    if (options.protectedRoll) {
      const code = remoteCode;
      const generation = botAnalysisStartupGeneration;
      const { startedAt, phase, turn } = state;
      options = { ...options, waitForRetry: delay => waitForDiceRetry(delay, code, generation, startedAt, phase, turn) };
    }
    if (mode === 'bot') return publishBotAnalysisState(options);
    if (mode !== 'remote' || !remoteCode || state.phase === 'waiting' || isApplyingRemote) return;
    syncTurnClock();
    persistRoomSnapshot();
    const payload = remoteStatePayload();
    const code = remoteCode;
    const generation = botAnalysisStartupGeneration;
    const startedAt = state.startedAt;
    options = { ...options, isCurrent: () => remoteCode === code
      && generation === botAnalysisStartupGeneration && state?.startedAt === startedAt };
    remotePublishQueue = remotePublishQueue
      .catch(() => {})
      .then(() => publishRemoteStateNow(payload, options));
    return remotePublishQueue;
  }

  function persistIntermediateMove() {
    // Human-vs-human needs each checker for the other browser. A bot room is
    // checkpointed once at the turn boundary immediately before reserving its
    // next protected roll, so intermediate uploads only create stale work.
    if (mode === 'remote' && !state?.winner && state?.phase !== 'over') publishRemoteState();
  }

  async function publishRemoteStateNow(payload, options = {}) {
    const isCurrent = options.isCurrent || (() => true);
    if (!isCurrent() || mode !== 'remote' || !remoteCode || payload.phase === 'waiting' || isApplyingRemote) return;
    const version = remoteVersion;
    try {
      if (window.NarduRooms?.configured?.()) {
        const data = await window.NarduRooms.putGameState(remoteCode, payload, version, options);
        if (isCurrent() && payload.matchClock) receiveMatchClock(data);
        if (isCurrent() && Number.isFinite(data.version)) remoteVersion = Math.max(remoteVersion, data.version);
        return;
      }
      const response = await fetch(`/api/rooms/${encodeURIComponent(remoteCode)}/game`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(window.NarduApp?.guestRequestHeaders?.() || {}),
        },
        body: JSON.stringify({ state: payload, version }),
      });
      const data = await response.json().catch(() => ({}));
      if (isCurrent() && response.ok && payload.matchClock) receiveMatchClock(data);
      if (isCurrent() && response.ok && Number.isFinite(data.version)) remoteVersion = Math.max(remoteVersion, data.version);
      if (response.status === 409 && payload.matchClock) await pollRemoteState({ force: true });
    } catch (error) {
      if (!isCurrent()) return;
      if (error?.status === 409) {
        const rejectedState = state;
        const recovered = await recoverRemotePublishConflict(payload);
        if (isCurrent() && !recovered) {
          await pollRemoteState({ force: true });
          if (isCurrent() && state === rejectedState) await handleFairDiceFailure(error);
        }
      }
      // Legacy rooms keep their previous offline behavior. Protected games
      // must not continue on an unaccepted board or throw away known dice.
      if (error?.status !== 409) await handleFairDiceFailure(error);
    }
  }

  async function verifyRestoredFairDiceState(current, policy, roomCode) {
    const saved = current?.state;
    if(saved?.phase==='opening'&&window.NarduIndividualOpening?.uses(saved)
      &&saved.roomCode===roomCode&&saved.variant===state.variant&&policy.protocol==='system-csprng-v1'
      &&window.NarduIndividualOpening.sources(saved).length){
      try{
        window.NarduIndividualOpening.assertSources(saved.individualDice);
        for(const raw of saved.individualDice)await window.NarduFairDice.verifyProof(raw,{publicKey:window.NARDU_ENV.fairDicePublicKey,
          context:{roomCode,gameId:policy.gameId,variant:saved.variant,label:'roll',color:raw.request.color}});
        return true;
      }catch{return false;}
    }
    if (!saved || !Number.isSafeInteger(current.version) || current.version < 0
      || saved.roomCode !== roomCode || saved.variant !== state.variant
      || !['move', 'opening-result'].includes(saved.phase)
      || typeof window.NarduFairDice?.verifyProof !== 'function'
      || !/^[0-9a-f]{64}$/.test(window.NARDU_ENV?.fairDicePublicKey || '')) return false;
    const event = saved.history?.find(item => item.opening || item.roll);
    const proof = event?.fairDiceProof;
    const openingTurn = window.NarduOpeningTurn?.isOpeningTurn(saved) === true;
    const opening = saved.phase === 'opening-result' || openingTurn;
    const protocol = policy.protocol || 'drand-quicknet-v1';
    if (!proof || proof.protocol !== protocol || Boolean(event.opening) !== opening
      || !['drand-quicknet-v1', 'system-csprng-v1'].includes(protocol)
      || !Array.isArray(proof.dice) || proof.dice.length !== 2
      || event.sha256 !== proof.sha256) return false;
    if (opening) {
      if (saved.openingRoll?.fairDiceProof?.request?.id !== proof.request?.id
        || saved.openingRoll?.host?.die !== proof.dice[0]
        || saved.openingRoll?.guest?.die !== proof.dice[1]
        || (openingTurn && (saved.turn !== saved.openingRoll.winnerColor
          || JSON.stringify(saved.rolled) !== JSON.stringify(proof.dice)))) return false;
    } else if (event.color !== saved.turn
      || JSON.stringify(saved.rolled) !== JSON.stringify(expandRollValues(proof.dice))) return false;
    try {
      const verified = await window.NarduFairDice.verifyProof(proof, {
        publicKey: window.NARDU_ENV.fairDicePublicKey,
        context: { roomCode, gameId: policy.gameId, variant: saved.variant,
          label: opening ? 'opening' : 'roll', color: opening ? 'none' : saved.turn },
      });
      return verified.reservationVerified === true
        && (protocol === 'system-csprng-v1' ? verified.commitmentVerified === true : verified.sourceVerified === true);
    } catch { return false; }
  }

  async function handleFairDiceFailure(error) {
    if (!remoteCode || mode === 'hotseat') return false;
    const code = remoteCode;
    const generation = botAnalysisStartupGeneration;
    const startedAt = state?.startedAt;
    const sameGame = () => code === remoteCode && generation === botAnalysisStartupGeneration
      && startedAt === state?.startedAt;
    let policy;
    try { policy = await window.NarduRooms?.fairDicePolicy?.(code); } catch { return false; }
    if (!policy?.required || !sameGame()) return false;
    window.NarduRollTiming?.fail(code);
    fairDiceError = lang() === 'en'
      ? 'Verified dice are temporarily unavailable. Refresh the page: the same roll is preserved.'
      : 'Подтверждённый бросок временно недоступен. Обновите страницу: этот же бросок сохранён.';
    fairDiceInFlight = false;
    cancelBotTurnActivity();
    undoStack = [];
    try {
      const current = await window.NarduRooms.getGameState(code);
      if (!sameGame()) return false;
      const status = Number(error?.status);
      // An uncertain write may already have committed. Resume only the
      // authoritative saved roll, after checking its signed proof again.
      // Rejected signatures, protocols and client input stay paused.
      const retryable = (!Number.isInteger(status) || status >= 500 || [408, 409, 429].includes(status))
        && (!/^FAIR_/.test(error?.code || '')
          || ['FAIR_DICE_UNAVAILABLE', 'FAIR_DICE_STORE_ERROR'].includes(error.code));
      if (status === 409 && current.state?.startedAt === startedAt && current.state?.cube?.pending
        && Number.isSafeInteger(current.version) && current.version >= remoteVersion) {
        fairDiceError = '';
        applyRemoteState(current.state, current.version);
        return true;
      }
      const recovered = retryable && current.state?.startedAt === startedAt
        && await verifyRestoredFairDiceState(current, policy, code);
      if (!sameGame()) return false;
      const latestVersion = mode === 'bot' ? botAnalysisVersion : remoteVersion;
      if (!Number.isSafeInteger(current.version) || current.version < latestVersion
        || current.state?.startedAt !== startedAt || current.state?.roomCode !== code) return false;
      const restored = normalizeRestoredState(current.state, new URL(location.href));
      state = mode === 'bot' ? restoreBotTelemetry(restored, state) : restored;
      if (mode === 'bot') botAnalysisVersion = current.version;
      else remoteVersion = current.version;
      if (recovered) fairDiceError = '';
    } catch { /* Remain paused; do not synthesize a replacement roll. */ }
    render();
    if (!fairDiceError) ensureAutoProgress(200);
    return true;
  }

  async function recoverRemotePublishConflict(payload) {
    if (!window.NarduRooms?.configured?.()) return false;
    try {
      const current = await window.NarduRooms.getGameState(remoteCode);
      if (!current.state || !Number.isFinite(current.version)) return false;
      if (!shouldRetryRemotePayload(payload, current.state)) {
        applyRemoteState(current.state, current.version);
        return false;
      }
      remoteVersion = current.version;
      const saved = await window.NarduRooms.putGameState(remoteCode, payload, current.version);
      if (Number.isFinite(saved.version)) remoteVersion = saved.version;
      return true;
    } catch {
      return false;
    }
  }

  function historyComparableKey(item = {}) {
    return [
      item.opening ? 'opening' : '',
      item.openingMove ? 'openingMove' : '',
      item.color || '',
      item.roll || '',
      item.from ?? '',
      item.to ?? '',
      item.die ?? '',
      item.resign ? 'resign' : '',
      item.leave ? 'leave' : '',
      item.winnerColor || '',
      item.sha256 || '',
    ].join('|');
  }

  function recentHistorySignature(source) {
    return (source?.history || [])
      .slice(0, 8)
      .map(historyComparableKey)
      .join('||');
  }

  function isExhaustedMoveState(source) {
    if (!source || source.phase !== 'move' || source.winner) return false;
    if (!Array.isArray(source.dice) || source.dice.length === 0) return true;
    try {
      return !NarduGame.hasAnyMoves(JSON.parse(JSON.stringify(source)));
    } catch {
      return false;
    }
  }

  function shouldRetryRemotePayload(payload, current) {
    if (!payload || !current || payload.phase === 'waiting') return false;
    if (payload.startedAt && current.startedAt && Number(payload.startedAt) !== Number(current.startedAt)) return false;
    const payloadHistory = payload.history || [];
    const currentHistory = current.history || [];
    if (payloadHistory.length > currentHistory.length) return true;
    if (payloadHistory.length < currentHistory.length) return false;

    const sameRecentHistory = recentHistorySignature(payload) === recentHistorySignature(current);
    if (!sameRecentHistory) return false;

    if (payload.phase === 'over' && !current.winner) return true;
    if (payload.phase === 'roll' && current.phase === 'move' && current.turn !== payload.turn) {
      return isExhaustedMoveState(current);
    }
    if (payload.phase === 'move' && current.phase === 'move' && payload.turn === current.turn) {
      const payloadDice = Array.isArray(payload.dice) ? payload.dice.length : 0;
      const currentDice = Array.isArray(current.dice) ? current.dice.length : 0;
      return payloadDice < currentDice;
    }
    return false;
  }

  async function pollRemoteState(options = {}) {
    const visualBusy = () => isRolling || isAnimating || isChainingMove;
    const interruptible = window.NarduCube?.uses(state) && !manualRollMode();
    if (mode !== 'remote' || !remoteCode || state.phase === 'waiting' || (!options.force && visualBusy() && !interruptible)) return;
    const knownVersion = !options.force && remoteVersion > 0 ? remoteVersion : undefined;
    try {
      if (window.NarduRooms?.configured?.()) {
        const data = await window.NarduRooms.getGameState(remoteCode, {
          knownVersion,
          rematchStartedAt: state.phase === 'over' && state.winner ? state.startedAt : undefined,
        });
        if (data.state && Number.isFinite(data.version) && data.version > remoteVersion
          && (!visualBusy() || options.force || data.state.winner
            || JSON.stringify(data.state.cube) !== JSON.stringify(state.cube))) applyRemoteState(data.state, data.version);
        receiveRemoteRematch(data.rematchControl);
        return;
      }
      const query = knownVersion ? `?knownVersion=${knownVersion}` : '';
      const response = await fetch(`/api/rooms/${encodeURIComponent(remoteCode)}/game${query}`, {
        headers: window.NarduApp?.guestRequestHeaders?.() || {},
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 404) {
        handleRemoteRoomMissing();
        return;
      }
      if (!response.ok) return;
      if (data.state && Number.isFinite(data.version) && data.version > remoteVersion
          && (!visualBusy() || options.force || data.state.winner
            || JSON.stringify(data.state.cube) !== JSON.stringify(state.cube))) applyRemoteState(data.state, data.version);
      receiveRemoteRematch(data.rematchControl);
    } catch (err) {
      if (err?.status === 404) handleRemoteRoomMissing();
      /* the next poll will retry */
    }
  }

  function applyRemoteState(nextState, version) {
    isApplyingRemote = true;
    remoteVersion = version;
    // A presence heartbeat can overtake the checker animation from a poll.
    // Start the next update from the last accepted board, not the partial replay.
    if (incomingMoveTarget) {
      state = incomingMoveTarget;
      incomingMoveTarget = null;
      isAnimating = false;
    }
    let previousStateForAnimation = state;
    const cubeChanged = Boolean(state?.cube && nextState.cube
      && JSON.stringify(state.cube) !== JSON.stringify(nextState.cube));
    if (cubeChanged || nextState.history?.[0]?.matchTimeout) {
      botAnalysisStartupGeneration += 1;
      if (typeof retryDiceNow === 'function') retryDiceNow();
      fairDiceInFlight = false;
      isRolling = false; isAnimating = false; isChainingMove = false;
      cancelActiveDrag();
      previousStateForAnimation = null;
    }
    const individualDie = nextState?.individualOpening ? newIndividualOpeningDie(nextState) : null;
    if (state?.phase === 'opening-result' && state.startedAt === nextState.startedAt
      && window.NarduOpeningTurn?.isOpeningTurn(nextState)) {
      previousStateForAnimation = cloneStateForRestore(state);
      window.NarduOpeningTurn.start(previousStateForAnimation, NarduGame);
      previousStateForAnimation.rollToken = nextState.rollToken;
    }
    const animateIncomingOpeningRoll = !cubeChanged && shouldAnimateIncomingRemoteOpeningRoll(nextState);
    const animateIncomingRoll = !cubeChanged && shouldAnimateIncomingRemoteRoll(nextState);
    const incomingMoveSounds = collectIncomingRemoteMoveSounds(nextState);
    const incomingMoveAnimations = incomingMoveSounds.filter(canAnimateIncomingRemoteMove);
    const previousStartedAt = state?.startedAt;
    const previousTurnClock = state?.turnClock;
    const previousMatchScore = state?.matchScore;
    if (autoRollTimer) clearTimeout(autoRollTimer);
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoRollTimer = null;
    autoEndTimer = null;
    const remoteState = {
      ...JSON.parse(JSON.stringify(nextState)),
      selected: null,
      hints: [],
      fullHints: [],
      mode,
      playerColor,
      viewColor,
      roomCode: remoteCode,
      startedAt: nextState.startedAt || previousStartedAt || Date.now(),
      finishedAt: nextState.finishedAt ?? null,
      // A terminal state read from the server needs no duplicate publication.
      gameOverPublishedAt: nextState.phase === 'over' && nextState.winner
        && Number.isSafeInteger(nextState.finishedAt) && nextState.finishedAt > 0
        && (!nextState.roomCode || nextState.roomCode === remoteCode) ? new Date().toISOString() : undefined,
      turnClock: normalizedTurnClock(nextState.turnClock || previousTurnClock),
      matchScore: normalizedMatchScore(nextState.matchScore || previousMatchScore),
    };
    state = remoteState;
    if (cubeChanged && roomSettingsPending) void loadRoomRollMode(botAnalysisStartupGeneration);
    if (!state.winner && state.startedAt !== previousStartedAt) {
      document.getElementById('game-over')?.remove();
      document.getElementById('match-between')?.setAttribute('hidden', '');
      continuationEpoch = null;
      continuationRetry = null;
      rematchActionFailed = false; rematchActionBusy = false; gameOverActionStarted = null;
    }
    undoStack = restoreCurrentTurnUndo(remoteState);
    // A watcher is not a participant in the finished game. Leave before any
    // incoming-move animation or player-only result handling can run.
    if (spectatorMode && (state.phase === 'over' || state.winner)) {
      isApplyingRemote = false;
      onGameOver();
      return;
    }
    if (state.phase === 'over' && state.rematch?.status === 'accepted' && isRemoteHost() && !window.NarduRooms?.rematchAction) {
      isApplyingRemote = false;
      startNextGame({ publish: true });
      return;
    }
    pending = null;
    playIncomingMoveSounds(incomingMoveSounds);
    if (individualDie) {
      void animateIndividualOpeningDie(individualDie);
    } else if (animateIncomingOpeningRoll) {
      isRolling = true;
      render();
      animateRemoteIncomingOpeningRoll();
    } else if (animateIncomingRoll) {
      isRolling = true;
      render();
      animateRemoteIncomingRoll();
    } else if (previousStateForAnimation && incomingMoveAnimations.length > 0) {
      state = {
        ...JSON.parse(JSON.stringify(previousStateForAnimation)),
        selected: null,
        hints: [],
        fullHints: [],
        mode,
        playerColor,
        viewColor,
        roomCode: remoteCode,
      };
      animateRemoteIncomingMoves(incomingMoveAnimations, remoteState);
    } else {
      render();
      if (state.phase === 'over' && state.winner) onGameOver();
      ensureAutoProgress(650);
    }
    isApplyingRemote = false;
  }

  function receiveRemoteState(nextState, version) {
    if (practiceMode || !nextState || !Number.isFinite(version) || version <= remoteVersion) return false;
    applyRemoteState(nextState, version);
    return true;
  }

  function historyMoveKey(item) {
    return `${item.at || ''}|${item.color || ''}|${item.from || ''}|${item.to || ''}|${item.die || ''}`;
  }

  function isHistoryMove(item) {
    return item && item.color && item.from !== undefined && item.to !== undefined && item.die !== undefined;
  }

  function collectIncomingRemoteMoveSounds(nextState) {
    const history = (nextState?.history || []).filter(isHistoryMove);
    const fresh = [];
    history.forEach(item => {
      const key = historyMoveKey(item);
      if (remoteMoveSoundKeys.has(key)) return;
      remoteMoveSoundKeys.add(key);
      if (remoteMoveSoundReady && item.color !== playerColor) fresh.push(item);
    });
    if (remoteMoveSoundKeys.size > 160) {
      remoteMoveSoundKeys = new Set([...remoteMoveSoundKeys].slice(-80));
    }
    remoteMoveSoundReady = true;
    return fresh.reverse();
  }

  function playIncomingMoveSounds(moves) {
    let offset = 0;
    moves.forEach(move => {
      const kind = moveSoundKind(move);
      markGameplaySound(kind, offset);
      schedule(() => playMoveSound(move), offset);
      offset += kind === 'bearOff' ? 240 : 180;
    });
  }

  function canAnimateIncomingRemoteMove(move) {
    if (!move || move.color === playerColor) return false;
    const from = Number(move.from);
    if (!Number.isInteger(from) || from < 1 || from > 24) return false;
    const to = remoteMoveTarget(move);
    if (to !== 0 && (!Number.isInteger(to) || to < 1 || to > 24)) return false;
    return true;
  }

  function remoteMoveTarget(move) {
    return move?.to === 'снято' || move?.to === 'borne-off' ? 0 : Number(move?.to);
  }

  function animateRemoteIncomingMoves(moves, remoteState) {
    const generation = botAnalysisStartupGeneration;
    incomingMoveTarget = remoteState;
    const isCurrent = () => generation === botAnalysisStartupGeneration && incomingMoveTarget === remoteState;
    isAnimating = true;
    let index = 0;

    function finish() {
      if (!isCurrent()) return;
      incomingMoveTarget = null;
      isAnimating = false;
      state = remoteState;
      render();
      if (state.phase === 'over' && state.winner) onGameOver();
      else ensureAutoProgress(650);
    }

    function step() {
      if (!isCurrent()) return;
      if (index >= moves.length) {
        finish();
        return;
      }
      const move = moves[index++];
      const from = Number(move.from);
      const to = remoteMoveTarget(move);
      if (NarduGame.pointColor(state, from) !== move.color) {
        finish();
        return;
      }
      visualAnimationWithDeadline(() => NarduBoardEngine.animateCheckerMove({
        from,
        to,
        color: move.color,
        destinationCount: landingStackSize(to, move.color),
      }), CHECKER_VISUAL_TIMEOUT_MS, 'Incoming checker animation').then(() => {
        if (!isCurrent()) return;
        const applied = NarduGame.applyMove(state, from, move.die, { autoEnd: false });
        if (!applied) {
          finish();
          return;
        }
        render();
        if (state.phase === 'over' || state.winner) {
          finish();
          return;
        }
        schedule(step, 60);
      }).catch(error => {
        console.warn('Incoming checker animation failed', error?.message || error);
        finish();
      });
    }

    step();
  }

  function handleRemoteRoomMissing() {
    if (mode !== 'remote' || state?.phase === 'waiting') {
      leaveRoomToLobby(false);
      return;
    }
    if (state?.winner) {
      onGameOver();
      return;
    }
    leaveRoomToLobby(false);
  }

  function shouldAnimateIncomingRemoteRoll(nextState) {
    if (mode !== 'remote' || !nextState || nextState.phase !== 'move') return false;
    // Transferring an already-visible pair is not another throw.
    if (window.NarduOpeningTurn?.isOpeningTurn(nextState)) return false;
    if (!nextState.rollToken || remoteAnimatedRollTokens.has(nextState.rollToken)) return false;
    if (!Array.isArray(nextState.rolled) || nextState.rolled.length === 0) return false;
    if (nextState.turn === playerColor) return false;
    if (state?.rollToken === nextState.rollToken) return false;
    remoteAnimatedRollTokens.add(nextState.rollToken);
    if (remoteAnimatedRollTokens.size > 24) {
      remoteAnimatedRollTokens = new Set([...remoteAnimatedRollTokens].slice(-12));
    }
    return true;
  }

  function shouldAnimateIncomingRemoteOpeningRoll(nextState) {
    if(window.NarduIndividualOpening?.uses(nextState))return false;
    if (mode !== 'remote' || !nextState || nextState.phase !== 'opening-result') return false;
    if (!nextState.openingRoll?.host || !nextState.openingRoll?.guest) return false;
    if (!nextState.rollToken || remoteAnimatedRollTokens.has(nextState.rollToken)) return false;
    if (state?.rollToken === nextState.rollToken) return false;
    remoteAnimatedRollTokens.add(nextState.rollToken);
    if (remoteAnimatedRollTokens.size > 24) {
      remoteAnimatedRollTokens = new Set([...remoteAnimatedRollTokens].slice(-12));
    }
    return true;
  }

  function animateRemoteIncomingOpeningRoll() {
    const token = state.rollToken;
    const opening = state.openingRoll;
    const boardDiceLayer = document.getElementById('board-dice-layer');
    if (boardDiceLayer) boardDiceLayer.dataset.boardDiceCount = '2';
    NarduSound.dice();

    visualAnimationWithDeadline(() => Promise.all([
      NarduBoardEngine.animateOpeningRoll({
        layer: boardDiceLayer,
        opening,
        token,
        duration: state.openingRoll?.fairDiceProof?.protocol === 'system-csprng-v1' ? 380 : 800,
      }),
      trayRollAnimation(),
    ]), DICE_VISUAL_TIMEOUT_MS, 'Incoming opening dice animation').then(() => {
      isRolling = false;
      if (state.rollToken !== token) {
        render();
        return;
      }
      render();
      scheduleOpeningTurnRoll(OPENING_RESULT_PAUSE_MS);
    }).catch(error => {
      console.warn('Incoming opening roll animation failed', error?.message || error);
      isRolling = false;
      render();
      if (state.rollToken === token) scheduleOpeningTurnRoll(OPENING_RESULT_PAUSE_MS);
    });
  }

  function animateRemoteIncomingRoll() {
    const token = state.rollToken;
    const rollingTurn = state.turn;
    const faces = boardDiceFaces(state.rolled || []);
    const boardDiceLayer = document.getElementById('board-dice-layer');
    if (boardDiceLayer) boardDiceLayer.dataset.boardDiceCount = String(faces.length);
    NarduSound.dice();

    visualAnimationWithDeadline(() => Promise.all([
      NarduBoardEngine.animateDiceRoll({
        layer: boardDiceLayer,
        faces,
        color: rollingTurn,
        token,
        duration: state.history?.[0]?.fairDiceProof?.protocol === 'system-csprng-v1' ? 380 : undefined,
      }),
      trayRollAnimation(),
    ]), DICE_VISUAL_TIMEOUT_MS, 'Incoming turn dice animation').then(() => {
      isRolling = false;
      if (state.rollToken !== token) {
        render();
        return;
      }
      render();
      ensureAutoProgress(650);
    }).catch(error => {
      console.warn('Incoming dice animation failed', error?.message || error);
      isRolling = false;
      render();
      ensureAutoProgress(650);
    });
  }

  function renderUndo() {
    const confirm = document.getElementById('confirm-turn-btn');
    if (confirm) {
      const ready = canConfirmTurn();
      // Match the dice half even when the dark player sees a rotated board.
      if (ready) confirm.dataset.side = state.turn === viewColor ? 'right' : 'left';
      confirm.hidden = !ready;
      confirm.disabled = !ready;
    }
    const btn = document.getElementById('undo-btn');
    if (!btn) return;
    const canUndo = undoStack.length > 0 && !isAnimating && !isRolling && !isChainingMove
      && state.phase === 'move' && isMyTurn() && !(practiceMode && practiceGuidePaused());
    btn.disabled = !canUndo;
    btn.title = canUndo ? tr('undo_last_title') : tr('no_undo_title');
  }

  function renderResign() {
    const btn = document.getElementById('resign-btn');
    if (!btn) return;
    const canResign = state && !spectatorMode
      && state.phase !== 'waiting'
      && state.phase !== 'over'
      && !state.winner
      && !isAnimating
      && !isRolling
      && !isChainingMove
      && !remoteResignation
      && !botAnalysisRestorePending;
    btn.disabled = !canResign;
    btn.title = canResign ? tr('resign_title') : tr('cannot_resign_title');
    const flag = document.getElementById('resign-flag');
    if (flag) {
      flag.hidden = spectatorMode || practiceMode || !(state?.matchScore?.target > 0) || ['waiting', 'over'].includes(state.phase);
      flag.disabled = !canResign;
      flag.title = btn.title;
      flag.setAttribute('aria-label', tr('resign_title'));
    }
    const dialog = document.getElementById('match-resign');
    if (!dialog?.open) return;
    if (state.winner || spectatorMode || resignationChoice?.key !== resignationKey()) {
      dialog.close();
      return;
    }
    // A checker animation may briefly block submission. Leave the choice
    // open while the player, current stake and projected score are unchanged.
    document.getElementById('resign-game').disabled = !canResign;
    document.getElementById('resign-match').disabled = !canResign;
  }

  /* ── dice & roll button rendering ─────────── */
  function renderDice() {
    renderRollButton();
    renderCube();
    const row = document.getElementById('dice-row');
    if (!row) return;
    row.innerHTML = '';

    if (state.phase === 'over') return;
    if (practiceMode && practiceGuidePaused()) return;

    if (roomSettingsPending) {
      addDiceMessage(row, tr(roomSettingsError ? 'room_settings_failed' : 'preparing'));
      return;
    }

    if (botAnalysisRestorePending) {
      addDiceMessage(row, tr(botAnalysisRestoreError ? 'restore_failed' : 'preparing'));
      return;
    }

    if (state.phase === 'waiting') {
      addDiceMessage(row, tr('dice_wait_opponent'));
      return;
    }

    if (state.phase === 'opening' || state.phase === 'opening-result') {
      if (state.phase === 'opening') {
        addDiceMessage(row, tr(openingPrompt().hint));
      } else if (isRolling) {
        addDiceMessage(row, tr('dice_opening_rolling'));
      } else if (state.turn && !isMyTurn()) {
        addDiceMessage(row, tr('dice_opponent_turn'));
      } else {
        addDiceMessage(row, tr('dice_your_first'));
      }
      return;
    }

    if (state.cube?.pending) { addDiceMessage(row, tr('cube_wait')); return; }
    if (cubeRollChoiceRequired() && isMyTurn()) { addDiceMessage(row, cubeRollPrompt()); return; }
    if (state.phase === 'roll' || isRolling) {
      addDiceMessage(row, isMyTurn() ? tr(manualRollMode() && !isRolling ? 'dice_manual_roll' : 'dice_auto_roll') : tr('dice_opponent_turn'));
      return;
    }

    if (!isMyTurn()) {
      addDiceMessage(row, tr('dice_opponent_turn'));
      return;
    }

    /* show rolled dice */
    NarduBoardEngine.renderDice(row, state.rolled, {
      usedMask: NarduBoardEngine.usedDiceMask(state),
    });

    if (state.dice.length === 0) {
      if (!practiceMode && !turnConfirmation) addDiceMessage(row, tr('dice_done'));
    } else if (!hasCurrentMoves()) {
      addDiceMessage(row, tr('dice_no_moves'));
    }
  }

  function addDiceMessage(row, text) {
    const wait = document.createElement('div');
    wait.className = 'dice-wait';
    wait.textContent = text;
    row.appendChild(wait);
  }

  function boardDiceFaces(faces) {
    if (faces.length === 4 && faces.every(face => face === faces[0])) {
      return faces.slice(0, 2);
    }
    return faces;
  }

  function boardDiceUsedMask() {
    if (state.phase === 'opening-result') {
      return state.rolled.map(() => false);
    }
    if (state.rolled.length === 4 && state.rolled.every(face => face === state.rolled[0])) {
      const usedCount = state.rolled.length - state.dice.length;
      return [usedCount >= 2, usedCount >= 4];
    }
    return NarduBoardEngine.usedDiceMask(state);
  }

  function renderBoardDice() {
    const layer = document.getElementById('board-dice-layer');
    if (!layer) return;
    // The active animation owns the existing canvas. Removing it here drops the
    // WebGL context for a frame and makes the dice flash or disappear.
    if (isRolling) return;
    layer.classList.remove('head-home-white', 'head-home-dark');

    if(state.phase==='opening'&&window.NarduIndividualOpening?.uses(state)){
      const p=window.NarduIndividualOpening.sources(state),current=p.length%2?p.slice(-1):p.slice(-2);
      if(current.length===1){
        const one=current[0];layer.classList.add('head-home-'+one.request.color);
        NarduBoardEngine.placeDiceLayer(layer,{color:one.request.color,diceCount:1,token:one.request.id});
        NarduBoardEngine.renderDice(layer,[one.dice[0]],{board:true,usedMask:[false]});
      }else if(current.length===2){
        layer.classList.add('head-home-white','head-home-dark');
        NarduBoardEngine.renderOpeningDice(layer,{host:{color:'white',die:current.find(p=>p.request.color==='white').dice[0]},
          guest:{color:'dark',die:current.find(p=>p.request.color==='dark').dice[0]}},{token:current.at(-1).request.id});
      }else NarduBoardEngine.renderDice(layer,[],{board:true});
      return;
    }

    if (state.phase === 'over' || state.rolled.length === 0) {
      NarduBoardEngine.renderDice(layer, [], { board: true });
      return;
    }

    if (state.phase === 'opening-result' && state.openingRoll) {
      layer.dataset.boardDiceCount = '2';
      layer.classList.add('head-home-white', 'head-home-dark');
      NarduBoardEngine.renderOpeningDice(layer, state.openingRoll, {
        token: state.rollToken,
      });
      return;
    }

    const faces = boardDiceFaces(state.rolled);
    layer.dataset.boardDiceCount = String(faces.length);
    layer.classList.add(state.turn === 'white' ? 'head-home-white' : 'head-home-dark');
    NarduBoardEngine.placeDiceLayer(layer, {
      color: state.turn,
      diceCount: faces.length,
      token: state.rollToken,
    });
    NarduBoardEngine.renderDice(layer, faces, {
      board: true,
      usedMask: boardDiceUsedMask(),
    });
  }

  function turnName(color) {
    if (spectatorMode) {
      const participant = [state?.openingRoll?.host, state?.openingRoll?.guest]
        .find(entry => entry?.color === color);
      return participant?.name ? localizedName(participant.name) : sideName(color);
    }
    if (mode === 'hotseat') return sideName(color);
    if (color === playerColor) {
      return window.NarduApp?.getUser?.()?.name || tr('you');
    }
    return localizedName(opponentName);
  }

  /* ── turn banners ─────────────────────────── */
  function paintTurnStatus(text, tone = 'waiting') {
    const status = document.querySelector('[data-turn-status]');
    const label = status?.querySelector('[data-turn-status-label]');
    if (!status || !label) return;
    if (status.dataset.tone !== tone) status.dataset.tone = tone;
    const turn = state?.turn === 'white' || state?.turn === 'dark' ? state.turn : '';
    if (status.dataset.turn !== turn) status.dataset.turn = turn;
    if (label.textContent !== text) label.textContent = text;
  }

  function currentTurnStatus() {
    if (!state) return { text: tr('turn_opening'), tone: 'waiting' };
    if (mode === 'remote' && !state.winner && (remoteResignation || remoteResignationFailed)) {
      return { text: tr(remoteResignation ? 'resigning' : 'resign_failed'), tone: 'waiting' };
    }
    if (typeof botPlannerError !== 'undefined' && botPlannerError && !state.winner) return { text: botPlannerError, tone: 'waiting' };
    if (fairDiceError) return { text: fairDiceError, tone: 'waiting' };
    if (typeof retryDiceNow === 'function') return { text: lang() === 'en'
      ? 'Reconnecting to verify the same roll…'
      : 'Восстанавливаем связь для подтверждения броска…', tone: 'waiting' };
    if (fairDiceInFlight && window.NarduRollTiming?.stage === 'checkpoint') return {
      text: lang() === 'en' ? 'Confirming the board…' : 'Подтверждаем позицию…', tone: 'waiting' };
    if (fairDiceInFlight) return { text: lang() === 'en' ? 'Preparing and verifying the dice roll…' : 'Подготавливаем и проверяем бросок…', tone: 'waiting' };
    if (botAnalysisRestorePending) return { text: tr(botAnalysisRestoreError ? 'restore_failed' : 'preparing'), tone: 'waiting' };
    if (state.phase === 'waiting') return { text: tr('turn_waiting'), tone: 'waiting' };
    if (state?.cube?.pending) return { text: tr('cube_wait'), tone: 'waiting' };
    if (cubeRollChoiceRequired() && isMyTurn()) return { text: cubeRollPrompt(), tone: 'active' };
    if (state.phase === 'over' || state.winner) {
      return {
        text: state.winner
          ? tr('turn_finished', { winner: turnName(state.winner) })
          : tr('turn_complete'),
        tone: 'complete',
      };
    }
    if (state.phase === 'opening') {
      const prompt = openingPrompt();
      return { text: tr(prompt.banner), tone: prompt.active ? 'active' : 'waiting' };
    }

    const activeName = state.turn === 'white' || state.turn === 'dark'
      ? turnName(state.turn)
      : tr('opponent');
    if (spectatorMode) {
      return { text: tr('turn_watching', { name: activeName }), tone: 'watching' };
    }
    if ((practiceMode && canConfirmPracticeTurn()) || canConfirmTurn()) {
      return { text: tr('turn_confirm'), tone: 'active' };
    }
    if (mode === 'hotseat') {
      return {
        text: tr(state.phase === 'move' ? 'turn_move_for' : 'turn_roll_for', { name: activeName }),
        tone: 'active',
      };
    }
    if (practiceMode && practiceGuidePaused()) return { text: tr('practice_paused'), tone: 'waiting' };
    if (!isMyTurn()) return { text: tr('turn_other', { name: activeName }), tone: 'waiting' };
    if (state.phase === 'opening-result') return {
      text: tr(window.NarduOpeningTurn?.usesOpeningDice(state) ? 'turn_opening_dice_move' : 'turn_your_first_roll'),
      tone: 'active',
    };
    if (state.phase === 'roll' || isRolling) {
      return { text: tr(manualRollMode() && !isRolling ? 'turn_your_manual_roll' : 'turn_your_roll'), tone: 'active' };
    }
    if (state.phase === 'move' && !hasCurrentMoves()) {
      return { text: tr(state.turnMoves?.length ? 'turn_played' : 'turn_no_moves'), tone: 'waiting' };
    }
    return { text: tr('turn_choose_move'), tone: 'active' };
  }

  function renderTurnStatus() {
    const status = currentTurnStatus();
    if (state.phase === 'move' && status.tone === 'active' && turnCompletion(true) === 'forced') {
      status.text = tr('turn_forced');
    }
    const selection = status.tone === 'active' && state.phase === 'move' && !isRolling ? pending : null;
    const example = selection?.diceUsageHint;
    if (example) {
      status.text = tr('turn_use_more_dice', {
        count: example.length,
        moves: example.map(move => `${move.from}→${move.bearOff ? tr('borne_off') : move.to} (${move.die})`).join(', '),
      });
    } else if (selection) {
      const tray = selectedBearOffAction();
      status.text = tr(!tray ? 'turn_choose_point' : state.hints.length ? 'turn_point_or_tray' : 'turn_tap_tray');
    }
    paintTurnStatus(status.text, status.tone);
  }

  function renderTurn() {
    document.querySelectorAll('.player').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.turn-banner').forEach(el => el.style.visibility = 'hidden');

    const opponentColor = playerColor === 'white' ? 'dark' : 'white';
    paintPlayerSideLabels(opponentColor);
    renderTurnStatus();

    if (state.turn !== 'white' && state.turn !== 'dark') return;

    const sel = state.turn === playerColor ? '.player.white' : '.player.dark';
    const meCard = document.querySelector(sel);
    if (meCard) {
      meCard.classList.add('active');
      const banner = meCard.querySelector('.turn-banner');
      if (banner) {
        banner.style.visibility = 'visible';
        banner.querySelector('span:last-child').textContent =
          state.phase === 'opening-result' ? tr('turn_first') : (state.phase === 'roll' && !manualRollMode() && !cubeRollChoiceRequired() ? tr('turn_auto_roll') : tr('turn_your'));
      }
    }
  }

  function paintPlayerSideLabels(opponentColor) {
    const app = window.NarduApp;
    const user = app?.getUser?.();
    const rated = !practiceMode && app?.isRatedUser?.(user);
    const me = spectatorMode ? remotePlayerCard(playerColor) : {
      name: user?.name || user?.nickname || tr('guest'),
      rating: rated ? user.rating : null,
      unrated: !rated,
    };
    let other;
    if (state.phase === 'waiting') {
      other = { name: tr('waiting_opponent'), initial: '–' };
    } else if (mode === 'remote') {
      other = remotePlayerCard(opponentColor);
    } else {
      other = { name: localizedName(opponentName), initial: mode === 'bot' ? tr('bot_initial') : null, unrated: true };
    }
    paintPlayerCard('you', playerColor, me);
    paintPlayerCard('opp', opponentColor, other);
  }

  function remotePlayerCard(color) {
    // The guest seat may be occupied by a registered player. Only the public
    // room response can supply their visible rating, never the URL's oppR.
    const role = color === 'white' ? 'host' : 'guest';
    const name = cardRoom?.[`${role}Name`] || (spectatorMode ? turnName(color) : localizedName(opponentName));
    const registered = cardRoom?.[`${role}Registered`];
    const visible = registered === true && cardRoom[`${role}RatingEligible`] !== false;
    return { name, rating: visible ? cardRoom[`${role}Rating`] : null, unrated: registered === false };
  }

  function paintPlayerCard(slot, color, { name, initial, rating, unrated }) {
    const visible = Number.isFinite(rating) && rating > 0;
    const tier = visible ? window.NarduApp?.ratingTierFor?.(rating) : null;
    document.querySelectorAll(`[data-${slot}-name]`).forEach(el => {
      if (el.textContent !== name) el.textContent = name;
    });
    const avatar = document.querySelector(`[data-${slot}-initial]`);
    if (avatar) avatar.textContent = initial || Array.from(String(name).trim())[0]?.toUpperCase() || '?';
    const pill = document.querySelector(`[data-${slot}-tier]`);
    if (pill) {
      pill.hidden = !tier && !unrated;
      pill.className = 'tier-pill ' + (tier?.toLowerCase() || 'muted');
      pill.textContent = tier ? window.NarduApp.tierLabel(tier) : unrated ? tr('unrated') : '';
    }
    const side = document.querySelector(`[data-${slot}-side]`);
    if (side) side.textContent = visible ? `${sideName(color)} · ${rating}` : sideName(color);
  }

  function matchNow() { return Date.now() + clockOffsetMs; }

  // Only the coordinator can finalize an online timeout. Use the same
  // heartbeat as the room, including after waking a suspended phone.
  function receiveMatchClock(data) {
    if (!data || !state) return;
    if (Number.isFinite(data.version) && data.version < (mode === 'bot' ? botAnalysisVersion : remoteVersion)) return;
    if (Number.isSafeInteger(data.serverNowMs)) clockOffsetMs = data.serverNowMs - Date.now();
    const clock = data.matchClock || data.state?.matchClock;
    if (!clock || !state.matchClock || data.state && data.state.startedAt !== state.startedAt) return;
    if (clock.active !== window.NarduCube.clockPlayer(state)) return;
    state.matchClock = { ...clock };
  }

  async function checkExpiredMatch() {
    if (spectatorMode || state.winner || Date.now() < expiryCheckAt || !remoteCode || botAnalysisRestorePending) return;
    expiryCheckAt = Date.now() + 1500;
    const game = state.startedAt, code = remoteCode;
    try {
      const data = await window.NarduRooms.updatePresence(code, { color: playerColor });
      if (state?.startedAt !== game || remoteCode !== code) return;
      receiveMatchClock(data);
      if (data.state?.startedAt !== game || !data.state?.winner) return;
      if (mode === 'remote') receiveRemoteState(data.state, data.version);
      else if (mode === 'bot') acceptTimedBotResult(data);
    } catch { /* Reconcile on the next heartbeat, never manufacture a winner. */ }
  }

  function acceptTimedBotResult(data) {
    if (!data.state?.history?.[0]?.matchTimeout || data.state.startedAt !== state.startedAt
      || state.history?.[0]?.matchTimeout || data.version < botAnalysisVersion) return;
    botAnalysisStartupGeneration++;
    cancelBotTurnActivity();
    isRolling = isAnimating = isChainingMove = false;
    fairDiceError = '';
    gameOverPublishPromise = null;
    botAnalysisVersion = data.version;
    state = normalizeRestoredState(data.state, new URL(location.href));
    state.gameOverPublishedAt = new Date().toISOString();
    attachRuntimeStateFields(remoteCode);
    render();
    onGameOver();
  }

  function updateMatchClock() {
    if (!state?.matchClock) return;
    const cube = window.NarduCube;
    const now = matchNow();
    const view = cube.clockView(state, now);
    const online = mode !== 'hotseat' && remoteCode && window.NarduRooms?.updatePresence;
    if (view.expired && !state.winner) {
      if (online) void checkExpiredMatch();
      else {
        cube.syncMatchClock(state, state, now, state.matchClock.seconds);
        clearSelection();
        undoStack = [];
        cancelBotTurnActivity();
        render();
        onGameOver();
        return;
      }
    }
    if (view.active !== cube.clockPlayer(state) && !view.expired) {
      cube.syncMatchClock(state, state, now, state.matchClock.seconds);
    }
    const current = cube.clockView(state, now);
    const warn = current.active && !current.delayMs && !state.winner;
    const mine = mode === 'hotseat' || current.active === playerColor;
    const message = document.getElementById('clock-warning');
    if (message) {
      message.hidden = !warn || spectatorMode || !mine;
      const label = tr(current.expired ? 'clock_expired' : 'clock_main');
      if (!message.hidden && message.textContent !== label) message.textContent = label;
    }
    if (warn && !spectatorMode && mine && clockWarningFor !== current.active) {
      clockWarningFor = current.active;
      window.NarduSound?.clockWarning?.();
    }
    if (!warn) clockWarningFor = null;
  }

  function startStatTimer() {
    renderPlayerStats();
    statTimer = setInterval(renderPlayerStats, state.matchClock ? 200 : 1000);
  }

  function renderPlayerStats() {
    if (!state) return;
    syncTurnClock();
    if (state.matchClock) updateMatchClock();
    const score = normalizedMatchScore(state.matchScore);
    const pill = document.querySelector('[data-match-target]');
    if (pill) {
      pill.hidden = practiceMode || score.target < 0;
      const label = pill.hidden ? '' : window.NarduApp.formatMatchTarget(score.target);
      if (pill.textContent !== label) pill.textContent = label;
    }
    const opponentColor = playerColor === 'white' ? 'dark' : 'white';
    paintCardStats('.player.white', playerColor);
    paintCardStats('.player.dark', opponentColor);
    ensureBotTurnLiveness();
  }

  function paintCardStats(selector, color) {
    const card = document.querySelector(selector);
    if (!card || !color) return;
    if (window.NarduCube?.uses(state)) {
      const label = card.querySelector('[data-i18n="stat_match"]');
      if (label) label.textContent = tr('cube_points');
    }
    const matchNode = card.querySelector('[data-stat="match"]');
    if (matchNode?.parentElement) matchNode.parentElement.hidden = normalizedMatchScore(state.matchScore).target < 0;
    const clock = state.matchClock && window.NarduCube.clockView(state, matchNow());
    const time = card.querySelector('[data-stat="time"]');
    if (time?.dataset) {
      const active = clock && !state.winner && clock.active === color;
      time.dataset.clock = !clock ? '' : !active ? 'paused' : clock.delayMs ? 'delay' : 'main';
      const delay = active && clock.delayMs ? Math.ceil(clock.delayMs / 1000) : 0;
      if (delay) time.dataset.delay = String(delay);
      else delete time.dataset.delay;
      time.title = delay ? tr('clock_delay') + ' · ' + delay : active ? tr('clock_main') : '';
    }
    const stats = {
      time: formatElapsed(clock ? Math.ceil(clock[color] / 1000) * 1000 : turnClockMs(color)),
      onboard: String(onBoardCount(color)),
      match: formatMatchScore(color),
      towin: String(remainingPips(color)),
    };
    Object.entries(stats).forEach(([key, value]) => {
      const node = card.querySelector(`[data-stat="${key}"]`);
      if (node && node.textContent !== value) node.textContent = value;
    });
  }

  function formatElapsed(ms) {
    const total = Math.floor(ms / 1000);
    const seconds = total % 60;
    const minutes = Math.floor(total / 60) % 60;
    const hours = Math.floor(total / 3600);
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function onBoardCount(color) {
    return Object.values(state?.points || {}).reduce((total, point) => (
      total + (point.color === color ? point.count : 0)
    ), 0);
  }

  function normalizedTurnClock(source = {}) {
    source ||= {};
    const active = source.active === 'white' || source.active === 'dark' ? source.active : null;
    return {
      white: Number(source.white) || 0,
      dark: Number(source.dark) || 0,
      active,
      startedAt: active ? (Number(source.startedAt) || Date.now()) : null,
    };
  }

  function clockActiveColor() {
    if (!state || state.winner || state.finishedAt || (practiceMode && practiceGuidePaused())) return null;
    if (state.phase === 'waiting' || state.phase === 'opening' || state.phase === 'over') return null;
    return state.turn === 'white' || state.turn === 'dark' ? state.turn : null;
  }

  function syncTurnClock(now = Date.now()) {
    if (!state) return;
    const clock = normalizedTurnClock(state.turnClock);
    if (clock.active && clock.startedAt) {
      clock[clock.active] += Math.max(0, now - clock.startedAt);
    }
    const active = clockActiveColor();
    clock.active = active;
    clock.startedAt = active ? now : null;
    state.turnClock = clock;
  }

  function turnClockMs(color) {
    const clock = normalizedTurnClock(state?.turnClock);
    return clock[color] || 0;
  }

  function normalizedMatchScore(source = {}) {
    return {
      white: Number(source.white) || 0,
      dark: Number(source.dark) || 0,
      // -1 is an unlimited match. A nonzero sentinel also survives the
      // frozen checker engine's legacy score normalization unchanged.
      target: source.target === null || Number(source.target) === -1 ? -1 : Number(source.target) || 5,
      recordedWinner: source.recordedWinner || null,
    };
  }

  function formatMatchScore(color) {
    const score = normalizedMatchScore(state?.matchScore);
    return score.target < 0 ? '' : `${score[color] || 0}/${score.target}`;
  }

  function remainingPips(color) {
    if (typeof NarduGame.pipsFor === 'function') {
      return NarduGame.pipsFor(state, color);
    }
    return Object.entries(state?.points || {}).reduce((total, [point, data]) => {
      if (data.color !== color) return total;
      const pos = NarduGame.pathPos(color, Number(point), state);
      return total + data.count * Math.max(0, 24 - pos);
    }, 0);
  }

  /* ── history ──────────────────────────────── */
  // Keep the complete journal, but do not recreate its proof/details DOM for
  // every checker selection or animation frame. Signatures are snapshots, not
  // object identities: an in-place mutation of an old proof must invalidate it.
  let historyRenderCache = null;
  function renderHistory() {
    const list = document.getElementById('history-list') || document.querySelector('.history');
    if (!list) return;
    window.NarduVerifyUI?.setGameContext(document.getElementById('room-verify') || list.parentElement, state);
    const items = state.history || [];
    const contextKey = JSON.stringify([lang(), sideName('white'), sideName('dark'), turnName('white'), turnName('dark'),
      remoteCode || state.roomCode, state.variant, state.startedAt, state.gameId, state.fairDiceGameId,
      state.fairDice, state.fairDicePolicy, state.mode, state.analysis?.playerColor, mode, spectatorMode, playerColor]);
    const controls = window.NarduVerifyUI?.rollControls;
    let signatures;
    try {
      if (items.length <= 20000) {
        let size = 0;
        signatures = items.map(item => {
          const signature = JSON.stringify(item, (key, value) => {
            // Non-JSON numbers/types can stringify as the same null/omission
            // as a different record. Never reuse old proof DOM in that case.
            if (typeof value === 'number' && !Number.isFinite(value)
              || ['function', 'symbol', 'bigint'].includes(typeof value)) throw new Error('Uncacheable history record');
            return value;
          });
          size += signature?.length || 0;
          if (size > 8 * 1024 * 1024) throw new Error('History signature cache limit');
          return signature;
        });
      }
    } catch (_) { signatures = undefined; }
    const cached = historyRenderCache;
    const sameContext = signatures && cached && cached.list === list && cached.source === state
      && cached.contextKey === contextKey && cached.controls === controls;
    const delta = sameContext ? items.length - cached.signatures.length : -1;
    const unchangedSuffix = delta >= 0 && cached.signatures.every((signature, index) => signature === signatures[index + delta]);
    if (unchangedSuffix && delta === 0) return;
    const remember = () => {
      historyRenderCache = signatures ? { list, source: state, contextKey, controls, signatures } : null;
    };
    if (!items.length) {
      if (practiceMode) {
        list.replaceChildren();
        remember();
        return;
      }
      list.innerHTML = `
        <div class="hist-item">
          <div class="n">01</div>
          <div>
            <div class="lbl"><span class="swatch dark"></span><span>${tr('history_wait_opening')}</span></div>
            <div class="sub">${tr('history_wait_opening_sub')}</div>
          </div>
        </div>`;
      remember();
      return;
    }
    const rowMarkup = (item, index) => {
      const number = String(items.length - index).padStart(2, '0');
      if (item.waiting) {
        return historyMarkup(number, 'white', tr('history_room_created'), tr('history_code_wait', { code: item.roomCode || '—' }));
      }
      if (item.cubeAction) return historyMarkup(number, item.color, tr('cube_' + ({offer:'offer',take:'take',drop:'drop'}[item.cubeAction] || 'offer')), `${turnName(item.color)} · ×${item.value}`);
      if (item.opening) {
        const rerollText = item.rerolls ? tr('history_rerolls', { count: item.rerolls }) : '';
        // The signed opening record keeps the original names. Localize only the bot seat.
        const openingName = (name, color) => mode === 'bot' && color !== playerColor
          ? turnName(color) : name || sideName(color);
        return historyMarkup(number, item.winnerColor, tr('history_opening_roll'), `${openingName(item.hostName, 'white')} ${item.host} : ${openingName(item.guestName, 'dark')} ${item.guest} — ${tr('history_first_turn')}: ${turnName(item.winnerColor)}${rerollText}`, item.sha256, item);
      }
      if (item.openingMove) {
        return historyMarkup(number, item.color, tr('history_first_move'), tr('history_starting_dice', { roll: item.roll }), item.sha256, item);
      }
      if (item.roll) {
        return historyMarkup(number, item.color, tr('history_rolls', { name: turnName(item.color) }), item.roll, item.sha256, item);
      }
      if (item.matchTimeout) {
        return historyMarkup(number, item.color, tr('clock_expired'), tr('history_victory', { winner: turnName(item.winnerColor) }));
      }
      if (item.networkLoss) {
        return historyMarkup(number, item.color, localizedMessage(item.message) || tr('history_connection_lost'), tr('history_victory', { winner: turnName(item.winnerColor) }));
      }
      if (item.leave) {
        return historyMarkup(number, item.color, tr('history_leaves', { name: turnName(item.color) }), tr('history_victory', { winner: turnName(item.winnerColor) }));
      }
      if (item.resign) {
        return historyMarkup(number, item.color, tr('history_resigns', { name: turnName(item.color) }), tr('history_victory', { winner: turnName(item.winnerColor) }));
      }
      const to = item.to === 'снято' ? tr('borne_off') : item.to;
      return historyMarkup(number, item.color, tr('history_moves', { name: turnName(item.color) }), `${item.from} → ${to}, ${tr('history_die', { die: item.die })}`);
    };
    if (unchangedSuffix && delta > 0 && cached.signatures.length > 0 && typeof list.insertAdjacentHTML === 'function') {
      list.insertAdjacentHTML('afterbegin', items.slice(0, delta).map(rowMarkup).join(''));
    } else list.innerHTML = items.map(rowMarkup).join('');
    remember();
  }

  function historyMarkup(number, color, title, sub, sha256 = '', rollItem) {
    const safeTitle = String(title).replace(/[&<>"']/g, escapeHtml);
    const safeSub = String(sub).replace(/[&<>"']/g, escapeHtml);
    const safeHash = String(sha256 || '').replace(/[&<>"']/g, escapeHtml);
    const hashBlock = safeHash ? `
          <div class="fair-hash">
            <span>SHA-256</span>
            <code>${safeHash}</code>
            <button type="button" data-copy-hash="${safeHash}" title="${tr('copy_sha')}">${tr('copy')}</button>
            ${rollItem ? window.NarduVerifyUI?.rollControls(rollItem, { lang: lang(), context: { roomCode: remoteCode || state.roomCode, variant: state.variant } }) || '' : ''}
          </div>` : '';
    return `
      <div class="hist-item">
        <div class="n">${number}</div>
        <div>
          <div class="lbl"><span class="swatch ${color === 'white' ? 'white' : 'dark'}"></span><span>${safeTitle}</span></div>
          <div class="sub">${safeSub}</div>
          ${hashBlock}
        </div>
      </div>`;
  }

  function escapeHtml(ch) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] || ch;
  }

  async function copyHashToClipboard(hash, button) {
    if (!hash) return;
    const fallbackCopy = () => {
      const area = document.createElement('textarea');
      area.value = hash;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.focus();
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      if (!copied) throw new Error('fallback copy failed');
    };
    try {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(hash);
        } catch {
          fallbackCopy();
        }
      } else {
        fallbackCopy();
      }
      if (button) {
        const previous = button.textContent;
        button.textContent = tr('copied');
        button.disabled = true;
        setTimeout(() => {
          button.textContent = previous || tr('copy');
          button.disabled = false;
        }, 1200);
      }
    } catch {
      if (button) button.textContent = tr('not_copied');
    }
  }

  /* ── helpers ──────────────────────────────── */
  function isMyTurn() {
    if (cubeBusy || state?.cube?.pending || roomSettingsPending || spectatorMode || remoteResignation || botAnalysisRestorePending || fairDiceError || (typeof botPlannerError !== 'undefined' && botPlannerError)) return false;
    if (mode === 'hotseat') return true;
    return state.turn === playerColor;
  }

  function isRemoteHost() {
    return mode === 'remote' && new URL(location.href).searchParams.get('host') === '1';
  }

  function leaveRoomToLobby(closeRoom = true) {
    clearAll();
    if (closeRoom && window.NarduRoom?.leaveToLobby) {
      const epoch = state?.startedAt;
      const retry = () => {
        if (state?.winner && state.startedAt === epoch) {
          gameOverActionStarted = null;
          if (mode === 'remote') startRemoteSync();
          renderGameOverModal();
        }
      };
      Promise.resolve(window.NarduRoom.leaveToLobby({ immediate: Boolean(state?.winner) }))
        .then(result => { if (result === false) retry(); }).catch(retry);
      return;
    }
    if (!closeRoom && window.NarduRoom?.closeCurrentRoom) {
      window.NarduRoom.closeCurrentRoom()
        .then(() => { location.href = 'index.html'; })
        .catch(error => console.warn('Could not close room before lobby navigation', error?.message || error));
      return;
    }
    location.href = 'index.html';
  }

  function schedule(fn, ms) {
    const t = setTimeout(fn, ms);
    timers.push(t);
    return t;
  }

  function visualAnimationWithDeadline(start, timeoutMs, label) {
    const waitMs = Math.max(1, Number(timeoutMs) || 1);
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        console.warn(`${label || 'Visual animation'} timed out; continuing the saved game state`);
        resolve({ timedOut: true });
      }, waitMs);
      Promise.resolve()
        .then(start)
        .then((value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }, (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        });
    });
  }

  function scheduleBotTurn(ms = 180) {
    if (mode !== 'bot' || !state || state.phase !== 'move' || isMyTurn() || state.winner
      || waitingForLongBotExperience()) return;
    const delay = Math.max(0, Number(ms) || 0);
    if (botTurnTimer) {
      const staleAfter = Math.max(2000, delay + 1500);
      if (Date.now() - botTurnScheduledAt <= staleAfter) return;
      clearTimeout(botTurnTimer);
      botTurnTimer = null;
    }
    botTurnScheduledAt = Date.now();
    botTurnTimer = schedule(() => {
      botTurnTimer = null;
      botTurnScheduledAt = 0;
      playBotTurn();
    }, delay);
  }

  function ensureBotTurnLiveness() {
    if (mode !== 'bot' || !state || state.phase !== 'move' || isMyTurn() || state.winner) return;
    if (isRolling || isAnimating || isChainingMove || botAnalysisRestorePending || fairDiceError || botPlannerError) return;
    const guardedLongWorkerTurn = variant === 'long'
      && botDifficulty === 'hard'
      && typeof window.NarduLongBotWorker?.plan === 'function';
    if (guardedLongWorkerTurn && botTurnActive && botTurnStartedAt > 0
      && Date.now() - botTurnStartedAt > BOT_TURN_STALE_MS) {
      console.warn('Stale bot turn cancelled; retrying the same saved position');
      cancelBotTurnActivity();
    }
    if (!botTurnActive) scheduleBotTurn(120);
  }

  function randomHex(bytes = 32) {
    const data = new Uint8Array(bytes);
    if (window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(data);
    } else {
      for (let i = 0; i < data.length; i += 1) data[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
  }

  function createGameRoomCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = new Uint8Array(8);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    const code = Array.from(bytes, value => alphabet[value % alphabet.length]).join('');
    return `${code.slice(0, 4)}-${code.slice(4)}`;
  }

  function startBotGameInNewRoom() {
    if (practiceMode) {
      location.reload();
      return;
    }
    const nextCode = createGameRoomCode();
    clearRoomSnapshots();
    const nextBot = { difficulty: 'hard', botName: tr('bot_hard'), botRating: 1500 };
    persistBotGameConfig(nextCode, null, nextBot);
    const url = new URL(location.href);
    ['room', 'host', 'guest', 'waiting', 'role', 'spectator', 'view'].forEach(key => url.searchParams.delete(key));
    url.searchParams.set('mode', 'bot');
    url.searchParams.set('game', nextCode);
    url.searchParams.set('opp', nextBot.botName);
    url.searchParams.set('oppR', String(nextBot.botRating));
    url.searchParams.set('variant', variant);
    url.searchParams.set('opponent', 'bot');
    url.searchParams.set('access', 'open');
    url.searchParams.set('difficulty', nextBot.difficulty);
    url.searchParams.set('matchTarget', String(state.matchScore.target));
    location.href = url.toString();
    return nextCode;
  }

  function utf8Bytes(input) {
    if (window.TextEncoder) return new TextEncoder().encode(input);
    const encoded = unescape(encodeURIComponent(input));
    return Uint8Array.from(encoded, ch => ch.charCodeAt(0));
  }

  function sha256HexFallback(input) {
    const k = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const bytes = Array.from(utf8Bytes(input));
    const bitLength = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    const high = Math.floor(bitLength / 0x100000000);
    const low = bitLength >>> 0;
    for (let shift = 24; shift >= 0; shift -= 8) bytes.push((high >>> shift) & 0xff);
    for (let shift = 24; shift >= 0; shift -= 8) bytes.push((low >>> shift) & 0xff);

    const rotr = (value, bits) => (value >>> bits) | (value << (32 - bits));
    for (let chunk = 0; chunk < bytes.length; chunk += 64) {
      const w = new Uint32Array(64);
      for (let i = 0; i < 16; i += 1) {
        const offset = chunk + i * 4;
        w[i] = ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i += 1) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i += 1) {
        const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (hh + s1 + ch + k[i] + w[i]) >>> 0;
        const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (s0 + maj) >>> 0;
        hh = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0;
      h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0;
      h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0;
      h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0;
      h[7] = (h[7] + hh) >>> 0;
    }
    return h.map(value => value.toString(16).padStart(8, '0')).join('');
  }

  async function sha256Hex(input) {
    if (window.crypto?.subtle) {
      try {
        const bytes = new TextEncoder().encode(input);
        const digest = await window.crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      } catch {
        // Privacy modes can expose crypto.subtle while rejecting digest().
      }
    }
    return sha256HexFallback(input);
  }

  function diceValuesFromHash(hash, count = 2) {
    const bytes = String(hash).match(/.{1,2}/g)?.map(part => parseInt(part, 16)).filter(Number.isFinite) || [];
    const values = [];
    for (const byte of bytes) {
      if (values.length >= count) break;
      if (byte < 252) values.push((byte % 6) + 1);
    }
    while (values.length < count) {
      const byte = bytes[values.length % Math.max(bytes.length, 1)] || Math.floor(Math.random() * 252);
      values.push((byte % 6) + 1);
    }
    return values;
  }

  function expandRollValues(values) {
    const [a, b] = values;
    return a === b ? [a, a, a, a] : [a, b];
  }

  function compactRollText(roll) {
    if (roll.length === 4 && roll.every(value => value === roll[0])) return `${roll[0]}:${roll[0]}`;
    return roll.join(':');
  }

  // Keep the original protected request suspended. The button, the network
  // coming back and the timer only wake this one operation, never roll again.
  async function waitForDiceRetry(delay, code, generation, game, phase, turn) {
    const active = () => isRolling && generation === botAnalysisStartupGeneration
      && remoteCode === code && state?.startedAt === game
      && state.phase === phase && state.turn === turn && !state.winner && !state.cube?.pending
      && !remoteResignation && !fairDiceError && !spectatorMode;
    if (!active() || retryDiceNow) return false;
    await new Promise(resolve => {
      const wake = () => {
        window.clearTimeout(timer);
        window.removeEventListener('online', wake);
        if (retryDiceNow === wake) retryDiceNow = null;
        resolve();
      };
      const timer = window.setTimeout(wake, delay);
      window.addEventListener('online', wake, { once: true });
      retryDiceNow = wake;
      render({ diceTransition: true });
    });
    if (!active()) return false;
    render({ diceTransition: true });
    return true;
  }

  async function shaDiceRoll({ label, color, noTie = false } = {}) {
    if (remoteCode && mode !== 'hotseat' && window.NarduRooms?.fairDicePolicy) {
      const code = remoteCode;
      const generation = botAnalysisStartupGeneration;
      const { startedAt, phase, turn } = state;
      const sameGame = () => code === remoteCode && generation === botAnalysisStartupGeneration
        && startedAt === state?.startedAt;
      const timing = window.NarduRollTiming;
      const policyStart = timing?.now();
      let policy = await window.NarduRooms.fairDicePolicy(code);
      // A protected request refreshes its epoch/variant inside requestFairDice.
      // Do not download the archive twice. Recheck a legacy result so an
      // explicitly enabled policy can never fall through to local dice.
      if (policy.required !== true) policy = await window.NarduRooms.fairDicePolicy(code, { refresh: true });
      if (!sameGame()) throw new Error('Dice request superseded.');
      if (policy.required) {
        timing?.begin(code, policy.gameId, label, color, policyStart);
        timing?.record(code, 'policy', policyStart);
        fairDiceInFlight = true;
        timing?.step('checkpoint');
        render({ diceTransition: true });
        const saved = await publishRemoteState({ protectedRoll: true,
          reserveRoll: mode === 'bot' && phase === 'roll' && label === 'turn-roll' });
        if (!sameGame() || state.phase !== phase || state.turn !== turn) throw new Error('Dice checkpoint superseded.');
        if (fairDiceError || (mode === 'bot' && !saved)) throw new Error('The protected room is paused.');
        timing?.step('proof');
        if (timing) render({ diceTransition: true });
        const proof = await window.NarduRooms.requestFairDice(code, {
          label: label === 'opening' ? 'opening' : 'roll',
          color: label === 'opening' ? 'none' : color,
        }, { isCurrent: sameGame, waitForRetry: delay => waitForDiceRetry(delay, code, generation, startedAt, phase, turn) });
        if (sameGame()) {
          fairDiceInFlight = false;
          timing?.identify(code, proof.request);
          timing?.step('apply');
        }
        return { hash: proof.sha256, input: proof.sha256Input, values: proof.dice.slice(),
          roll: expandRollValues(proof.dice), rerolls: proof.rerolls, proof };
      }
    }
    let rerolls = 0;
    while (true) {
      const seed = [
        'nardu',
        state.roomCode || 'local',
        label || 'roll',
        color || state.turn || 'none',
        state.history?.length || 0,
        state.matchScore?.white || 0,
        state.matchScore?.dark || 0,
        Date.now(),
        rerolls,
        randomHex(32),
      ].join('|');
      const hash = await sha256Hex(seed);
      const values = diceValuesFromHash(hash, 2);
      if (!noTie || values[0] !== values[1]) {
        return {
          hash,
          // A one-use preimage is disclosed only after its dice are known.
          // It does not expose a seed for subsequent rolls or prove commitment.
          input: seed,
          values,
          roll: expandRollValues(values),
          rerolls,
        };
      }
      rerolls += 1;
    }
  }
  function clearAll() {
    cancelBotTurnActivity();
    undoneRoll = null;
    const notice = document.getElementById('no-moves-notice');
    if (notice) notice.hidden = true;
    timers.forEach(clearTimeout); timers = [];
    if (autoRollTimer) clearTimeout(autoRollTimer);
    if (autoEndTimer) clearTimeout(autoEndTimer);
    if (remotePollTimer) clearInterval(remotePollTimer);
    if (statTimer) clearInterval(statTimer);
    autoRollTimer = null;
    autoEndTimer = null;
    remotePollTimer = null;
    statTimer = null;
    isRolling = false;
  }

  /* ── user actions ─────────────────────────── */
  function cubeRollChoiceRequired() {
    return window.NarduCube?.uses(state) && state.phase === 'roll'
      && (mode === 'hotseat' || (mode === 'remote' ? manualRollMode() : state.turn === playerColor));
  }

  function cubeDeadReason(color) {
    const cube = state?.cube, score = state?.matchScore;
    if (!window.NarduCube?.uses(state) || !cube || !score || score.target < 0 || cube.pending || cube.crawford
      || (color !== 'white' && color !== 'dark')
      || (cube.owner !== null && cube.owner !== color)
      || score[color] + cube.value < score.target) return '';
    return tr('cube_dead', { value: cube.value, target: score.target });
  }

  function cubeRollPrompt() {
    const color = mode === 'hotseat' ? state.turn : playerColor;
    if (window.NarduCube.canOffer(state, color)) return tr('cube_before_roll');
    const reason = state.cube.crawford ? tr('cube_crawford') : cubeDeadReason(color);
    return reason ? `${reason} ${tr('dice_manual_roll')}` : tr('dice_manual_roll');
  }

  function cubeInteractive() {
    const interruptible = mode === 'remote' && !manualRollMode()
      && (state?.cube?.pending || state?.turn !== playerColor);
    return !spectatorMode && !cubeBusy && !roomSettingsPending && !botAnalysisRestorePending
      && !fairDiceError && !remoteResignation && !botPlannerError
      && (interruptible || (!isRolling && !isAnimating && !isChainingMove)) && !waitingForLongBotExperience();
  }

  async function actOnCube(action, color = playerColor) {
    if (!cubeInteractive() || !window.NarduCube?.uses(state)) return;
    if (mode !== 'hotseat' && color !== playerColor && mode !== 'bot') return;
    cubeBusy = true;
    const actionEpoch = state.startedAt, actionRoom = remoteCode;
    let generation = botAnalysisStartupGeneration;
    try {
      if (autoRollTimer) clearTimeout(autoRollTimer);
      autoRollTimer = null;
      if (mode === 'remote' && window.NarduRooms?.cubeAction && window.NarduRooms?.configured?.()) {
        const code = remoteCode, epoch = state.startedAt;
        const payload = { action, startedAt: epoch, value: state.cube.value,
          by: action === 'offer' ? color : state.cube.pending?.by };
        const deadline = Date.now() + 10000;
        let result;
        do {
          result = await window.NarduRooms.cubeAction(code, payload);
          if (remoteCode !== code || state.startedAt !== epoch) return;
          if (!result.pending) break;
          if (Date.now() >= deadline) throw new Error('Current roll has not committed yet');
          await wait(300);
        } while (true);
        if (result.state && Number.isFinite(result.version) && result.version >= remoteVersion) {
          applyRemoteState(result.state, result.version);
        }
        generation = botAnalysisStartupGeneration;
        undoStack = [];
        return;
      }
      window.NarduCube.apply(state, action, color);
      undoStack = [];
      clearSelection();
      render();
      persistRoomSnapshot();
      if (state.winner) { onGameOver(); return; }
      await publishRemoteState({ force: true });
    } catch (error) {
      if (mode === 'remote' && (state.startedAt !== actionEpoch || remoteCode !== actionRoom)) return;
      if (mode === 'remote' && Number(error?.status) === 409) {
        await pollRemoteState({ force: true });
        generation = botAnalysisStartupGeneration;
        return;
      }
      await handleFairDiceFailure(error);
    } finally {
      if (generation === botAnalysisStartupGeneration
        || (mode === 'remote' && state.startedAt === actionEpoch && remoteCode === actionRoom)) {
        cubeBusy = false;
        render();
        ensureAutoProgress(600);
      }
    }
  }

  function scheduleCubeBotResponse() {
    if (mode !== 'bot' || cubeBotResponseTimer || cubeBusy || !state?.cube?.pending
      || state.cube.pending.to === playerColor || botAnalysisRestorePending || fairDiceError) return;
    const startedAt = state.startedAt;
    cubeBotResponseTimer = schedule(() => {
      cubeBotResponseTimer = null;
      if (state.startedAt !== startedAt || !state.cube?.pending) return;
      const color = NarduGame.opponentOf(playerColor);
      const action = window.NarduCube.botAction(state, color, NarduGame);
      if (action) void actOnCube(action, color);
    }, 650);
  }

  function renderCube() {
    const board = document.getElementById('board'), bar = board?.querySelector(':scope > .bar');
    if (!bar) return;
    const enabled = window.NarduCube?.uses(state) === true;
    board.classList.toggle('has-doubling-cube', enabled);
    const badge = document.getElementById('crawford-badge');
    if (badge) {
      badge.hidden = !(enabled && state.cube.crawford) && !state.matchCrawford;
      badge.textContent = tr('crawford');
    }
    let button = bar.querySelector('.doubling-cube');
    if (!enabled) { button?.remove(); document.getElementById('cube-offer-dialog')?.remove(); return; }
    if (!button) {
      button = document.createElement('button'); button.type = 'button'; button.className = 'doubling-cube';
      button.addEventListener('click', () => void actOnCube('offer', mode === 'hotseat' ? state.turn : playerColor));
      bar.appendChild(button);
    }
    const cube = state.cube;
    button.textContent = cube.value === 1 ? '64' : String(cube.value);
    button.dataset.value = String(cube.value);
    button.dataset.crawford = String(cube.crawford);
    button.dataset.owner = cube.owner || 'center';
    button.style.setProperty('--cube-position', '50%');
    if (cube.owner) {
      const home = NarduGame.pathFor(cube.owner, state)[23];
      const point = board.querySelector(`.point[data-point="${home}"]`);
      if (point) {
        const rect = point.getBoundingClientRect(), br = bar.getBoundingClientRect();
        button.style.setProperty('--cube-position', rect.top + rect.height / 2 < br.top + br.height / 2 ? '32%' : '68%');
      }
    }
    const color = mode === 'hotseat' ? state.turn : playerColor;
    const available = cubeInteractive() && window.NarduCube.canOffer(state, color);
    button.disabled = !available;
    button.title = cube.crawford ? tr('cube_crawford') : available ? tr('cube_offer')
      : cube.pending ? tr('cube_wait') : cubeDeadReason(color)
        || (cube.owner ? `${tr('cube_owner')}: ${sideName(cube.owner)}` : tr('cube_center'));
    button.setAttribute('aria-label', `${button.title.replace(/\.$/, '')}. ${tr('cube_stake')}: ${cube.value}`);
    const recipient = cube.pending && !spectatorMode && (mode === 'hotseat' || cube.pending.to === playerColor);
    let dialog = document.getElementById('cube-offer-dialog');
    if (!recipient) { dialog?.remove(); return; }
    if (!dialog) {
      dialog = document.createElement('div'); dialog.id = 'cube-offer-dialog'; dialog.className = 'cube-dialog-backdrop';
      dialog.innerHTML = '<section class="cube-dialog" role="alertdialog" aria-modal="true" aria-labelledby="cube-dialog-title" aria-describedby="cube-dialog-stake"><h2 id="cube-dialog-title"></h2><p id="cube-dialog-stake"></p><div class="cube-dialog-actions"><button type="button" data-cube-action="take"></button><button type="button" data-cube-action="drop"></button></div></section>';
      dialog.addEventListener('click', e => {
        const action = e.target.closest('[data-cube-action]')?.dataset.cubeAction;
        if (action) void actOnCube(action, state.cube.pending.to);
      });
      dialog.addEventListener('keydown', e => {
        if (e.key === 'Escape') e.preventDefault();
        if (e.key === 'Tab') {
          const buttons = [...dialog.querySelectorAll('button')];
          if (e.shiftKey && document.activeElement === buttons[0]) { e.preventDefault(); buttons[1].focus(); }
          else if (!e.shiftKey && document.activeElement === buttons[1]) { e.preventDefault(); buttons[0].focus(); }
        }
      });
      document.body.appendChild(dialog);
      dialog.querySelector('button').focus();
    }
    dialog.querySelector('h2').textContent = tr('cube_prompt');
    dialog.querySelector('p').textContent = `${tr('cube_stake')}: ${cube.value} → ${cube.pending.value}. ${tr('cube_drop')}: ${cube.value}.`;
    dialog.querySelectorAll('[data-cube-action]').forEach(b => {
      b.textContent = tr(b.dataset.cubeAction === 'take' ? 'cube_take' : 'cube_drop'); b.disabled = !cubeInteractive();
    });
  }

  function manualRollMode() {
    return !practiceMode && (mode === 'remote' ? roomDiceRollMode : state?.diceRollMode) === 'manual';
  }

  function canManualRoll() {
    if ((!manualRollMode() && !cubeRollChoiceRequired()) || cubeBusy || state?.cube?.pending || spectatorMode || roomSettingsPending || botAnalysisRestorePending
      || fairDiceError || remoteResignation || botPlannerError || !state || state.winner
      || isRolling || isAnimating || isChainingMove || waitingForLongBotExperience()) return false;
    if (state.phase === 'opening') {
      if(window.NarduIndividualOpening?.uses(state))return !individualRollIntent
        &&(mode!=='remote'||remoteVersion>0)&&window.NarduIndividualOpening.canRoll(state,playerColor);
      return mode !== 'remote' || isRemoteHost();
    }
    return state.phase === 'roll' && isMyTurn();
  }

  // The banner and the hint below the board follow the button's actual
  // availability. Legacy shared rolls and individual dice have different owners.
  function openingPrompt() {
    const waiting = { banner: 'turn_opening', hint: 'dice_opening_board' };
    if (roomSettingsPending) return { ...waiting, banner: roomSettingsError ? 'room_settings_failed' : 'preparing' };
    if (!manualRollMode() || spectatorMode || isRolling) return waiting;
    const individual = window.NarduIndividualOpening;
    if (individual?.uses(state)) {
      if (!individual.canRoll(state, playerColor)) {
        return { banner: 'opening_wait_other_die', hint: 'opening_wait_other_die' };
      }
      if (!canManualRoll()) return waiting;
      const count = individual.sources(state).length;
      return { banner: 'opening_press_own_die', active: true,
        hint: count && count % 2 === 0 ? 'opening_tie' : 'opening_roll_own_die' };
    }
    if (mode === 'remote' && !isRemoteHost()) {
      return { banner: 'opening_wait_host', hint: 'opening_wait_host' };
    }
    if (!canManualRoll()) return waiting;
    return { banner: 'opening_press_dice', hint: 'dice_manual_roll', active: true };
  }

  function renderRollButton() {
    const button = document.getElementById('roll-btn');
    if (!button) return;
    const retry = (roomSettingsPending && roomSettingsError || typeof retryDiceNow === 'function') && !spectatorMode;
    button.hidden = !retry && ((!manualRollMode() && !cubeRollChoiceRequired()) || spectatorMode);
    button.disabled = retry ? false : !canManualRoll();
    const label = button.querySelector('[data-roll-label]');
    if (label) label.textContent = tr(retry ? 'retry_settings' : isRolling ? 'roll_dice_busy'
      : state?.phase==='opening'&&window.NarduIndividualOpening?.uses(state)?'roll_own_die':'roll_dice');
  }

  function rollFromButton() {
    if (typeof retryDiceNow === 'function') { retryDiceNow(); return; }
    if (roomSettingsPending && roomSettingsError) { void loadRoomRollMode(); return; }
    if (!canManualRoll()) return;
    if (state.phase === 'opening'&&window.NarduIndividualOpening?.uses(state))void rollIndividualOpeningDie(playerColor);
    else if (state.phase === 'opening') void openingRoll();
    else void autoRoll();
  }

  async function animateIndividualOpeningDie(proof) {
    if(individualAnimatedIds.has(proof.request.id))return individualAnimationPromise;
    individualAnimatedIds.add(proof.request.id);
    const generation=botAnalysisStartupGeneration,startedAt=state.startedAt,serial=++individualAnimationSerial;
    individualAnimationPending=true;isRolling=true;
    individualAnimationPromise=(async()=>{
      try{
        // A presence update may deliver the first die of a rematch before the
        // ordinary board poll has refreshed this tab's cached game epoch.
        const policy=await window.NarduRooms.fairDicePolicy(remoteCode,{refresh:true});
        await window.NarduFairDice.verifyProof(proof,{publicKey:window.NARDU_ENV.fairDicePublicKey,
          context:{roomCode:remoteCode,gameId:policy.gameId,variant,label:'roll',color:proof.request.color}});
        if(generation!==botAnalysisStartupGeneration||startedAt!==state.startedAt)return;
        if (window.NarduRollTiming?.stage === 'openingVerify') window.NarduRollTiming.step('animation');
        NarduSound.dice();
        await NarduBoardEngine.animateDiceRoll({layer:document.getElementById('board-dice-layer'),faces:[proof.dice[0]],
          color:proof.request.color,token:proof.request.id,duration:380});
      }catch(error){if(generation===botAnalysisStartupGeneration)await handleFairDiceFailure(error);}
      finally{
        if(generation===botAnalysisStartupGeneration&&startedAt===state.startedAt&&serial===individualAnimationSerial){
          individualAnimationPending=false;isRolling=false;render();
          if(mode==='bot')persistRoomSnapshot();ensureAutoProgress(200);
        }
      }
    })();return individualAnimationPromise;
  }

  function newIndividualOpeningDie(next) {
    const helper=window.NarduIndividualOpening;
    if(!helper?.uses(next))return null;
    const list=helper.sources(next),last=list.findLast(p=>!individualAnimatedIds.has(p.request.id));
    for(const p of list)if(p!==last)individualAnimatedIds.add(p.request.id);
    return last||null;
  }

  async function adoptIndividualOpeningState(current) {
    if(!current?.state||!Number.isSafeInteger(current.version))throw new Error('Missing authoritative opening state');
    if(mode==='remote'){
      if(current.version>remoteVersion)applyRemoteState(current.state,current.version);
    }else{
      const last=newIndividualOpeningDie(current.state);
      state=restoreBotTelemetry(current.state,state);botAnalysisVersion=current.version;attachRuntimeStateFields(remoteCode);
      undoStack=[];
      if(last)void animateIndividualOpeningDie(last);else render();
    }
  }

  async function rollIndividualOpeningDie(color) {
    const helper=window.NarduIndividualOpening;
    if(!helper?.canRoll(state,color)||isRolling||individualRollIntent||botAnalysisRestorePending||roomSettingsPending
      ||fairDiceError||spectatorMode||waitingForLongBotExperience()||(mode==='remote'&&color!==playerColor))return;
    const intent={color,generation:botAnalysisStartupGeneration,startedAt:state.startedAt,code:remoteCode};
    const current=()=>intent.generation===botAnalysisStartupGeneration&&intent.startedAt===state.startedAt&&intent.code===remoteCode;
    individualRollIntent=intent;isRolling=true;render();let retry=false;
    try{
      const fair=await shaDiceRoll({label:'individual-opening',color});
      if(!current())return;
      if(!fair.proof)throw new Error('Individual online dice require a signed receipt');
      window.NarduRollTiming?.step('readOpening');
      const saved=await window.NarduRooms.getGameState(remoteCode);if(!current())return;
      if(!helper.sources(saved.state).some(p=>p.request.id===fair.proof.request.id))throw new Error('Opening die was not committed');
      window.NarduRollTiming?.step('openingVerify');
      await adoptIndividualOpeningState(saved);
      await animateIndividualOpeningDie(fair.proof);
      if (current()) window.NarduRollTiming?.finish(remoteCode);
    }catch(error){
      if(!current())return;
      if(error?.status===409){
        try{const saved=await window.NarduRooms.getGameState(remoteCode);if(current())await adoptIndividualOpeningState(saved);}catch{}
        retry=current()&&helper.canRoll(state,color);
      }else await handleFairDiceFailure(error);
    }finally{
      if(current()&&individualRollIntent===intent){
        fairDiceInFlight=false;
        if(!individualAnimationPending)isRolling=false;
        if(retry){
          const again=()=>{if(individualRollIntent!==intent||!current())return;
            if(isRolling||individualAnimationPending){schedule(again,150);return;}
            individualRollIntent=null;
            if(helper.canRoll(state,color))void rollIndividualOpeningDie(color);else{render();ensureAutoProgress(200);}
          };schedule(again,450);
        }else individualRollIntent=null;
        render();if(mode==='bot')persistRoomSnapshot();ensureAutoProgress(200);
      }
    }
  }

  function scheduleAutoRoll(ms = 200) {
    if (practiceMode && practiceGuidePaused()) return;
    if (cubeBusy || state?.cube?.pending || cubeRollChoiceRequired() || botAnalysisRestorePending || state.phase !== 'roll' || state.phase === 'over' || isRolling || autoRollTimer) return;
    if (mode === 'remote' && !isMyTurn()) return;
    if (roomSettingsPending || (manualRollMode() && (mode !== 'bot' || isMyTurn()))) return;
    autoRollTimer = schedule(() => {
      autoRollTimer = null;
      autoRoll();
    }, ms);
  }

  function scheduleOpeningRoll(ms = 200) {
    if (roomSettingsPending || manualRollMode()) return;
    if (botAnalysisRestorePending || waitingForLongBotExperience()
      || state.phase !== 'opening' || state.phase === 'over' || isRolling || autoRollTimer) return;
    if (mode === 'remote' && !isRemoteHost()) return;
    autoRollTimer = schedule(() => {
      autoRollTimer = null;
      openingRoll();
    }, ms);
  }

  function scheduleOpeningTurnRoll(ms = OPENING_RESULT_PAUSE_MS) {
    if (botAnalysisRestorePending || state.phase !== 'opening-result' || state.phase === 'over' || isRolling || autoRollTimer) return;
    if (mode === 'remote' && !isRemoteHost()) return;
    autoRollTimer = schedule(() => {
      autoRollTimer = null;
      startOpeningTurnRoll();
    }, ms);
  }

  function finishOpeningRollAnimation(error = null) {
    if (error) console.warn('Opening roll animation failed', error?.message || error);
    isRolling = false;
    render();
    if (mode === 'bot') persistRoomSnapshot();
    scheduleOpeningTurnRoll(OPENING_RESULT_PAUSE_MS);
  }

  function finishTurnRollAnimation(rollingTurn, error = null) {
    if (error) console.warn('Dice animation failed', error?.message || error);
    isRolling = false;
    render();
    // The complete local training ledger is deliberately written only after
    // the dice are visible. It remains available for reload/pagehide, but can
    // no longer consume the 1.5 second move-to-roll budget on mobile devices.
    if (mode === 'bot') persistRoomSnapshot();
    if (state.winner) { onGameOver(); return; }
    if (state.phase === 'roll') {
      scheduleAutoRoll(200);
      return;
    }
    if (state.turn === rollingTurn && mode === 'bot' && !isMyTurn()) {
      scheduleBotTurn();
    } else {
      maybeScheduleAutoEndTurn();
    }
  }

  function ensureAutoProgress(ms = 200) {
    if (roomSettingsPending || cubeBusy) return;
    if (state?.cube?.pending) { scheduleCubeBotResponse(); return; }
    if (typeof botPlannerError !== 'undefined' && botPlannerError) return;
    if (fairDiceError || remoteResignation) return;
    if (botAnalysisRestorePending || !state || state.phase === 'waiting' || state.phase === 'over' || state.winner) return;
    if (isRolling || isAnimating || isChainingMove) return;
    if (state.phase === 'opening') {
      if(window.NarduIndividualOpening?.uses(state)){
        const botColor=NarduGame.opponentOf(playerColor);
        if(mode==='bot'&&window.NarduIndividualOpening.canRoll(state,botColor)&&!autoRollTimer&&!individualRollIntent){
          autoRollTimer=schedule(()=>{autoRollTimer=null;void rollIndividualOpeningDie(botColor);},ms);
        }
        return;
      }
      scheduleOpeningRoll(ms);
      return;
    }
    if (state.phase === 'opening-result') {
      scheduleOpeningTurnRoll(ms);
      return;
    }
    if (state.phase === 'roll') {
      scheduleAutoRoll(ms);
      return;
    }
    if (state.phase === 'move') {
      if (mode === 'bot' && !isMyTurn()) {
        scheduleBotTurn(Math.max(120, ms));
        return;
      }
      maybeScheduleAutoEndTurn();
    }
  }

  async function openingRoll() {
    if(window.NarduIndividualOpening?.uses(state))return;
    if (roomSettingsPending || cubeBusy) return;
    if (typeof botPlannerError !== 'undefined' && botPlannerError) return;
    if (botAnalysisRestorePending || waitingForLongBotExperience() || state.phase !== 'opening' || isRolling) return;
    if (mode === 'remote' && !isRemoteHost()) return;
    const user = window.NarduApp?.getUser?.();
    const startedAt = state.startedAt;
    const generation = botAnalysisStartupGeneration;
    const rollingRoom = remoteCode;
    isRolling = true;
    try {
      NarduSound.prime();
      const fair = await shaDiceRoll({ label: 'opening', color: 'opening', noTie: true });
      if (generation !== botAnalysisStartupGeneration) return;
      if (fair.proof && (state.history?.some(item => item.fairDiceProof?.request?.id === fair.proof.request.id)
        || state.startedAt !== startedAt || state.phase !== 'opening')) {
        isRolling = false;
        render();
        ensureAutoProgress(800);
        return;
      }
      const whitePlayer = {
        id: 'white',
        name: playerColor === 'white' ? (user?.name || sideName('white')) : localizedName(opponentName),
        color: 'white',
        die: fair.values[0],
      };
      const darkPlayer = {
        id: 'dark',
        name: playerColor === 'dark' ? (user?.name || sideName('dark')) : localizedName(opponentName),
        color: 'dark',
        die: fair.values[1],
      };
      const opening = NarduGame.decideOpeningRoll(state, whitePlayer, darkPlayer);
      opening.sha256 = fair.hash;
      opening.sha256Input = fair.input;
      opening.rerolls = fair.rerolls;
      if (fair.proof) opening.fairDiceProof = fair.proof;
      const openingHistory = state.history?.find(item => item.opening);
      if (openingHistory) {
        if (window.NarduOpeningTurn?.usesOpeningDice(state)) openingHistory.openingMove = true;
        openingHistory.sha256 = fair.hash;
        openingHistory.sha256Input = fair.input;
        openingHistory.rerolls = fair.rerolls;
        if (fair.proof) openingHistory.fairDiceProof = fair.proof;
      }
      state.rollToken = `opening:${fair.hash.slice(0, 16)}:${opening.host.die}:${opening.guest.die}`;
      if (fair.proof) {
        window.NarduRollTiming?.step('commit');
        const saved = await publishRemoteState({ protectedRoll: true });
        if (generation !== botAnalysisStartupGeneration) return;
        if ((mode === 'bot' && !saved) || fairDiceError) throw new Error('Could not commit verified opening dice.');
      } else publishRemoteState();
      if (fair.proof) window.NarduRollTiming?.step('render');
      render({ diceTransition: Boolean(fair.proof) });

      const boardDiceLayer = document.getElementById('board-dice-layer');
      if (boardDiceLayer) boardDiceLayer.dataset.boardDiceCount = '2';
      const rollToken = state.rollToken;
      if (fair.proof) window.NarduRollTiming?.step('animation');
      NarduSound.dice();
      visualAnimationWithDeadline(() => Promise.all([
        NarduBoardEngine.animateOpeningRoll({
          layer: boardDiceLayer,
          opening,
          token: rollToken,
          duration: fair.proof?.protocol === 'system-csprng-v1' ? 380 : 800,
        }),
        trayRollAnimation(),
      ]), DICE_VISUAL_TIMEOUT_MS, 'Opening dice animation')
        .then(() => {
          if (generation !== botAnalysisStartupGeneration || state.rollToken !== rollToken) return;
          if (fair.proof) window.NarduRollTiming?.finish(rollingRoom);
          finishOpeningRollAnimation();
        })
        .catch(error => {
          if (generation !== botAnalysisStartupGeneration || state.rollToken !== rollToken) return;
          if (fair.proof) window.NarduRollTiming?.finish(rollingRoom, 'error');
          finishOpeningRollAnimation(error);
        });
    } catch (error) {
      if (generation !== botAnalysisStartupGeneration || state.startedAt !== startedAt || remoteCode !== rollingRoom) return;
      console.warn('Opening roll failed', error?.message || error);
      await handleFairDiceFailure(error);
      if (generation !== botAnalysisStartupGeneration || state.startedAt !== startedAt || remoteCode !== rollingRoom) return;
      isRolling = false;
      render();
      ensureAutoProgress(800);
    }
  }

  async function startOpeningTurnRoll() {
    if (typeof botPlannerError !== 'undefined' && botPlannerError) return;
    if (botAnalysisRestorePending || state.phase !== 'opening-result' || isRolling) return;
    if (mode === 'remote' && !isRemoteHost()) return;
    const generation = botAnalysisStartupGeneration;
    const startedAt = state.startedAt;
    const room = remoteCode;
    const started = window.NarduOpeningTurn.start(state, NarduGame);
    if (!started) return;
    const openingHash = state.openingRoll?.sha256 || '';
    const reuse = window.NarduOpeningTurn.usesOpeningDice(state);
    state.rollToken = `${reuse ? 'opening-turn' : 'opening-complete'}:${openingHash.slice(0, 16) || Date.now()}`;
    undoStack = [];
    isRolling = true;
    try {
      if (mode === 'remote' || mode === 'bot') {
        const saved = await publishRemoteState({ protectedRoll: true });
        if (generation !== botAnalysisStartupGeneration || state.startedAt !== startedAt || remoteCode !== room) return;
        if ((mode === 'bot' && state.openingRoll?.fairDiceProof && !saved) || fairDiceError) {
          throw new Error('Could not commit the opening turn.');
        }
      }
    } catch (error) {
      if (generation !== botAnalysisStartupGeneration || state.startedAt !== startedAt || remoteCode !== room) return;
      await handleFairDiceFailure(error);
    } finally {
      if (generation === botAnalysisStartupGeneration && state.startedAt === startedAt && remoteCode === room) {
        isRolling = false;
        render();
        if (mode === 'bot') persistRoomSnapshot();
        ensureAutoProgress(mode === 'bot' ? NEXT_ROLL_DELAY_MS : 200);
      }
    }
  }

  function canConfirmPracticeTurn() {
    return practiceMode && !practiceBearOff && state?.phase === 'move' && !state.winner && isMyTurn()
      && !isRolling && !isAnimating && !isChainingMove
      && (state.dice.length === 0 || !hasCurrentMoves());
  }

  function practiceGuidePaused() {
    return practiceGuideActive && (practiceHold || (practiceBearOff && state.dice.length === 0));
  }

  function resumePracticeGuide() {
    if (!practiceGuideActive || !practiceHold || practiceTurns !== 1 || state.winner) return false;
    practiceHold = false;
    render();
    ensureAutoProgress(NEXT_ROLL_DELAY_MS);
    return true;
  }

  function startPracticeBearOff() {
    if (!practiceGuidePaused() || practiceTurns !== 2 || state.winner
      || (practiceBearOff && state.off[playerColor] >= 2)) return false;

    const first = 1 + Math.floor(Math.random() * 6);
    const second = (first + Math.floor(Math.random() * 5)) % 6 + 1;
    const points = {};
    const place = (color, distance) => {
      const point = NarduGame.trackToPoint(color, 24 - distance, state);
      points[point] ||= { color, count: 0 };
      points[point].count += 1;
    };
    place('white', first);
    place('white', second);
    for (let i = 0; i < 15; i += 1) {
      if (i < 13) place('white', 1 + Math.floor(Math.random() * 6));
      place('dark', 1 + Math.floor(Math.random() * 6));
    }
    cancelActiveDrag();
    clearSelection();
    undoStack = [];
    state.points = points;
    state.off = { white: 0, dark: 0 };
    state.firstMoveDone = { white: true, dark: true };
    state.history = [];
    state.turn = playerColor;
    state.rollToken = `practice-bear-off:${first}:${second}:${Date.now()}`;
    NarduGame.applyRoll(state, [first, second]);
    practiceHold = false;
    practiceBearOff = true;
    render();
    return true;
  }

  function setPracticeGuideActive(active) {
    if (!practiceMode || practiceGuideActive === active) return;
    const wasPaused = practiceGuidePaused();
    practiceGuideActive = active;
    if (wasPaused && !active) {
      render();
      ensureAutoProgress(NEXT_ROLL_DELAY_MS);
    }
  }

  function getPracticeStatus() {
    if (!practiceMode || !state) return null;
    return {
      phase: state.phase, turn: state.turn, moveCount: state.turnMoves.length,
      confirmedTurns: practiceTurns, paused: practiceGuidePaused(), rollHash: practiceRollHash,
      bearOff: practiceBearOff, offCount: state.off[playerColor],
      selected: state.selected, hints: state.hints.slice(),
      canConfirm: canConfirmPracticeTurn(),
      canMove: state.phase === 'move' && isMyTurn() && !isAnimating && !isRolling && !isChainingMove,
    };
  }

  function renderPracticeControls() {
    const detail = getPracticeStatus();
    const confirm = document.getElementById('practice-confirm');
    if (confirm) {
      confirm.hidden = !detail.canConfirm;
      confirm.disabled = !detail.canConfirm;
    }
    window.dispatchEvent(new CustomEvent('nardu:practicechange', { detail }));
  }

  function confirmPracticeTurn() {
    if (!canConfirmPracticeTurn()) return;
    practiceTurns += 1;
    practiceHold = practiceGuideActive;
    endTurnUser();
  }

  async function autoRoll() {
    if (roomSettingsPending || spectatorMode || (mode === 'remote' && !isMyTurn())) return;
    if (typeof botPlannerError !== 'undefined' && botPlannerError) return;
    if (cubeBusy || state.cube?.pending || botAnalysisRestorePending || state.phase !== 'roll' || isRolling) return;
    if (mode === 'bot' && !isMyTurn()) {
      const action = window.NarduCube?.botAction(state, state.turn, NarduGame);
      if (action) { await actOnCube(action, state.turn); return; }
    }
    const rollingTurn = state.turn;
    const startedAt = state.startedAt;
    const generation = botAnalysisStartupGeneration;
    const rollingRoom = remoteCode;
    isRolling = true;
    try {
      NarduSound.prime();
      const fair = await shaDiceRoll({ label: 'turn-roll', color: rollingTurn });
      if (generation !== botAnalysisStartupGeneration) return;
      if (fair.proof && (state.history?.some(item => item.fairDiceProof?.request?.id === fair.proof.request.id)
        || state.startedAt !== startedAt || state.phase !== 'roll' || state.turn !== rollingTurn)) {
        isRolling = false;
        render();
        ensureAutoProgress(800);
        return;
      }
      const r = fair.roll;
      const openingMove = Boolean(state.openingRoll)
        && !state.history?.some(item => item.openingMove);
      undoStack = [];
      NarduGame.applyRoll(state, r);
      state.history.unshift({
        color: rollingTurn,
        roll: compactRollText(r),
        openingMove,
        sha256: fair.hash,
        sha256Input: fair.input,
        ...(fair.proof ? { fairDiceProof: fair.proof } : {}),
        at: new Date().toISOString(),
      });
      state.rollToken = `roll:${fair.hash.slice(0, 16)}:${compactRollText(r)}`;
      if (practiceMode && rollingTurn === playerColor) practiceRollHash ||= fair.hash;
      if (fair.proof) {
        window.NarduRollTiming?.step('commit');
        const saved = await publishRemoteState({ protectedRoll: true });
        if (generation !== botAnalysisStartupGeneration) return;
        if ((mode === 'bot' && !saved) || fairDiceError) throw new Error('Could not commit verified turn dice.');
      } else publishRemoteState();
      if (fair.proof) window.NarduRollTiming?.step('render');
      render({ diceTransition: Boolean(fair.proof) });
      const boardFaces = boardDiceFaces(r);
      const boardDiceLayer = document.getElementById('board-dice-layer');
      if (boardDiceLayer) boardDiceLayer.dataset.boardDiceCount = String(boardFaces.length);

      const rollToken = state.rollToken;
      if (fair.proof) window.NarduRollTiming?.step('animation');
      NarduSound.dice();
      visualAnimationWithDeadline(() => Promise.all([
        NarduBoardEngine.animateDiceRoll({
          layer: boardDiceLayer,
          faces: boardFaces,
          color: rollingTurn,
          token: rollToken,
          duration: fair.proof?.protocol === 'system-csprng-v1' ? 380 : undefined,
        }),
        trayRollAnimation(),
      ]), DICE_VISUAL_TIMEOUT_MS, 'Turn dice animation')
        .then(() => {
          if (generation !== botAnalysisStartupGeneration || state.rollToken !== rollToken) return;
          if (fair.proof) window.NarduRollTiming?.finish(rollingRoom);
          finishTurnRollAnimation(rollingTurn);
        })
        .catch(error => {
          if (generation !== botAnalysisStartupGeneration || state.rollToken !== rollToken) return;
          if (fair.proof) window.NarduRollTiming?.finish(rollingRoom, 'error');
          finishTurnRollAnimation(rollingTurn, error);
        });
    } catch (error) {
      if (generation !== botAnalysisStartupGeneration || state.startedAt !== startedAt || remoteCode !== rollingRoom) return;
      console.warn('Turn roll failed', error?.message || error);
      await handleFairDiceFailure(error);
      if (generation !== botAnalysisStartupGeneration || state.startedAt !== startedAt || remoteCode !== rollingRoom) return;
      isRolling = false;
      render();
      ensureAutoProgress(800);
    }
  }

  function endTurnUser() {
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoEndTimer = null;
    undoneRoll = null;
    undoStack = [];
    clearSelection();
    NarduGame.endTurn(state);
    if (mode === 'remote') publishRemoteState();
    afterTurn();
  }

  function afterTurn() {
    render();
    if (mode === 'bot' && state.matchClock && !state.winner) void publishBotAnalysisState({ force: true });
    if (mode !== 'bot') persistRoomSnapshot();
    if (state.winner) { onGameOver(); return; }
    ensureAutoProgress(mode === 'bot' ? NEXT_ROLL_DELAY_MS : 200);
  }

  /* ── point click — select source or apply move ── */
  function onPointClick(point) {
    if (isAnimating || isRolling || state.phase !== 'move' || !isMyTurn()) return;
    NarduSound.click();

    if (pending) {
      if (pending.from === point) {
        clearSelection();
        renderSelection();
        resumeForcedMove();
        return;
      }
      const action = moveActionForPoint(pending.from, point);
      if (action?.type === 'sequence') {
        const from = pending.from;
        pending = null;
        state.selected = null; state.hints = []; state.fullHints = [];
        doUserMoveSequence(from, action.dest.moves);
        return;
      }
      if (action?.type === 'single') {
        const from = pending.from;
        pending = null;
        state.selected = null; state.hints = []; state.fullHints = [];
        doUserMove(from, action.dest.die, action.dest);
        return;
      }
      if (showDiceUsageHint(pending.from, point)) return;
      pending = null;
      state.selected = null; state.hints = []; state.fullHints = [];
    }

    /* try selecting */
    if (NarduGame.pointColor(state, point) === state.turn) {
      const targets = selectableTargets(point);
      if (targets.dests.length || targets.fullDests.length) setSelection(point, targets);
      else if (showDiceUsageHint(point)) return;
    }
    renderSelection();
    resumeForcedMove();
  }

  // As in match review, different die orders may produce the same board.
  // Count hits separately: a checker can hit a blot and then move on.
  function moveOutcomeKey(sequence) {
    const delta = new Int8Array(27); // Bars are -1 and 25, off is 0.
    let hits = 0;
    for (const { from, to, hit } of sequence) {
      delta[from + 1]--;
      delta[to + 1]++;
      if (hit) hits |= 1 << to;
    }
    return delta.join(',') + ':' + hits;
  }

  function forcedFirstMove(sequences) {
    const first = sequences[0];
    if (!first?.length) return null;
    if (sequences.length === 1) return first[0];
    const outcome = moveOutcomeKey(first);
    for (let i = 1; i < sequences.length; i++) {
      if (moveOutcomeKey(sequences[i]) !== outcome) return null;
    }
    return first[0];
  }

  // Build just the UI choices and one hint example per source, then release
  // the (potentially large) list of complete sequences. Recompute even for
  // in-place rule changes, never for a different selection or clock tick.
  // NarduGame.applyMove still validates every step against the live state.
  function currentMovePreview() {
    const key = rulePositionKey(state);
    if (movePreview?.key === key) return movePreview;
    const byFrom = new Map();
    const sequences = NarduGame.bestMoveSequences(state, state.turn);
    for (const sequence of sequences) {
      const first = sequence[0];
      if (!first) continue;
      const { from, die, to, bearOff } = first;
      if (!byFrom.has(from)) {
        byFrom.set(from, { dests: [], fullDests: [], seen: new Set(), example: sequence });
      }
      const targets = byFrom.get(from);
      if (!targets.dests.some(move => move.die === die && move.to === to)) {
        targets.dests.push({ die, to, bearOff });
      }
      if (first.bearOff || sequence[1]?.from !== first.to) continue;
      const moves = [first];
      for (let i = 1; i < sequence.length && sequence[i].from === sequence[i - 1].to; i++) {
        moves.push(sequence[i]);
        addChainDestination(targets.fullDests, targets.seen, moves);
        if (sequence[i].bearOff || sequence[i].to === 0) break;
      }
    }
    movePreview = { key, byFrom, example: sequences[0], forcedMove: forcedFirstMove(sequences) };
    return movePreview;
  }

  function hasCurrentMoves() {
    return currentMovePreview().byFrom.size > 0;
  }

  function selectableTargets(from) {
    return currentMovePreview().byFrom.get(from) || { dests: [], fullDests: [] };
  }

  function setSelection(from, { dests, fullDests } = selectableTargets(from)) {
    pending = { from };
    state.selected = from;
    state.hints = [...new Set([...dests, ...fullDests].map(d => d.to).filter(to => to > 0))];
    state.fullHints = [...new Set(fullDests.map(d => d.to).filter(to => to > 0))];
  }

  function clearSelection() {
    pending = null;
    state.selected = null;
    state.hints = [];
    state.fullHints = [];
  }

  function renderBearTargets() {
    document.querySelectorAll('.bear-track').forEach(track => track.classList.remove('target', 'drag-over'));
    if (state.phase !== 'move' || state.selected === null || !isMyTurn()) return;
    const action = moveActionForPoint(state.selected, 0);
    if (!action) return;
    document.querySelector(`.bear-track.${state.turn}`)?.classList.add('target');
  }

  function renderBearButton() {
    const btn = document.getElementById('bear-btn');
    if (!btn) return;
    const canShow = state.phase === 'move'
      && isMyTurn()
      && !canConfirmTurn()
      && (state.turn === 'white' || state.turn === 'dark')
      && NarduGame.homeReady(state, state.turn);
    btn.hidden = !canShow;
    if (!canShow) {
      btn.disabled = true;
      btn.title = tr('bear_locked_title');
      return;
    }

    const action = selectedBearOffAction();
    const canBear = Boolean(action) && !isAnimating && !isRolling && !isChainingMove;
    btn.disabled = !canBear;
    btn.title = canBear
      ? tr('bear_can_title')
      : tr('bear_pick_title');
  }

  function selectedBearOffAction() {
    if (!pending || state.selected === null || pending.from !== state.selected) return null;
    if (NarduGame.pointColor(state, pending.from) !== state.turn) return null;
    const action = moveActionForPoint(pending.from, 0);
    return action ? { from: pending.from, ...action } : null;
  }

  function moveActionForPoint(from, point) {
    const { fullDests, dests } = selectableTargets(from);
    return preferredMoveAction(fullDests, dests, point);
  }

  function diceUsageAlternative(from, to) {
    if (variant !== 'long' || state.phase !== 'move' || state.dice.length < 2) return null;
    const preview = currentMovePreview();
    const targets = preview.byFrom.get(from);
    // When only one die can be played, the separate high-die rule may apply.
    if (!preview.example || preview.example.length < 2) return null;
    const matches = move => to === undefined || move.to === to;
    if (targets?.dests.some(matches)) return null;
    preview.nextMoves ??= NarduGame.legalNextMoves(state, state.turn);
    if (!preview.nextMoves.some(move => move.from === from && matches(move))) return null;
    return targets?.example || preview.example;
  }

  function showDiceUsageHint(from, to) {
    const example = diceUsageAlternative(from, to);
    if (!example) return false;
    if (pending?.from !== from) setSelection(from);
    pending.diceUsageHint = example;
    renderSelection();
    return true;
  }

  function preferredMoveAction(fullDestinations, destinations, point) {
    const single = destinations.find(destination => destination.to === point);
    if (point === 0 && single) return { type: 'single', dest: single };
    const sequence = fullDestinations.find(destination => destination.to === point);
    if (sequence) return { type: 'sequence', dest: sequence };
    if (single) return { type: 'single', dest: single };
    return null;
  }

  function addChainDestination(results, seen, moves) {
    const finalMove = moves[moves.length - 1];
    const to = finalMove.bearOff ? 0 : finalMove.to;
    const key = `${to}:${moves.map(move => move.die).join(':')}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({
      to,
      bearOff: finalMove.bearOff,
      moves: moves.map(move => ({ ...move })),
    });
  }

  function onBearTrackClick(color) {
    /* clicking the bear track confirms a bear-off when a destination of 0 is legal */
    if (!pending || state.turn !== color) return;
    const action = moveActionForPoint(pending.from, 0);
    if (!action) {
      showDiceUsageHint(pending.from, 0);
      return;
    }
    const from = pending.from;
    pending = null; state.selected = null; state.hints = []; state.fullHints = [];
    if (action.type === 'sequence') {
      doUserMoveSequence(from, action.dest.moves);
      return;
    }
    doUserMove(from, action.dest.die, action.dest);
  }

  function onBearButtonClick() {
    const action = selectedBearOffAction();
    if (!action) {
      renderBearButton();
      return;
    }
    const from = action.from;
    clearSelection();
    renderSelection();
    if (action.type === 'sequence') {
      doUserMoveSequence(from, action.dest.moves);
      return;
    }
    doUserMove(from, action.dest.die, action.dest);
  }

  /* ── drag and drop checker movement ───────── */
  function checkerDragTargets(point) {
    if (isAnimating || isRolling || state.phase !== 'move' || !isMyTurn()) return null;
    if (NarduGame.pointColor(state, point) !== state.turn) return null;
    const targets = selectableTargets(point);
    return targets.dests.length || targets.fullDests.length || diceUsageAlternative(point) ? targets : null;
  }

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    // Suppress the synthetic click following pointerup, never a new tap
    // on an empty destination or a bear-off tray within that time window.
    if (!dragState && e.isPrimary !== false) suppressClickUntil = 0;
    const pt = e.target.closest('[data-point]');
    const board = pt?.closest('.board');
    if (!pt || !board) return;
    const point = parseInt(pt.dataset.point, 10);
    if (Number.isNaN(point) || !checkerDragTargets(point)) return;
    const checker = pt.querySelector('.stack')?.lastElementChild;
    if (!checker) return;

    if (dragState) cleanupDrag();
    removeDragClones();
    e.preventDefault();
    try {
      board.setPointerCapture?.(e.pointerId);
    } catch (err) {}

    dragState = {
      pointerId: e.pointerId,
      captureEl: board,
      from: point,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      sourceClone: checker.cloneNode(true),
      sourceRect: checker.getBoundingClientRect(),
      clone: null,
      hiddenChecker: null,
      hoverEl: null,
    };
  }

  function onPointerMove(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const distance = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
    if (!dragState.active && distance < 7) return;
    if (!dragState.active) startCheckerDrag(e);
    if (!dragState?.active) return;
    e.preventDefault();
    moveDragClone(e.clientX, e.clientY);
    updateDragHover(e.clientX, e.clientY);
  }

  function startCheckerDrag(e) {
    // The server can update the board between pointerdown and the first move.
    const targets = checkerDragTargets(dragState.from);
    if (!targets) { cleanupDrag(); return; }
    dragState.active = true;
    suppressClickUntil = Date.now() + 400;
    setSelection(dragState.from, targets);
    renderSelection();
    removeDragClones();

    const freshChecker = document.querySelector(`[data-point="${dragState.from}"] .stack`)?.lastElementChild;
    const rect = freshChecker?.getBoundingClientRect() || dragState.sourceRect;
    if (freshChecker) {
      freshChecker.style.visibility = 'hidden';
      dragState.hiddenChecker = freshChecker;
    }

    const clone = dragState.sourceClone;
    clone.classList.add('board-drag-checker');
    Object.assign(clone.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: '0',
      zIndex: '10000',
      pointerEvents: 'none',
    });
    document.body.appendChild(clone);
    dragState.clone = clone;
    document.body.classList.add('checker-dragging');
    moveDragClone(e.clientX, e.clientY);
  }

  function moveDragClone(clientX, clientY) {
    if (!dragState?.clone) return;
    const width = dragState.clone.offsetWidth || dragState.sourceRect.width;
    const height = dragState.clone.offsetHeight || dragState.sourceRect.height;
    dragState.clone.style.transform = `translate3d(${clientX - width / 2}px, ${clientY - height / 2}px, 0) scale(1.06)`;
  }

  function updateDragHover(clientX, clientY) {
    if (!dragState) return;
    dragState.hoverEl?.classList.remove('drag-over');
    dragState.hoverEl = null;
    const drop = dropActionAt(dragState.from, clientX, clientY);
    if (!drop?.type) return;
    if (drop.point) {
      const el = document.querySelector(`[data-point="${drop.point}"]`);
      el?.classList.add('drag-over');
      dragState.hoverEl = el;
    } else if (drop?.bear) {
      const el = document.querySelector(`.bear-track.${drop.bear}`);
      el?.classList.add('drag-over');
      dragState.hoverEl = el;
    }
  }

  function onPointerUp(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    if (!dragState.active) {
      const from = dragState.from;
      cleanupDrag();
      suppressClickUntil = Date.now() + 180;
      e.preventDefault();
      onPointClick(from);
      return;
    }
    e.preventDefault();
    suppressClickUntil = Date.now() + 400;

    const from = dragState.from;
    const drop = dropActionAt(from, e.clientX, e.clientY);

    if (!drop?.type) {
      cleanupDrag();
      if (drop) showDiceUsageHint(from, drop.point ?? 0);
      return;
    }
    const dragClone = cleanupDrag({ restoreHidden: false, removeClone: false });
    clearSelection();
    if (drop.type === 'sequence') {
      doUserMoveSequence(from, drop.dest.moves, { movingChecker: dragClone });
      return;
    }
    doUserMove(from, drop.dest.die, drop.dest, { movingChecker: dragClone });
  }

  function onPointerCancel(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    cleanupDrag();
    resumeForcedMove();
  }

  function cleanupDrag({ restoreHidden = true, removeClone = true } = {}) {
    const clone = dragState?.clone || null;
    dragState?.hoverEl?.classList.remove('drag-over');
    if (restoreHidden && dragState?.hiddenChecker) dragState.hiddenChecker.style.visibility = '';
    try {
      if (dragState?.captureEl?.hasPointerCapture?.(dragState.pointerId)) {
        dragState.captureEl.releasePointerCapture(dragState.pointerId);
      }
    } catch (err) {}
    if (removeClone) {
      removeDragClones();
    } else {
      removeDragClones(clone);
    }
    document.body.classList.remove('checker-dragging');
    dragState = null;
    return clone;
  }

  function cancelActiveDrag() {
    if (dragState) cleanupDrag();
    else removeDragClones();
  }

  function releaseCommittedDragClone(clone) {
    if (!clone) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => clone.remove());
    });
  }

  function dropActionAt(from, clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const pt = el?.closest?.('[data-point]');
    if (pt && pt.closest('.board')) {
      const point = parseInt(pt.dataset.point, 10);
      if (!Number.isNaN(point)) {
        return { ...moveActionForPoint(from, point), point };
      }
    }

    const bear = el?.closest?.('.bear-track');
    if (bear) {
      const color = bear.classList.contains('white') ? 'white' : 'dark';
      if (color !== state.turn) return null;
      return { ...moveActionForPoint(from, 0), bear: color };
    }
    return null;
  }

  function doUserMove(from, die, dest, options = {}) {
    if (options.instant) {
      pushUndoSnapshot();
      const applied = NarduGame.applyMove(state, from, die, { autoEnd: false });
      if (!applied) {
        undoStack.pop();
        render();
        releaseCommittedDragClone(options.dragClone);
        return;
      }
      persistIntermediateMove();
      playMoveSound(dest);
      render();
      releaseCommittedDragClone(options.dragClone);
      if (state.winner) { onGameOver(); return; }
      maybeScheduleAutoEndTurn();
      return;
    }
    animateMove(from, NarduGame.moveTo(state.turn, from, die, state), () => {
      if (options.stillForced && !options.stillForced()) {
        ensureAutoProgress();
        return;
      }
      pushUndoSnapshot();
      const applied = NarduGame.applyMove(state, from, die, { autoEnd: false });
      if (!applied) {
        undoStack.pop();
        render();
        return;
      }
      persistIntermediateMove();
      playMoveSound(dest);
      render();
      if (state.winner) { onGameOver(); return; }
      maybeScheduleAutoEndTurn();
    }, { movingChecker: options.movingChecker });
  }

  function doUserMoveSequence(from, moves, options = {}) {
    const sequence = moves.map(move => ({ ...move }));
    const finalMove = sequence[sequence.length - 1];
    const finalTo = finalMove?.bearOff ? 0 : finalMove?.to;
    if (!sequence.length || finalTo === undefined) return;
    isChainingMove = true;

    if (options.instant) {
      let currentFrom = from;
      let appliedAll = true;

      for (const move of sequence) {
        if (state.phase !== 'move' || state.winner) {
          appliedAll = false;
          break;
        }
        pushUndoSnapshot();
        const applied = NarduGame.applyMove(state, currentFrom, move.die, { autoEnd: false });
        if (!applied) {
          undoStack.pop();
          appliedAll = false;
          break;
        }
        currentFrom = move.bearOff ? 0 : move.to;
      }

      if (appliedAll) {
        persistIntermediateMove();
        playMoveSound(finalMove);
      }
      render();
      releaseCommittedDragClone(options.dragClone);
      isChainingMove = false;
      if (!appliedAll || state.winner) {
        if (state.winner) onGameOver();
        return;
      }
      afterUserSequence();
      return;
    }

    if (options.movingChecker) {
      animateMove(from, finalTo, () => {
        let currentFrom = from;
        let appliedAll = true;

        for (const move of sequence) {
          if (state.phase !== 'move' || state.winner) {
            appliedAll = false;
            break;
          }
          pushUndoSnapshot();
          const applied = NarduGame.applyMove(state, currentFrom, move.die, { autoEnd: false });
          if (!applied) {
            undoStack.pop();
            appliedAll = false;
            break;
          }
          currentFrom = move.bearOff ? 0 : move.to;
        }

        if (appliedAll) {
          persistIntermediateMove();
          playMoveSound(finalMove);
        }
        render();
        isChainingMove = false;
        if (!appliedAll || state.winner) {
          if (state.winner) onGameOver();
          return;
        }
        afterUserSequence();
      }, { movingChecker: options.movingChecker });
      return;
    }

    let index = 0;
    let currentFrom = from;

    function finishSequence(appliedAll) {
      render();
      isChainingMove = false;
      if (!appliedAll || state.winner) {
        if (state.winner) onGameOver();
        return;
      }
      persistIntermediateMove();
      playMoveSound(finalMove);
      afterUserSequence();
    }

    function stepSequence() {
      if (index >= sequence.length) {
        finishSequence(true);
        return;
      }
      if (state.phase !== 'move' || state.winner || state.cube?.pending) {
        finishSequence(false);
        return;
      }
      const move = sequence[index++];
      const to = move.bearOff ? 0 : move.to;
      animateMove(currentFrom, to, () => {
        pushUndoSnapshot();
        const applied = NarduGame.applyMove(state, currentFrom, move.die, { autoEnd: false });
        if (!applied) {
          undoStack.pop();
          finishSequence(false);
          return;
        }
        currentFrom = move.bearOff ? 0 : move.to;
        render();
        if (state.winner) {
          finishSequence(true);
          return;
        }
        schedule(stepSequence, 60);
      }, { movingChecker: index === 1 ? options.movingChecker : null });
    }

    stepSequence();
  }

  function afterUserSequence() {
    render();
    if (state.winner) { onGameOver(); return; }
    maybeScheduleAutoEndTurn();
  }

  // The choice is private. A peer can only pass a completely blocked roll,
  // never finish someone else's checker moves while they are reviewing them.
  function turnCompletion(includeForced = false) {
    if (practiceMode || spectatorMode || state?.phase !== 'move' || state.winner
      || isRolling || isAnimating || isChainingMove || cubeBusy || state.cube?.pending
      || roomSettingsPending || remoteResignation || fairDiceError) return null;
    const own = isMyTurn();
    const moved = state.turnMoves?.length > 0;
    if (!own && (mode !== 'remote' || state.turn === playerColor || moved)) return null;
    if (state.dice.length > 0 && hasCurrentMoves()) {
      if (!includeForced || !own || pending || dragState) return null;
      if (undoneRoll && undoneRoll.startedAt === state.startedAt
        && undoneRoll.turn === state.turn && undoneRoll.token === state.rollToken) return null;
      return currentMovePreview().forcedMove ? 'forced' : null;
    }
    if (!own) return 'pass';
    if (!moved && state.dice.length > 0) return 'blocked';
    return moved && turnConfirmation ? 'confirm' : 'auto';
  }

  function canConfirmTurn() {
    return turnConfirmation && turnCompletion() === 'confirm';
  }

  function confirmTurn() {
    if (!canConfirmTurn()) return;
    NarduSound.click();
    endTurnUser();
  }

  function changeTurnConfirmation(enabled) {
    if (practiceMode || spectatorMode || enabled === turnConfirmation) return;
    turnConfirmation = enabled;
    const preference = document.getElementById('turn-confirmation');
    if (preference) preference.checked = enabled;
    if (!state?.turnMoves?.length || !isMyTurn() || !turnCompletion()) return;
    // A player can opt in during the short automatic undo window, or switch
    // back to the normal timer while the confirmation button is visible.
    render();
    maybeScheduleAutoEndTurn();
  }

  // A tap or a long press can outlast the initial pause before an auto-move.
  function resumeForcedMove() {
    if (!autoEndTimer && !pending && turnCompletion(true) === 'forced') maybeScheduleAutoEndTurn();
  }

  function maybeScheduleAutoEndTurn() {
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoEndTimer = null;
    const action = turnCompletion(true);
    if (!action || action === 'confirm') return;
    if (action === 'forced') {
      const source = state;
      const token = state.rollToken;
      const preview = currentMovePreview();
      // Recheck both before and after the animation. A remote update can
      // replace the board while the checker is in flight.
      const stillForced = () => state === source && state.rollToken === token
        && turnCompletion(true) === 'forced' && currentMovePreview() === preview;
      autoEndTimer = schedule(() => {
        autoEndTimer = null;
        if (!stillForced()) return;
        const move = preview.forcedMove;
        doUserMove(move.from, move.die, move, { stillForced });
      }, FORCED_MOVE_PAUSE_MS);
      return;
    }

    const notice = action === 'blocked' && document.getElementById('no-moves-notice');
    if (notice) {
      notice.textContent = tr('blocked_roll');
      notice.hidden = false;
    }
    const delay = action === 'pass' ? 1800 : action === 'blocked' ? NO_MOVES_NOTICE_MS
      : mode === 'bot' ? PLAYER_AUTO_END_UNDO_MS : 1200;
    const undoStart = globalThis.NarduRollTiming?.now();
    autoEndTimer = schedule(() => {
      autoEndTimer = null;
      if (notice) notice.hidden = true;
      if (turnCompletion() !== action) return;
      globalThis.NarduRollTiming?.record(remoteCode, 'wait.endTurn', undoStart);
      endTurnUser();
    }, delay);
  }

  function pushUndoSnapshot() {
    undoStack.push(cloneStateForUndo(state));
  }

  function cloneStateForUndo(source) {
    return JSON.parse(JSON.stringify({
      ...source,
      // Undo changes only this roll's board and journal. The previous Hard
      // turns' search archive can be large and belongs to the live game.
      analysis: mode === 'bot' && variant === 'long' && botDifficulty === 'hard' ? undefined : source.analysis,
      selected: null,
      hints: [],
      fullHints: [],
    }));
  }

  // A reload must not make an already accepted checker move irrevocable. Only
  // authoritative server restores call this helper; never trust saved local
  // undo stacks or replay rolls. Reverse at most this roll's four moves, then
  // verify them forwards with the actual rules before exposing any snapshot.
  function restoreCurrentTurnUndo(source) {
    try {
      const color = source?.turn;
      const moves = source?.turnMoves;
      if (!source || source.phase !== 'move' || source.winner
        || !['white', 'dark'].includes(color) || !['long', 'short'].includes(source.variant)
        || !Array.isArray(moves) || moves.length < 1 || moves.length > 4
        || !Array.isArray(source.history) || source.history.length <= moves.length) return [];
      const isDie = value => Number.isInteger(value) && value >= 1 && value <= 6;
      const rolled = source.rolled;
      if (!Array.isArray(rolled) || !rolled.every(isDie)
        || !(rolled.length === 2 && rolled[0] !== rolled[1]
          || rolled.length === 4 && rolled.every(die => die === rolled[0]))
        || !Array.isArray(source.dice) || !source.dice.every(isDie)) return [];
      const roll = source.history[moves.length];
      const opening = window.NarduOpeningTurn?.isOpeningTurn(source) && roll?.opening === true
        && roll.openingMove === true && roll.winnerColor === color
        && roll.host === rolled[0] && roll.guest === rolled[1];
      if (!roll || (!opening && (roll.color !== color || roll.roll !== compactRollText(rolled) || roll.opening))
        || roll.from !== undefined || roll.to !== undefined || roll.die !== undefined
        || roll.resign || roll.leave || roll.networkLoss || roll.timeout) return [];
      if (roll.fairDiceProof && JSON.stringify(roll.fairDiceProof.dice) !== JSON.stringify(rolled.slice(0, 2))) return [];
      const opponent = NarduGame.opponentOf(color);
      const currentEvents = source.history.slice(0, moves.length).reverse();
      const remaining = rolled.slice();
      for (let index = 0; index < moves.length; index += 1) {
        const move = moves[index];
        const event = currentEvents[index];
        if (!move || !event || move.color !== color || event.color !== color
          || !Number.isInteger(move.from) || !Number.isInteger(move.to) || !isDie(move.die)
          || typeof move.bearOff !== 'boolean'
          || (move.bearOff ? move.to !== 0 : move.to < 1 || move.to > 24)
          || !(move.from >= 1 && move.from <= 24
            || source.variant === 'short' && move.from === NarduGame.barPoint(color))
          || event.from !== move.from || event.die !== move.die
          || (move.bearOff ? event.to !== 'снято' : event.to !== move.to)
          || typeof event.hit !== 'boolean' || event.hitColor !== (event.hit ? opponent : null)
          || event.hit && (source.variant !== 'short' || move.bearOff)
          || event.roll !== undefined || event.opening || event.resign || event.leave
          || event.networkLoss || event.timeout || event.fairDiceProof) return [];
        const dieIndex = remaining.indexOf(move.die);
        if (dieIndex < 0) return [];
        remaining.splice(dieIndex, 1);
      }
      if (JSON.stringify(remaining) !== JSON.stringify(source.dice)) return [];

      const fields = ['variant', 'points', 'bar', 'off', 'score', 'dice', 'rolled',
        'turn', 'phase', 'winner', 'resultType', 'firstMoveDone', 'headPlayedThisTurn', 'turnMoves'];
      const core = value => JSON.parse(JSON.stringify(Object.fromEntries(fields.map(key => [key, value[key]]))));
      const validPosition = value => {
        const totals = { white: 0, dark: 0 };
        for (const field of ['bar', 'off', 'score']) {
          for (const side of ['white', 'dark']) {
            const count = value[field]?.[side];
            if (!Number.isInteger(count) || count < 0 || count > (field === 'score' ? 1000000 : 15)) return false;
            if (field !== 'score') totals[side] += count;
          }
        }
        if (value.variant === 'long' && (value.bar.white || value.bar.dark)) return false;
        for (const [point, stack] of Object.entries(value.points || {})) {
          if (!/^(?:[1-9]|1[0-9]|2[0-4])$/.test(point) || !stack
            || !['white', 'dark'].includes(stack.color) || !Number.isInteger(stack.count)
            || stack.count < 1 || stack.count > 15) return false;
          totals[stack.color] += stack.count;
        }
        return totals.white === 15 && totals.dark === 15
          && ['firstMoveDone', 'headPlayedThisTurn'].every(field =>
            ['white', 'dark'].every(side => typeof value[field]?.[side] === 'boolean'));
      };
      const probe = core(source);
      if (!validPosition(probe)) return [];
      for (let index = moves.length - 1; index >= 0; index -= 1) {
        const move = moves[index];
        const event = currentEvents[index];
        if (move.bearOff) {
          if (probe.off[color] < 1) return [];
          probe.off[color] -= 1;
          probe.score[color] -= 24 - NarduGame.pathPos(color, move.from, probe);
        } else {
          const target = probe.points[move.to];
          if (target?.color !== color || target.count < 1) return [];
          target.count -= 1;
          if (!target.count) delete probe.points[move.to];
          if (event.hit) {
            if (probe.points[move.to] || probe.bar[opponent] < 1) return [];
            probe.points[move.to] = { color: opponent, count: 1 };
            probe.bar[opponent] -= 1;
          }
          probe.score[color] -= move.die;
        }
        if (source.variant === 'short' && move.from === NarduGame.barPoint(color)) probe.bar[color] += 1;
        else {
          const from = probe.points[move.from];
          if (from && from.color !== color) return [];
          if (!from) probe.points[move.from] = { color, count: 0 };
          probe.points[move.from].count += 1;
        }
      }
      probe.dice = rolled.slice();
      probe.turnMoves = [];
      probe.headPlayedThisTurn = { white: false, dark: false };
      // Private evidence/history is copied into snapshots, not rules search.
      probe.history = [];
      if (!validPosition(probe)) return [];
      const snapshots = [];
      for (let index = 0; index < moves.length; index += 1) {
        snapshots.push(cloneStateForUndo({
          ...source, ...core(probe), turnMoves: moves.slice(0, index),
          history: source.history.slice(moves.length - index),
        }));
        const move = moves[index];
        if (!NarduGame.applyMove(probe, move.from, move.die, { autoEnd: false }) || probe.winner) return [];
        const generated = probe.history[0];
        const accepted = currentEvents[index];
        if (['color', 'from', 'to', 'die', 'hit', 'hitColor'].some(key => generated[key] !== accepted[key])) return [];
        const actualMove = probe.turnMoves[index];
        if (['color', 'from', 'to', 'die', 'bearOff'].some(key => actualMove[key] !== move[key])) return [];
        probe.history = [];
      }
      // JSONB may reorder any nested object (including counters/head flags).
      const stable = value => Array.isArray(value) ? value.map(stable)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
      const canonical = value => JSON.stringify(stable({
        ...core(value),
        turnMoves: value.turnMoves.map(move => Object.fromEntries(['color', 'from', 'to', 'die', 'bearOff'].map(key => [key, move[key]]))),
      }));
      return canonical(probe) === canonical(source) ? snapshots : [];
    } catch {
      return []; // Incomplete or contradictory evidence must not enable undo.
    }
  }

  function undoLastMove() {
    if (practiceMode && practiceGuidePaused()) return;
    if (isAnimating || isRolling || state.phase !== 'move' || !isMyTurn() || undoStack.length === 0) return;
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoEndTimer = null;
    syncTurnClock();
    const currentTurnClock = normalizedTurnClock(state.turnClock);
    const currentMatchClock = state.matchClock;
    const previous = undoStack.pop();
    if (mode === 'bot' && variant === 'long' && botDifficulty === 'hard') previous.analysis = state.analysis;
    state = previous;
    undoneRoll = { startedAt: state.startedAt, turn: state.turn, token: state.rollToken };
    state.turnClock = currentTurnClock;
    if (currentMatchClock) state.matchClock = currentMatchClock;
    clearSelection();
    NarduSound.click();
    render();
    persistIntermediateMove();
  }

  function resigningColor() {
    return mode === 'hotseat' ? state.cube?.pending?.to || state.turn || playerColor : playerColor;
  }

  function resignationKey() {
    const loser = resigningColor();
    return [state.startedAt, loser, state.matchScore.white, state.matchScore.dark, state.cube?.value,
      state.cube?.pending?.by, window.NarduCube.resignationType(state, loser, NarduGame)].join('/');
  }

  function requestResignation() {
    if (!(state?.matchScore?.target > 0) || practiceMode) return resignGame();
    const dialog = document.getElementById('match-resign');
    if (!dialog || document.getElementById('resign-btn')?.disabled || spectatorMode) return;
    document.querySelector('.room-menu')?.removeAttribute('open');
    const loser = resigningColor();
    const resultType = window.NarduCube.resignationType(state, loser, NarduGame);
    const preview = { ...state, winner: NarduGame.opponentOf(loser), resultType,
      history: [{ resign: true, gameResign: true }], matchScore: { ...state.matchScore } };
    window.NarduCube.recordScore(preview);
    resignationChoice = { key: resignationKey(), resultType };
    for (const id of ['title', 'game', 'match', 'cancel', 'ends']) {
      document.getElementById('resign-' + id).textContent = tr('resign_' + id);
    }
    const score = preview.matchScore;
    document.getElementById('resign-score').textContent = [
      resultTypeLabel(resultType), tr('resign_score', score),
    ].filter(Boolean).join(' · ');
    document.getElementById('resign-ends').hidden = !window.NarduCube.matchFinished(preview);
    dialog.showModal();
    renderResign();
  }

  function confirmResignation(scope) {
    const dialog = document.getElementById('match-resign');
    if (!dialog?.open || isAnimating || isRolling || isChainingMove) return;
    dialog.close();
    if (resignationChoice?.key !== resignationKey()) return;
    return resignGame(scope);
  }

  function resignGame(scope = 'game') {
    if (spectatorMode || botAnalysisRestorePending || !state || state.phase === 'waiting'
      || state.phase === 'over' || state.winner || isAnimating || isRolling || isChainingMove) return;
    if (mode === 'remote' && window.NarduRooms?.fairDicePolicy) return resignRemoteGame(scope);
    resignFromLocalState(scope);
  }

  async function resignRemoteGame(scope) {
    if (remoteResignation) return;
    const request = { code: remoteCode, startedAt: state.startedAt, color: playerColor,
      scope, resultType: resignationChoice?.resultType, stake: state.cube?.value };
    const currentGame = () => remoteResignation === request && mode === 'remote'
      && remoteCode === request.code && state?.startedAt === request.startedAt;
    remoteResignation = request;
    remoteResignationFailed = false;
    if (autoRollTimer) clearTimeout(autoRollTimer);
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoRollTimer = null;
    autoEndTimer = null;
    render();
    try {
      const policy = await promiseWithTimeout(window.NarduRooms.fairDicePolicy(request.code), 12000, 'Room policy timed out');
      if (!currentGame() || state.winner) return;
      if (!policy?.required) {
        resignFromLocalState(scope);
        return;
      }
      await publishProtectedResignation(request, currentGame);
    } catch (error) {
      if (currentGame() && !state.winner) {
        remoteResignationFailed = true;
        console.warn('Could not resign the online game', error?.code || error?.message || error);
      }
    } finally {
      if (remoteResignation === request) {
        remoteResignation = null;
        render();
        ensureAutoProgress();
      }
    }
  }

  async function publishProtectedResignation(request, currentGame) {
    const rooms = window.NarduRooms;
    const read = async () => {
      const controller = new AbortController();
      try {
        return await promiseWithTimeout(
          rooms.getGameState(request.code, { signal: controller.signal }), 6500, 'Resignation board read timed out',
        );
      } finally {
        controller.abort();
      }
    };
    const showTerminal = current => {
      const terminal = current?.state;
      if (!currentGame() || terminal?.roomCode !== request.code || terminal.startedAt !== request.startedAt
        || terminal.phase !== 'over' || !terminal.winner || !Number.isSafeInteger(current.version)) return false;
      receiveRemoteState(terminal, current.version);
      return true;
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await read();
      if (!currentGame() || state.winner) return;
      if (showTerminal(current)) return;
      const board = current?.state;
      if (board?.roomCode !== request.code || board.startedAt !== request.startedAt
        || board.winner || !Number.isSafeInteger(current.version)) throw new Error('Active game changed');
      const winner = NarduGame.opponentOf(request.color);
      const finishedAt = Date.now();
      const details = resignationDetails(board, request.color, request.scope);
      if (details.event.gameResign && (details.resultType !== request.resultType || board.cube?.value !== request.stake)) {
        throw new Error('Resignation cost changed');
      }
      // Preserve the proved history and exact board; the state write uses its server version.
      const finalState = {
        ...board, dice: [], rolled: [], winner, resultType: details.resultType, phase: 'over', finishedAt,
        history: [{ resign: true, ...details.event, color: request.color, winnerColor: winner, at: new Date(finishedAt).toISOString() },
          ...board.history],
      };
      if (board.cube) finalState.cube = { ...board.cube, pending: null };
      if (board.matchScore) finalState.matchScore = { ...board.matchScore };
      if (board.matchScore?.target > 0) window.NarduCube?.recordScore?.(finalState);
      try {
        const saved = await rooms.putGameState(request.code, finalState, current.version);
        if (showTerminal(saved)) return;
      } catch (error) {
        // A conflict or an uncertain response can mean this same game already finished.
        if (showTerminal(await read())) return;
        if (attempt === 0 && Number(error?.status) === 409) continue;
        throw error;
      }
      if (showTerminal(await read())) return;
      if (!currentGame() || state.winner) return;
      throw new Error('Resignation was not confirmed');
    }
  }

  function resignationDetails(board, loser, scope) {
    if (!scope || !(board.matchScore?.target > 0) || !window.NarduCube) return { event: {}, resultType: null };
    if (scope === 'match') return { event: { matchResign: true }, resultType: null };
    return { event: { gameResign: true }, resultType: window.NarduCube.resignationType(board, loser, NarduGame) };
  }

  function resignFromLocalState(scope) {
    if (autoRollTimer) clearTimeout(autoRollTimer);
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoRollTimer = null;
    autoEndTimer = null;

    const loser = resigningColor();
    const details = resignationDetails(state, loser, practiceMode ? null : scope);
    const winner = NarduGame.opponentOf(loser);
    syncTurnClock();
    clearSelection();
    undoStack = [];
    state.dice = [];
    state.rolled = [];
    state.winner = winner;
    state.resultType = details.resultType;
    state.phase = 'over';
    if (state.cube) state.cube.pending = null;
    state.finishedAt ||= Date.now();
    state.history.unshift({
      resign: true,
      ...details.event,
      color: loser,
      winnerColor: winner,
      at: new Date().toISOString(),
    });
    render();
    onGameOver();
  }

  function finishGameByPlayerLeave(loser) {
    if (!state || state.phase === 'waiting' || state.phase === 'over' || state.winner) return false;

    if (autoRollTimer) clearTimeout(autoRollTimer);
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoRollTimer = null;
    autoEndTimer = null;

    const winner = NarduGame.opponentOf(loser);
    syncTurnClock();
    clearSelection();
    undoStack = [];
    state.dice = [];
    state.rolled = [];
    state.winner = winner;
    state.resultType = null;
    state.phase = 'over';
    if (state.cube) state.cube.pending = null;
    state.finishedAt ||= Date.now();
    state.history.unshift({
      leave: true,
      ...(state.matchScore?.target > 0 ? { matchForfeit: true } : {}),
      color: loser,
      winnerColor: winner,
      at: new Date().toISOString(),
    });
    return true;
  }

  async function concedeRemoteGameByLobbyExit() {
    if (mode !== 'remote' || !state || state.phase === 'waiting' || state.phase === 'over' || state.winner) return false;
    const changed = finishGameByPlayerLeave(playerColor);
    if (!changed) return false;
    render();
    return ensureRemoteFinalStatePublished();
  }

  /* ── bot ─────────────────────────────────── */
  function pauseNeuralBot(error) {
    botPlannerError = error?.code === 'NEURAL_MODEL_VERSION_CHANGED'
      ? (lang() === 'en'
        ? 'The neural bot version was updated. Finish the old room and create a new one.'
        : 'Версия нейробота обновлена. Завершите старую комнату и создайте новую.')
      : (lang() === 'en'
        ? 'Neural bot unavailable. Refresh the page. The game is paused without replacing the bot.'
        : 'Нейробот недоступен. Обновите страницу. Игра приостановлена без замены бота.');
    if (variant !== 'long' || state?.variant !== 'long') {
      botPlannerError = lang() === 'en'
        ? 'The neural bot supports long backgammon only. Return to the lobby.'
        : 'Бот-нейро доступен только в длинных нардах. Вернитесь в лобби.';
    }
    console.warn('Neural bot paused', error?.message || error);
    const decision = activeNeuralDecision();
    if (decision) decision.execution.error = String(error?.message || error || 'planner-failed').slice(0, 240);
    if (autoRollTimer) clearTimeout(autoRollTimer);
    if (autoEndTimer) clearTimeout(autoEndTimer);
    autoRollTimer = null;
    autoEndTimer = null;
  }

  function validateNeuralBotAvailability() {
    if (mode !== 'bot' || botDifficulty !== 'hard-neuro') return true;
    try {
      if (variant !== 'long' || state?.variant !== 'long') throw new Error('Unsupported short-neuro room');
      if (!window.NarduNeuralBot?.getModelMetadata) throw new Error('Neural model assets missing');
      if (window.NarduLongBotEngine?.version !== 'long-analytic-v35'
        || (window.NarduLongBotEngine?.policyImplementationId
          !== NEURAL_TEACHER_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_RUNTIME_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_TACTICAL_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_PREVIOUS_JSYS_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_COMPLETE_JSYS_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_PREVIOUS_LIVE_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_PREVIOUS_CAUSAL_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_CURRENT_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_START_ZONE_ANALYSIS_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_SEPARATED_RACE_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_OPENING_SUPPORT_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_FIRST_ENTRY_FENCE_DEFENSE_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_CONTACT_FENCE_DEFENSE_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_QUARTER_GEOMETRY_POLICY_IMPLEMENTATION_ID
          && window.NarduLongBotEngine?.policyImplementationId
            !== NEURAL_TEACHER_ADAPTIVE_COUNTERPLAY_POLICY_IMPLEMENTATION_ID)
        || typeof window.NarduStrongBot?.plan !== 'function') {
        throw new Error('Verified long-analytic-v35 teacher assets missing');
      }
      state.analysis ||= {};
      const current = window.NarduNeuralBot.getModelMetadata();
      const saved = state.analysis.neuralModel;
      if (saved !== null && saved !== undefined
        && (typeof saved !== 'object' || Array.isArray(saved)
          || saved.id !== current.id
          || saved.modelFingerprint !== current.modelFingerprint)) {
        const error = new Error('A started neural room belongs to a different frozen model');
        error.code = 'NEURAL_MODEL_VERSION_CHANGED';
        throw error;
      }
      state.analysis.neuralModel = { ...current };
      state.analysis.neuralExecutionPolicy = NEURAL_TEACHER_GUARD_SCHEMA;
      state.analysis.neuralTeacherPolicyImplementationId = NEURAL_TEACHER_POLICY_IMPLEMENTATION_ID;
      state.analysis.neuralTeacherRuntimePolicyImplementationId = window.NarduLongBotEngine.policyImplementationId;
      botPlannerError = '';
      return true;
    } catch (error) {
      pauseNeuralBot(error);
      return false;
    }
  }

  function activeNeuralDecision() {
    if (botDifficulty !== 'hard-neuro') return null;
    return state?.analysis?.neuralDecisions?.find(item => item.id === activeNeuralDecisionId) || null;
  }

  function rulePositionKey(source) {
    return JSON.stringify({
      variant: source.variant, points: source.points, bar: source.bar, off: source.off,
      phase: source.phase, turn: source.turn, winner: source.winner, dice: source.dice,
      rolled: source.rolled, firstMoveDone: source.firstMoveDone,
      headPlayedThisTurn: source.headPlayedThisTurn,
      turnMoves: source.turnMoves,
    });
  }

  function botRuleState(source) {
    return JSON.parse(rulePositionKey(source));
  }

  function rememberNeuralDecision(planned, diagnostics) {
    state.analysis ||= {};
    const before = botRuleState(state);
    const rows = Array.isArray(state.analysis.neuralDecisions) ? state.analysis.neuralDecisions : [];
    activeNeuralDecisionId = `nn-${state.startedAt}-${++neuralDecisionSerial}-${Date.now()}`;
    rows.push({ schema: 'nardu-neural-decision-v1', id: activeNeuralDecisionId,
      at: new Date().toISOString(), diagnostics: { ...diagnostics }, before,
      selected: planned.map(move => ({ from: move.from, die: move.die })),
      execution: { complete: false, executedMoves: [] },
    });
    state.analysis.neuralDecisions = rows.slice(-BOT_MEMORY_MAX_DECISIONS);
    state.analysis.neuralModel = { ...window.NarduNeuralBot.getModelMetadata() };
  }

  function recordNeuralExecution(move, to) {
    const decision = activeNeuralDecision();
    if (!decision) return;
    if (move) decision.execution.executedMoves.push({ from: move.from, die: move.die, to, bearOff: to === 0 });
    else {
      decision.execution.complete = true;
      decision.execution.completedAt = new Date().toISOString();
      decision.execution.after = JSON.parse(JSON.stringify({ points: state.points, bar: state.bar,
        off: state.off, turn: state.turn, phase: state.phase, winner: state.winner,
        dice: state.dice, rolled: state.rolled, firstMoveDone: state.firstMoveDone,
        headPlayedThisTurn: state.headPlayedThisTurn, turnMoves: state.turnMoves }));
    }
  }

  function botDecisionPositionId(source = state) {
    const color = source?.turn || '';
    const points = Object.entries(source?.points || {})
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([point, stack]) => `${point}:${String(stack?.color || '')[0] || '-'}${Number(stack?.count) || 0}`)
      .join(',');
    const fingerprintSource = `${color}|${(source?.dice || []).join(',')}|${points}|${source?.off?.white || 0}:${source?.off?.dark || 0}`;
    let hash = 2166136261;
    for (let index = 0; index < fingerprintSource.length; index += 1) {
      hash ^= fingerprintSource.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `lb4-${(hash >>> 0).toString(16).padStart(8, '0')}`;
  }

  function fallbackDecisionMoves(source, planned) {
    const preview = JSON.parse(JSON.stringify(source));
    return (Array.isArray(planned) ? planned : []).map(move => {
      const from = Number(move?.from);
      const die = Number(move?.die);
      const to = Number(NarduGame.moveTo(preview.turn, from, die, preview)) || 0;
      const recorded = { from, to, die, bearOff: to === 0 };
      NarduGame.applyMove(preview, from, die, { autoEnd: false });
      return recorded;
    });
  }

  function createFallbackBotDecision(source, planned, reason) {
    if (
      mode !== 'bot'
      || botDifficulty !== 'hard'
      || variant !== 'long'
      || !source
      || !Array.isArray(planned)
      || !planned.length
    ) return null;
    const positionId = botDecisionPositionId(source);
    fallbackBotDecisionSerial += 1;
    return {
      id: `${positionId}-controller-fallback-${Date.now().toString(36)}-${String(fallbackBotDecisionSerial).padStart(4, '0')}`,
      positionId,
      source: 'fallback',
      fallbackReason: String(reason || 'controller-fallback'),
      fallback: {
        reason: String(reason || 'controller-fallback'),
        positionId,
      },
      at: new Date().toISOString(),
      engineVersion: window.NarduLongBotEngine?.version || 'long-fallback',
      color: source.turn,
      dice: [...(source.dice || [])],
      choiceCount: 1,
      experienceSize: Number(window.NarduLongBotEngine?.experienceSize?.()) || 0,
      position: {
        points: JSON.parse(JSON.stringify(source.points || {})),
        off: { white: Number(source.off?.white) || 0, dark: Number(source.off?.dark) || 0 },
      },
      selected: {
        score: null,
        moves: fallbackDecisionMoves(source, planned),
        features: { fallback: 1, fallbackReason: String(reason || 'controller-fallback') },
        tactical: null,
        experience: null,
        experienceAdjustment: 0,
      },
      alternatives: [],
      experience: null,
    };
  }

  function fallbackBotPlan(reason = 'controller-fallback') {
    if (botDifficulty === 'hard-neuro') throw new Error('Neural bot fallback is forbidden');
    try {
      const planned = (NarduGame.chooseBotSequence?.(state, state.turn, { difficulty: botDifficulty }) || [])
        .map(move => ({ from: move.from, die: move.die }));
      rememberBotDecision(createFallbackBotDecision(state, planned, reason));
      return planned;
    } catch (error) {
      console.warn('Fallback bot plan failed', error?.message || error);
      return [];
    }
  }

  function boundedLongBotFallbackPlan(reason = 'worker-fallback', planningStartedAt) {
    const ruleState = botRuleState(state);
    const legal = NarduGame.bestMoveSequences(ruleState, ruleState.turn);
    if (!legal[0]?.length) return [];

    const sequenceKey = sequence => sequence.map(({ from, die }) => `${from}:${die}`).join(';');
    let selected = legal[0];
    try {
      const legalKeys = new Set(legal.map(sequenceKey));
      const sequences = (NarduGame.sampledMoveSequences?.(state, state.turn, 4) || [])
        .filter(sequence => Array.isArray(sequence) && legalKeys.has(sequenceKey(sequence)));
      const engine = window.NarduLongBotEngine;
      const ranked = sequences.map((sequence, index) => {
        let score = -index;
        try {
          const review = engine?.reviewSequenceStatic?.(state, sequence, {
            color: state.turn,
            strategyProfile: engine?.productionOptions?.strategyProfile || 'v25',
          });
          if (Number.isFinite(review?.score)) score = review.score;
        } catch {}
        return { sequence, score };
      }).sort((left, right) => right.score - left.score);
      selected = ranked[0]?.sequence || selected;
    } catch (error) {
      console.warn('Long bot fallback ranking failed', error?.message || error);
    }
    const planned = selected.map(({ from, die }) => ({ from, die }));
    rememberBotDecision(createFallbackBotDecision(state, planned, reason), planningStartedAt);
    return planned;
  }

  function safeBotPlan() {
    if (botDifficulty === 'hard-neuro') {
      if (!validateNeuralBotAvailability()) throw new Error(botPlannerError);
      const planned = NarduBot.plan(state, { difficulty: botDifficulty });
      if (!Array.isArray(planned)) throw new Error('Invalid neural plan');
      // Validate the complete maximum-use legal turn, including genuine passes.
      // Avoid cloning the complete proof/history/analytics archive for every
      // validation branch, and do not normalize the live state while planning.
      const legal = NarduGame.bestMoveSequences(botRuleState(state), state.turn);
      const key = moves => JSON.stringify(moves.map(({ from, die }) => ({ from, die })));
      if (!legal.some(moves => key(moves) === key(planned))) throw new Error('Illegal or incomplete neural plan');
      const decision = window.NarduNeuralBot.consumeLastDecision();
      if (!decision || decision.difficulty !== 'hard-neuro') throw new Error('Neural diagnostics missing');
      rememberNeuralDecision(planned, decision);
      return planned.map(({ from, die }) => ({ from, die }));
    }
    const engine = variant === 'short' ? window.NarduShortBotEngine : window.NarduLongBotEngine;
    if (variant === 'long' && botDifficulty === 'hard') {
      engine?.consumeLastDecision?.();
      window.NarduStrongBot?.consumeLastFallbackDecision?.();
    }
    try {
      const planned = NarduBot.plan(state, { difficulty: botDifficulty });
      if (Array.isArray(planned)) {
        let engineDecision = engine?.consumeLastDecision?.();
        if (variant === 'long' && botDifficulty === 'hard' && engineDecision?.source === 'engine'
          && engineDecision.engineVersion === engine.version && /^[a-f0-9]{64}$/.test(engine.policyImplementationId || '')) {
          engineDecision = { ...engineDecision, policyImplementationId: engine.policyImplementationId };
        }
        const fallbackDecision = variant === 'long'
          ? window.NarduStrongBot?.consumeLastFallbackDecision?.()
          : null;
        rememberBotDecision(
          engineDecision
          || fallbackDecision
          || createFallbackBotDecision(state, planned, 'planner-returned-without-decision'),
        );
        return planned.map(move => ({ from: move.from, die: move.die }));
      }
    } catch (error) {
      console.warn('Bot plan failed, using fallback', error?.message || error);
      engine?.consumeLastDecision?.();
      window.NarduStrongBot?.consumeLastFallbackDecision?.();
      return fallbackBotPlan('planner-exception');
    }
    return fallbackBotPlan('planner-invalid-result');
  }

  function botTurnStateKey(source = state) {
    const points = Object.entries(source?.points || {})
      .sort(([left], [right]) => Number(left) - Number(right))
      .map(([point, stack]) => `${point}:${stack?.color || '-'}:${Number(stack?.count) || 0}`)
      .join('|');
    return [
      source?.phase || '',
      source?.turn || '',
      source?.winner || '',
      Array.isArray(source?.dice) ? source.dice.join(',') : '',
      Number(source?.bar?.white) || 0,
      Number(source?.bar?.dark) || 0,
      Number(source?.off?.white) || 0,
      Number(source?.off?.dark) || 0,
      source?.rollToken || '',
      points,
    ].join(';');
  }

  function cancelBotTurnActivity() {
    if (botTurnTimer) clearTimeout(botTurnTimer);
    botTurnTimer = null;
    botTurnScheduledAt = 0;
    botTurnStartedAt = 0;
    botTurnGeneration += 1;
    botTurnActive = false;
    botTurnPlanPromise = null;
    activeBotDecisionId = '';
    activeNeuralDecisionId = '';
    window.NarduLongBotWorker?.cancel?.();
  }

  function releaseBotTurnActivity(generation) {
    if (generation !== botTurnGeneration) return false;
    botTurnActive = false;
    botTurnPlanPromise = null;
    botTurnStartedAt = 0;
    return true;
  }

  function normalizedBotMoves(planned, engine, planningStartedAt) {
    if (!Array.isArray(planned)) return [];
    rememberBotDecision(engine?.consumeLastDecision?.(), planningStartedAt);
    return planned.map(move => ({ from: move.from, die: move.die }));
  }

  function botPlanningClock() {
    return globalThis.performance?.now() ?? Date.now();
  }

  async function resolveBotTurnPlan(sourceState, generation, stateKey) {
    const current = () => (
      generation === botTurnGeneration &&
      state === sourceState &&
      botTurnStateKey(sourceState) === stateKey &&
      sourceState.phase === 'move' &&
      !sourceState.winner
    );
    const engine = window.NarduShortBotEngine;
    const client = window.NarduShortBotWildbg;
    if (variant === 'long' && botDifficulty === 'hard') {
      const longEngine = window.NarduLongBotEngine;
      const longClient = window.NarduLongBotWorker;
      const planningStartedAt = botPlanningClock();
      if (typeof longClient?.plan !== 'function') {
        return {
          stale: !current(),
          moves: current() ? boundedLongBotFallbackPlan('worker-unavailable', planningStartedAt) : [],
        };
      }
      let result;
      try {
        result = await longClient.plan({
          engine: longEngine,
          state: sourceState,
          isCurrent: current,
          timeoutMs: LONG_BOT_WORKER_TIMEOUT_MS,
        });
      } catch (error) {
        if (!current()) return { stale: true, moves: [] };
        console.warn('Long bot worker failed, using bounded fallback', error?.message || error);
        const reason = LONG_BOT_WORKER_FAILURES.has(error?.code) ? error.code : 'worker-error';
        return { stale: false, moves: boundedLongBotFallbackPlan(reason, planningStartedAt) };
      }
      if (result?.stale || !current()) return { stale: true, moves: [] };
      if (!result?.decision || !result.moves?.length) {
        const reason = result?.decision ? 'worker-empty-plan' : 'worker-missing-decision';
        return { stale: false, moves: boundedLongBotFallbackPlan(reason, planningStartedAt) };
      }
      rememberBotDecision(result.decision, planningStartedAt);
      return {
        stale: false,
        moves: result.moves.map(move => ({ from: move.from, die: move.die })),
      };
    }
    if (
      variant !== 'short' ||
      botDifficulty !== 'hard' ||
      typeof client?.plan !== 'function'
    ) {
      return { stale: !current(), moves: current() ? safeBotPlan() : [] };
    }

    const planningStartedAt = botPlanningClock();
    const result = await client.plan({
      engine,
      state: sourceState,
      isCurrent: current,
      fallback: safeBotPlan,
      timeoutMs: WILDBG_ANALYSIS_TIMEOUT_MS,
    });
    if (result?.stale || !current()) return { stale: true, moves: [] };
    if (result?.fallback) return { stale: false, moves: result.planned || [] };
    return { stale: false, moves: normalizedBotMoves(result?.planned, engine, planningStartedAt) };
  }

  function compactBotExecutionBoard(source = state) {
    return {
      points: Object.fromEntries(
        Object.entries(source?.points || {})
          .filter(([, stack]) => stack && Number(stack.count) > 0)
          .sort(([left], [right]) => Number(left) - Number(right))
          .map(([point, stack]) => [point, {
            color: String(stack.color || ''),
            count: Number(stack.count) || 0,
          }]),
      ),
      bar: {
        white: Number(source?.bar?.white) || 0,
        dark: Number(source?.bar?.dark) || 0,
      },
      off: {
        white: Number(source?.off?.white) || 0,
        dark: Number(source?.off?.dark) || 0,
      },
    };
  }

  function botExecutionBoardKey(board) {
    const points = Object.entries(board?.points || {})
      .sort(([left], [right]) => Number(left) - Number(right))
      .map(([point, stack]) => `${point}:${String(stack?.color || '')}:${Number(stack?.count) || 0}`)
      .join('|');
    return `${points}|bar:${Number(board?.bar?.white) || 0}:${Number(board?.bar?.dark) || 0}|off:${Number(board?.off?.white) || 0}:${Number(board?.off?.dark) || 0}`;
  }

  function canonicalBotExecutionMoves(moves = []) {
    return (Array.isArray(moves) ? moves : []).map(move => ({
      from: Number(move?.from) || 0,
      to: move?.bearOff || Number(move?.to) === 0 ? 0 : Number(move?.to) || 0,
      die: Number(move?.die) || 0,
      bearOff: Boolean(move?.bearOff || Number(move?.to) === 0),
    }));
  }

  function matchesDecisionHistory(history, anchor, color, moves) {
    if (!Number.isSafeInteger(anchor?.eventCount) || anchor.eventCount > history.length
      || !Array.isArray(moves) || moves.length < 1 || moves.length > 4
      || anchor.eventCount <= moves.length || !/^[a-f0-9]{64}$/.test(anchor.rollHash || '')) return false;
    const offset = history.length - anchor.eventCount;
    const roll = history[offset + moves.length];
    const first = roll?.opening === true && roll.openingMove === true && roll.winnerColor === color;
    return ((roll?.color === color && Boolean(roll.roll)) || first) && roll.sha256 === anchor.rollHash
      && moves.every((move, index) => {
        const event = history[offset + moves.length - 1 - index];
        return event?.color === color && event.from === move.from && event.die === move.die
          && (event.to === 'снято' ? 0 : event.to) === move.to;
      });
  }

  function initialBotDecisionExecution(decision) {
    const current = decision?.execution && typeof decision.execution === 'object'
      ? decision.execution
      : {};
    const moves = canonicalBotExecutionMoves(current.executedMoves || current.moves || []);
    return {
      ...current,
      complete: current.complete === true,
      fallback: current.fallback === true || decision?.source !== 'engine',
      substituted: current.substituted === true
        || (Array.isArray(current.substitutions) && current.substitutions.length > 0),
      selectedMoveCount: Array.isArray(decision?.selected?.moves)
        ? decision.selected.moves.length
        : 0,
      appliedMoveCount: moves.length,
      executedMoves: moves,
      startedAt: current.startedAt || new Date().toISOString(),
    };
  }

  function activeBotDecision() {
    const memory = state?.analysis?.botMemory;
    const decisions = Array.isArray(memory?.decisions) ? memory.decisions : [];
    return decisions.find(item => item?.id === activeBotDecisionId) || null;
  }

  function updateActiveBotDecisionExecution(update) {
    const decision = activeBotDecision();
    if (!decision) return null;
    const execution = initialBotDecisionExecution(decision);
    decision.execution = typeof update === 'function'
      ? update(execution, decision)
      : { ...execution, ...(update || {}) };
    if (state?.analysis?.botMemory) {
      state.analysis.botMemory.updatedAt = new Date().toISOString();
    }
    return decision;
  }

  function recordBotMoveApplied(actual, to, moveIndex) {
    if (mode !== 'bot' || botDifficulty !== 'hard' || variant !== 'long' || !actual) return null;
    return updateActiveBotDecisionExecution(execution => {
      const moves = canonicalBotExecutionMoves(execution.executedMoves);
      const index = Math.max(0, Number(moveIndex) || 0);
      moves[index] = {
        from: Number(actual.from),
        to: Number(to) || 0,
        die: Number(actual.die),
        bearOff: Number(to) === 0,
      };
      return {
        ...execution,
        complete: false,
        appliedMoveCount: moves.filter(Boolean).length,
        executedMoves: moves,
        lastAppliedAt: new Date().toISOString(),
      };
    });
  }

  function recordBotExecutionFailure(reason) {
    return updateActiveBotDecisionExecution(execution => ({
      ...execution,
      fallback: true,
      reason: String(reason || 'execution-failed'),
    }));
  }

  function completeBotDecisionExecution(reason = 'planned-sequence-complete') {
    if (mode !== 'bot' || botDifficulty !== 'hard' || variant !== 'long') return null;
    return updateActiveBotDecisionExecution((execution, decision) => {
      const executedMoves = canonicalBotExecutionMoves(execution.executedMoves);
      const selectedMoves = canonicalBotExecutionMoves(decision?.selected?.moves);
      const after = compactBotExecutionBoard(state);
      const selectedAfter = decision?.selected?.after;
      const actionMatches = JSON.stringify(selectedMoves) === JSON.stringify(executedMoves);
      const positionMatches = selectedAfter
        ? botExecutionBoardKey(selectedAfter) === botExecutionBoardKey(after)
        : null;
      const selectedExperience = decision?.selected?.experience || decision?.experience;
      const selectedActionKey = String(selectedExperience?.actionKey || '');
      const executedActionKey = actionMatches && positionMatches === true
        ? selectedActionKey
        : '';
      const historyAnchor = {
        eventCount: state.history.length,
        rollHash: state.history[executedMoves.length]?.sha256,
      };
      return {
        ...execution,
        complete: true,
        reason: execution.reason || String(reason || 'planned-sequence-complete'),
        substituted: execution.substituted === true
          || (Array.isArray(execution.substitutions) && execution.substitutions.length > 0),
        appliedMoveCount: executedMoves.length,
        executedMoves,
        after,
        selectedActionMatches: actionMatches,
        selectedPositionMatches: positionMatches,
        selectedMatchesExecuted: actionMatches && positionMatches === true && Boolean(executedActionKey),
        executedActionKey,
        historyAnchor: executedActionKey && matchesDecisionHistory(state.history, historyAnchor, decision.color, executedMoves)
          ? historyAnchor : undefined,
        executed: {
          moves: executedMoves,
          after,
          ...(executedActionKey ? {
            experience: {
              contextKey: String(selectedExperience?.contextKey || ''),
              actionKey: executedActionKey,
            },
          } : {}),
        },
        completedAt: new Date().toISOString(),
      };
    });
  }

  function rememberBotDecision(decision, planningStartedAt) {
    if (!decision || mode !== 'bot' || botDifficulty !== 'hard') return null;
    state.analysis ||= {};
    const memory = state.analysis.botMemory && typeof state.analysis.botMemory === 'object'
      ? state.analysis.botMemory
      : {};
    const decisions = Array.isArray(memory.decisions) ? memory.decisions : [];
    if (variant === 'short') {
      decision.rollEventCount = state.history.length;
      if (decisions.some(item => item?.id === decision.id && item.rollEventCount !== decision.rollEventCount)) {
        decision.id = `${decision.id}-roll-${decision.rollEventCount}`;
      }
    }
    const existing = decisions.find(item => item?.id === decision.id);
    activeBotDecisionId = decision.id || '';
    if (existing) return existing;
    if (variant === 'short' && Number.isFinite(planningStartedAt)) {
      decision.planningElapsedMs = Math.max(0, Math.round(botPlanningClock() - planningStartedAt));
    }
    if (variant === 'long') {
      if (decision.source === 'fallback') {
        decision.availableExperienceSize = Number(decision.experienceSize) || 0;
        decision.experienceSize = 0;
      }
      if (Number.isFinite(planningStartedAt)) {
        decision.planningElapsedMs = Math.max(0, Math.round(botPlanningClock() - planningStartedAt));
      }
      decision.execution = initialBotDecisionExecution(decision);
    }
    decisions.push(decision);
    if (decisions.length > BOT_MEMORY_MAX_DECISIONS) {
      decisions.splice(0, decisions.length - BOT_MEMORY_MAX_DECISIONS);
    }
    state.analysis.botMemory = {
      ...memory,
      format: 1,
      engineVersion: decision.engineVersion || memory.engineVersion || '',
      decisions,
      updatedAt: decision.at || new Date().toISOString(),
    };
    return decision;
  }

  function recordBotMoveSubstitution(planned, actual, moveIndex) {
    if (mode !== 'bot' || botDifficulty !== 'hard' || variant !== 'long' || !actual) return;
    state.analysis ||= {};
    const memory = state.analysis.botMemory && typeof state.analysis.botMemory === 'object'
      ? state.analysis.botMemory
      : {};
    const decisions = Array.isArray(memory.decisions) ? memory.decisions : [];
    let decision = decisions.find(item => item?.id === activeBotDecisionId) || null;
    if (!decision) {
      decision = createFallbackBotDecision(state, [actual], 'invalid-planned-move');
      if (!decision) return;
      rememberBotDecision(decision);
    }
    const actualTo = Number(NarduGame.moveTo(state.turn, actual.from, actual.die, state)) || 0;
    const positionId = decision.positionId || botDecisionPositionId(state);
    const substitution = {
      index: Math.max(0, Number(moveIndex) || 0),
      planned: planned ? { from: Number(planned.from), die: Number(planned.die) } : null,
      actual: {
        from: Number(actual.from),
        to: actualTo,
        die: Number(actual.die),
        bearOff: actualTo === 0,
      },
      at: new Date().toISOString(),
    };
    const substitutions = Array.isArray(decision.execution?.substitutions)
      ? decision.execution.substitutions
      : [];
    substitutions.push(substitution);
    decision.execution = {
      ...initialBotDecisionExecution(decision),
      fallback: true,
      substituted: true,
      reason: 'invalid-planned-move',
      positionId,
      substitutions,
    };
    memory.updatedAt = substitution.at;
    state.analysis.botMemory = { ...memory, decisions };
  }

  function finalizeBotMemory() {
    if (mode !== 'bot' || botDifficulty !== 'hard' || !state?.winner) return;
    state.analysis ||= {};
    const memory = state.analysis.botMemory && typeof state.analysis.botMemory === 'object'
      ? state.analysis.botMemory
      : {};
    const decisions = Array.isArray(memory.decisions) ? [...memory.decisions] : [];
    const botColor = NarduGame.opponentOf(playerColor);
    const decisionPositionId = (decision) => {
      if (decision?.positionId) return String(decision.positionId);
      const match = String(decision?.id || '').match(/^(lb4-[0-9a-f]{8})/i);
      return match ? match[1].toLowerCase() : '';
    };
    const positionOccurrences = (items) => {
      const counts = new Map();
      items.forEach((item) => {
        const positionId = typeof item === 'string' ? item : decisionPositionId(item);
        if (!positionId) return;
        counts.set(positionId, (counts.get(positionId) || 0) + 1);
      });
      return counts;
    };
    const consumePositionOccurrence = (counts, positionId) => {
      const remaining = Number(counts.get(positionId)) || 0;
      if (remaining <= 0) return false;
      if (remaining === 1) counts.delete(positionId);
      else counts.set(positionId, remaining - 1);
      return true;
    };
    let coverage;
    let validHistory = true;
    let expectedBotPositionIds = [];
    if (variant === 'long') {
      const recovery = window.NarduStrongBot?.recoverBotDecisions
        ? window.NarduStrongBot.recoverBotDecisions(window.NarduOpeningTurn.forTurnAnalysis(state), botColor)
        : {
          available: false,
          expectedBotDecisions: 0,
          positions: [],
          turns: [],
          decisions: [],
        };
      const expectedPositions = Array.isArray(recovery?.positions)
        ? recovery.positions.map(String)
        : [];
      expectedBotPositionIds = expectedPositions;
      const recordedOccurrences = positionOccurrences(
        decisions
          .filter(decision => decision?.actor !== 'opponent' && decision?.source !== 'history-recovery'),
      );
      const recoveredOccurrences = positionOccurrences(
        decisions
          .filter(decision => decision?.actor !== 'opponent' && decision?.source === 'history-recovery'),
      );
      const recoveryDecisions = Array.isArray(recovery?.decisions) ? recovery.decisions : [];
      const decisionsByPosition = new Map();
      recoveryDecisions.forEach((decision) => {
        const positionId = decisionPositionId(decision);
        if (!positionId) return;
        if (!decisionsByPosition.has(positionId)) decisionsByPosition.set(positionId, []);
        decisionsByPosition.get(positionId).push(decision);
      });
      const recoveryTurns = Array.isArray(recovery?.turns) && recovery.turns.length
        ? recovery.turns
        : expectedPositions.map(positionId => ({
          positionId,
          decision: decisionsByPosition.get(positionId)?.shift() || null,
        }));
      let recordedBotDecisions = 0;
      let recoveredBotDecisions = 0;
      recoveryTurns.forEach((turn) => {
        const positionId = String(turn?.positionId || '');
        if (!positionId) return;
        if (consumePositionOccurrence(recordedOccurrences, positionId)) {
          recordedBotDecisions += 1;
          return;
        }
        if (consumePositionOccurrence(recoveredOccurrences, positionId)) {
          recoveredBotDecisions += 1;
          return;
        }
        const decision = turn?.decision;
        if (!decision || decisionPositionId(decision) !== positionId) return;
        decisions.push(decision);
        recoveredBotDecisions += 1;
      });
      const expectedBotDecisions = Math.max(
        Number(recovery?.expectedBotDecisions) || 0,
        expectedPositions.length,
      );
      coverage = {
        expectedBotDecisions,
        recordedBotDecisions,
        recoveredBotDecisions,
        complete: recovery?.available === true
          && recordedBotDecisions + recoveredBotDecisions === expectedBotDecisions,
        checkedAt: new Date().toISOString(),
      };
    } else {
      const ledger = shortDecisionLedger(memory, botColor);
      decisions.splice(0, decisions.length, ...ledger.decisions);
      coverage = ledger.coverage;
      validHistory = ledger.validHistory;
    }
    const opponentDecisions = validHistory && window.NarduStrongBot?.captureOpponentDecisions
      ? window.NarduStrongBot.captureOpponentDecisions(window.NarduOpeningTurn.forTurnAnalysis(state), botColor)
      : [];
    opponentDecisions.forEach((decision) => {
      if (decision?.id && !decisions.some(existing => existing?.id === decision.id)) {
        decisions.push(decision);
      }
    });
    if (decisions.length > BOT_MEMORY_MAX_DECISIONS) {
      while (decisions.length > BOT_MEMORY_MAX_DECISIONS) {
        const opponentIndex = decisions.findIndex(decision => decision?.actor === 'opponent');
        decisions.splice(opponentIndex >= 0 ? opponentIndex : 0, 1);
      }
    }
    if (variant === 'long' && coverage.complete) {
      const retainedOccurrences = positionOccurrences(
        decisions
          .filter(decision => decision?.actor !== 'opponent'),
      );
      coverage.complete = expectedBotPositionIds.every(
        positionId => consumePositionOccurrence(retainedOccurrences, positionId),
      );
    }
    state.analysis.botMemory = {
      ...memory,
      ...(variant === 'short' && !memory.engineVersion ? { engineVersion: window.NarduShortBotEngine?.version } : {}),
      format: 2,
      decisions,
      coverage,
      outcome: {
        winner: state.winner,
        botColor,
        resultType: state.resultType || 'normal',
        score: { ...(state.score || {}) },
        finishedAt: state.finishedAt
          ? new Date(state.finishedAt).toISOString()
          : new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    };
  }

  function archiveBotTrainingGame(finalPayload = null, options = {}) {
    if (botAnalysisRestorePending || botAnalysisOwnershipUnknown) return Promise.resolve(false);
    if (botTrainingArchivePending || botTrainingArchiveDone || !remoteCode || !window.NarduRooms?.archiveBotTrainingGame) {
      return botTrainingArchivePromise;
    }
    botTrainingArchivePending = true;
    const payload = finalPayload || botAnalysisPayload();
    botTrainingArchivePromise = (async () => {
      // Guest games can be archived only after the authoritative room snapshot
      // contains the same finished decision log. The atomic finalizer and its
      // legacy fallback call this with finalStateReady after that write settles.
      if (window.NarduApp?.getUser?.()?.guest === true && !options.finalStateReady) {
        await Promise.resolve(botGameFinalizePromise).catch(() => false);
      }
      let lastError = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const expectedDecisions = payload?.analysis?.botMemory?.decisions?.length || 0;
          if (!expectedDecisions) throw new Error('Bot training payload contains no decisions.');
          const coverage = payload?.analysis?.botMemory?.coverage;
          if (
            payload?.variant === 'long'
            && (
              coverage?.complete !== true
              || Number(coverage?.expectedBotDecisions) !== (
                Number(coverage?.recordedBotDecisions)
                + Number(coverage?.recoveredBotDecisions)
              )
            )
          ) {
            throw new Error('Bot training payload has incomplete decision coverage.');
          }
          const archived = await promiseWithTimeout(
            window.NarduRooms.archiveBotTrainingGame(remoteCode, payload),
            BOT_ANALYSIS_WRITE_TIMEOUT_MS,
            'Bot training archive timed out',
          );
          if (Number(archived?.decisionCount) !== expectedDecisions) {
            throw new Error(`Bot training archive saved ${archived?.decisionCount || 0}/${expectedDecisions} decisions.`);
          }
          botTrainingArchiveDone = true;
          return true;
        } catch (error) {
          lastError = error;
          await wait(500 * attempt);
        }
      }
      console.warn('Could not archive bot training game', lastError?.message || lastError);
      return false;
    })()
      .finally(() => {
        botTrainingArchivePending = false;
      });
    return botTrainingArchivePromise;
  }

  function nextLegalBotMove() {
    try {
      return NarduGame.legalNextMoves(state)
        .find(move => NarduGame.isValidMove(state, move.from, move.die));
    } catch {
      return null;
    }
  }

  function playBotTurn() {
    if (botTurnTimer) clearTimeout(botTurnTimer);
    botTurnTimer = null;
    botTurnScheduledAt = 0;
    if (
      fairDiceError ||
      (typeof botPlannerError !== 'undefined' && botPlannerError) ||
      botAnalysisRestorePending ||
      waitingForLongBotExperience() ||
      !state ||
      state.phase !== 'move' ||
      state.winner ||
      isRolling ||
      isAnimating ||
      isChainingMove ||
      botTurnActive
    ) return;
    NarduSound.prime();
    undoStack = [];
    botTurnActive = true;
    botTurnStartedAt = Date.now();
    activeBotDecisionId = '';
    activeNeuralDecisionId = '';
    const generation = ++botTurnGeneration;
    const sourceState = state;
    const stateKey = botTurnStateKey(sourceState);

    const planStart = window.NarduRollTiming?.now();
    botTurnPlanPromise = resolveBotTurnPlan(sourceState, generation, stateKey)
      .then(({ stale, moves }) => {
        if (!stale && generation === botTurnGeneration) window.NarduRollTiming?.record(remoteCode, 'bot.plan', planStart);
        if (stale || generation !== botTurnGeneration || state !== sourceState) {
          if (releaseBotTurnActivity(generation)) ensureAutoProgress(250);
          return;
        }
        if (moves.length === 0) {
          NarduGame.endTurn(state);
          if (botDifficulty === 'hard-neuro') recordNeuralExecution();
          releaseBotTurnActivity(generation);
          afterTurn();
          return;
        }
        let i = 0;
        function step() {
          if (generation !== botTurnGeneration || state !== sourceState) {
            releaseBotTurnActivity(generation);
            return;
          }
          if (i >= moves.length) {
            if (botDifficulty === 'hard-neuro') recordNeuralExecution();
            releaseBotTurnActivity(generation);
            if (state.winner) onGameOver();
            else afterTurn();
            return;
          }
          let m = moves[i++];
          if (!NarduGame.isValidMove(state, m.from, m.die)) {
            if (botDifficulty === 'hard-neuro') {
              pauseNeuralBot(new Error('Neural planned move rejected; substitution forbidden'));
              releaseBotTurnActivity(generation);
              render();
              return;
            }
            const plannedMove = { ...m };
            m = nextLegalBotMove();
            if (!m) {
              recordBotExecutionFailure('invalid-planned-move-without-substitute');
              NarduGame.endTurn(state);
              completeBotDecisionExecution('execution-ended-without-substitute');
              releaseBotTurnActivity(generation);
              afterTurn();
              return;
            }
            recordBotMoveSubstitution(plannedMove, m, i - 1);
          }
          const to = NarduGame.moveTo(state.turn, m.from, m.die, state);
          animateMove(m.from, to, () => {
            if (generation !== botTurnGeneration || state !== sourceState) {
              releaseBotTurnActivity(generation);
              return;
            }
            const applied = NarduGame.applyMove(state, m.from, m.die);
            if (!applied) {
              if (botDifficulty === 'hard-neuro') {
                pauseNeuralBot(new Error('Neural move application rejected'));
                releaseBotTurnActivity(generation);
                render();
                return;
              }
              recordBotExecutionFailure('apply-move-rejected');
              completeBotDecisionExecution('execution-apply-rejected');
              releaseBotTurnActivity(generation);
              render();
              if (state.winner) onGameOver();
              else afterTurn();
              return;
            }
            recordBotMoveApplied(m, to, i - 1);
            if (i === moves.length || state.winner) {
              completeBotDecisionExecution(state.winner ? 'game-ended-during-sequence' : 'planned-sequence-complete');
            }
            botTurnStartedAt = Date.now();
            if (botDifficulty === 'hard-neuro') recordNeuralExecution(m, to);
            playMoveSound(m);
            render();
            persistRoomSnapshot();
            if (state.winner) {
              if (botDifficulty === 'hard-neuro') recordNeuralExecution();
              releaseBotTurnActivity(generation);
              onGameOver();
              return;
            }
            schedule(step, 120);
          });
        }
        step();
      })
      .catch(error => {
        console.warn('Bot planning failed', error?.message || error);
        if (botDifficulty === 'hard-neuro') {
          if (generation !== botTurnGeneration || state !== sourceState) return;
          pauseNeuralBot(error);
          releaseBotTurnActivity(generation);
          render();
          return;
        }
        if (releaseBotTurnActivity(generation)) ensureAutoProgress(350);
      });
  }

  /* ── animation: clone a flying checker from source to destination ── */
  function landingStackSize(to, color) {
    // When hitting a blot the incoming checker takes its place in the well.
    return to && NarduGame.pointColor(state, to) === color ? NarduGame.pointCount(state, to) : 0;
  }

  function animateMove(from, to, done, options = {}) {
    const generation = botAnalysisStartupGeneration;
    isAnimating = true;
    visualAnimationWithDeadline(() => NarduBoardEngine.animateCheckerMove({
      from,
      to,
      color: state.turn,
      destinationCount: landingStackSize(to, state.turn),
      movingChecker: options.movingChecker,
    }), CHECKER_VISUAL_TIMEOUT_MS, 'Checker animation').then(() => {
      if (generation !== botAnalysisStartupGeneration) return;
      isAnimating = false;
      done();
    }).catch(error => {
      console.warn('Checker animation failed', error?.message || error);
      if (generation !== botAnalysisStartupGeneration) return;
      isAnimating = false;
      done();
    });
  }

  function moveSoundKind(move) {
    const to = move?.bearOff ? 0 : move?.to;
    return to === 0 || to === 'снято' ? 'bearOff' : 'move';
  }

  function moveSoundSettleMs(kind) {
    return kind === 'bearOff' ? BEAR_OFF_SOUND_SETTLE_MS : MOVE_SOUND_SETTLE_MS;
  }

  function markGameplaySound(kind, delayMs = 0) {
    gameplaySoundBusyUntil = Math.max(
      gameplaySoundBusyUntil,
      Date.now() + delayMs + moveSoundSettleMs(kind),
    );
  }

  function playMoveSound(move) {
    NarduSound.prime();
    const kind = moveSoundKind(move);
    markGameplaySound(kind);
    (kind === 'bearOff' ? NarduSound.bearOff : NarduSound.move)();
  }

  function recordMatchGame() {
    if (!state?.winner) return;
    syncTurnClock();
    if (!state.finishedAt) {
      const eventTime = mode === 'remote' ? Date.parse(state.history?.[0]?.at) : NaN;
      state.finishedAt = Number.isSafeInteger(eventTime) && eventTime > 0 ? eventTime : Date.now();
    }
    const matchScore = normalizedMatchScore(state.matchScore);
    if (matchScore.recordedWinner !== state.winner) {
      state.matchScore = matchScore;
      if (window.NarduCube?.recordScore) window.NarduCube.recordScore(state);
      else {
        matchScore[state.winner] += window.NarduCube?.points(state) || 1;
        matchScore.recordedWinner = state.winner;
      }
    }
  }

  /* ── game over screen + rating update ─────── */
  function onGameOver() {
    if (spectatorMode && (state?.phase === 'over' || state?.winner)) {
      document.getElementById('game-over')?.remove();
      if (state?.matchScore?.target > 0 && window.NarduCube?.betweenGames?.(state)) { render(); return; }
      leaveRoomToLobby(true);
      return;
    }
    if (!state?.winner) return;
    if (state.history?.[0]?.matchTimeout) {
      continuationEpoch = null;
      continuationRetry = null;
      document.getElementById('match-between')?.setAttribute('hidden', '');
    }
    if (practiceMode) {
      recordMatchGame();
      renderPlayerStats();
      renderGameOverModal();
      return;
    }
    let resultKey = gameResultKey();
    const safeStep = (label, fn, fallback = null) => {
      try {
        return fn();
      } catch (error) {
        console.warn(`${label} failed`, error?.message || error);
        return fallback;
      }
    };

    try {
      safeStep('Record match game', recordMatchGame);
      resultKey = gameResultKey();
      safeStep('Finalize bot memory', finalizeBotMemory);
      safeStep('Render player stats', renderPlayerStats);

      let botPublishPromise = botAnalysisPublishQueue;
      let botFinalPayload = null;
      const remoteFinalPublishPromise = mode === 'remote' && !state.gameOverPublishedAt
        ? ensureRemoteFinalStatePublished()
        : Promise.resolve(true);
      if (mode === 'bot') {
        botFinalPayload = safeStep('Build bot training payload', botTrainingStatePayload, null);
        botPublishPromise = ensureBotFinalStatePublished(botFinalPayload);
      }
      if (mode === 'bot') {
        botGameFinalizePromise = Promise.resolve(botPublishPromise).then(
          persisted => Promise.resolve(botTrainingArchivePromise)
            .catch(() => false)
            .then(() => persisted),
          () => false,
        );
      }
      if (
        mode === 'bot' &&
        botDifficulty === 'hard' &&
        // Short decisions receive credit only from the trusted full-reply reviewer.
        variant === 'long' &&
        window.NarduStrongBot?.learnFromGame &&
        botLearningRecordedKey !== resultKey
      ) {
        botLearningRecordedKey = resultKey;
        safeStep('Hard bot learning', () => window.NarduStrongBot.learnFromGame(window.NarduOpeningTurn.forTurnAnalysis(state), NarduGame.opponentOf(playerColor)));
      }

      const didWin = state.winner === playerColor;
      // The V2 neural opponent is available only for explicitly labelled
      // player testing. Until its strength gate is passed, a nominal bot
      // rating must not change a player's real rating or appear as a delta.
      const unratedNeuralPlayerTest = mode === 'bot' && botDifficulty === 'hard-neuro';
      if (unratedNeuralPlayerTest) {
        lastRatingResult = null;
        ratingRetryKey = null;
        ratingRetryCount = 0;
      }
      const resultRoom = remoteCode;
      const resultStartedAt = state.startedAt;
      const sameResult = () => !spectatorMode && resultRoom === remoteCode
        && resultStartedAt === state?.startedAt && state?.winner && resultKey === gameResultKey();
      const retryRating = () => {
        const user = window.NarduApp?.getUser?.();
        if ((mode !== 'remote' && mode !== 'bot') || unratedNeuralPlayerTest
          || (mode === 'bot' && botAnalysisOwnershipUnknown)
          || !sameResult() || !user || user.guest || user.ratingEligible === false) return;
        if (ratingRetryKey !== resultKey) {
          ratingRetryKey = resultKey;
          ratingRetryCount = 0;
        }
        if (!ratingRetryScheduled && ratingRetryCount < 3) {
          ratingRetryScheduled = true;
          ratingRetryCount += 1;
          schedule(() => {
            if (resultRoom !== remoteCode || resultStartedAt !== state?.startedAt) return;
            ratingRetryScheduled = false;
            if (sameResult() && localRatingRecordedKey !== resultKey) onGameOver();
          }, 500 * ratingRetryCount);
        }
      };
      const recordRating = () => {
        if (!sameResult() || ratingPendingKey === resultKey || localRatingRecordedKey === resultKey
          || (ratingRetryKey === resultKey && ratingRetryScheduled)) return;
        const r = safeStep('Record local rating', () => submitRoomRating(resultKey));
        if (r?.authoritativePending) {
          ratingPendingKey = resultKey;
        } else if (r) {
          lastRatingResult = { delta: r.delta || 0, rating: r.rating ?? null, key: resultKey };
          localRatingRecordedKey = resultKey;
          ratingRetryKey = null;
          ratingRetryCount = 0;
        }
        const ratingSyncFailed = () => {
          if (ratingPendingKey === resultKey) ratingPendingKey = null;
          if (r?.authoritativePending) retryRating();
          if (sameResult()) renderGameOverModal();
          return null;
        };
        if (r?.syncPromise) {
          // The modal stays usable while the server confirms the rating.
          const sync = Promise.resolve(r.syncPromise)
            .then(authoritative => {
              if (!authoritative) return ratingSyncFailed();
              if (ratingPendingKey === resultKey) ratingPendingKey = null;
              if (!sameResult()) return authoritative;
              lastRatingResult = {
                delta: Number(authoritative.delta ?? r.delta ?? 0),
                rating: authoritative.rating ?? r.rating ?? null,
                key: resultKey,
              };
              localRatingRecordedKey = resultKey;
              ratingRetryKey = null;
              ratingRetryCount = 0;
              renderGameOverModal();
              return authoritative;
            }, ratingSyncFailed)
            .catch(() => null)
            .finally(() => {
              if (ratingSyncInFlight === sync) ratingSyncInFlight = null;
            });
          ratingSyncInFlight = sync;
        } else if (!r) retryRating();
      };
      if (mode === 'remote') {
        // Use the server's exact finish timestamp when another client saved the result.
        Promise.resolve(remoteFinalPublishPromise).then(persisted => {
          if (spectatorMode || resultRoom !== remoteCode || resultStartedAt !== state?.startedAt
            || state?.phase !== 'over' || (state.winner === playerColor) !== didWin) return;
          if (!persisted) {
            retryRating();
            return;
          }
          const authoritativeKey = gameResultKey();
          if (gameOverSoundKey === resultKey) gameOverSoundKey = authoritativeKey;
          resultKey = authoritativeKey;
          recordRating();
        }, retryRating);
      } else if (mode === 'bot' && !unratedNeuralPlayerTest && botRatingPersistenceKey !== resultKey
        && localRatingRecordedKey !== resultKey && ratingPendingKey !== resultKey) {
        // record_rating_result can also finalize a bot room. Do not invoke it
        // until this exact room code has been restored or created safely.
        botRatingPersistenceKey = resultKey;
        Promise.resolve(botPublishPromise).then(persisted => {
          if (botRatingPersistenceKey === resultKey) botRatingPersistenceKey = null;
          if (resultRoom !== remoteCode || resultStartedAt !== state?.startedAt
            || state?.phase !== 'over' || (state.winner === playerColor) !== didWin) return;
          if (!persisted || botAnalysisOwnershipUnknown) {
            retryRating();
            renderGameOverModal();
            return;
          }
          const authoritativeKey = gameResultKey();
          if (gameOverSoundKey === resultKey) gameOverSoundKey = authoritativeKey;
          resultKey = authoritativeKey;
          recordRating();
          renderGameOverModal();
        }, () => {
          if (botRatingPersistenceKey === resultKey) botRatingPersistenceKey = null;
          retryRating();
        });
      }
      if (globalThis.window?.NarduMatchReviewSource && window.NarduApp?.getUser?.()?.guest === true
        && (mode === 'bot' || mode === 'remote')) {
        // Guests have no rating receipt. Only save their own published result,
        // never a preview, a spectator game or an abandoned rematch.
        const publish = mode === 'bot' ? botPublishPromise : remoteFinalPublishPromise;
        Promise.resolve(publish).then(persisted => {
          if (!persisted || !sameResult() || (mode === 'bot' && botAnalysisOwnershipUnknown)) return;
          safeStep('Save guest review', () => window.NarduMatchReviewSource.saveGuestGame(state, {
            mode, playerColor, opponent: opponentName, roomCode: remoteCode,
          }));
        }, () => {});
      }
      if (gameOverSoundKey !== resultKey) {
        gameOverSoundKey = resultKey;
        const delay = Math.max(
          GAME_OVER_SOUND_GAP_MS,
          gameplaySoundBusyUntil - Date.now() + GAME_OVER_SOUND_GAP_MS,
        );
        schedule(() => (didWin ? NarduSound.win() : NarduSound.lose()), delay);
      }
    } finally {
      renderGameOverModal();
    }
  }

  function submitRoomRating(resultKey, onlyIfMissing = false) {
    // The confirmed bot room already owns its board, history and training
    // archive. Rating only needs its identity; copying the live ledger here
    // can turn a tiny receipt request into a multi-megabyte upload.
    const savedBotResult = mode === 'bot' && Boolean(remoteCode || state.roomCode)
      && window.NarduSupabase?.configured?.();
    const historyCount = Array.isArray(state.history) ? state.history.length : 0;
    return NarduRating.record(opponentName, opponentRating, state.winner === playerColor, mode, resultKey, {
      onlyIfMissing,
      endReason: window.NarduApp?.gameEndReason?.(state),
      resultType: state.resultType || '',
      winner: state.winner,
      score: {
        ...state.score,
        roomCode: remoteCode || state.roomCode || '',
        off: { ...state.off },
        finalState: savedBotResult
          ? { finishedAt: state.finishedAt }
          : { ...remoteStatePayload(), history: undefined },
      },
      history: savedBotResult ? [] : (Array.isArray(state.history) ? state.history.map(item => ({ ...item })) : []),
      historyCount,
      finishedAt: state.finishedAt ? new Date(state.finishedAt).toISOString() : new Date().toISOString(),
    });
  }

  function gameResultKey() {
    return `${state.finishedAt || ''}:${state.winner || ''}:${state.resultType || 'normal'}`;
  }

  function resultTypeLabel(type = state?.resultType) {
    if (type === 'mars') return tr('mars');
    if (type === 'koks') return tr('koks');
    return '';
  }

  function gameOverNoticeBlock() {
    const message = state?.networkLoss?.message;
    return message ? `<div class="go-note strong">${String(message).replace(/[&<>"']/g, escapeHtml)}</div>` : '';
  }

  function receiveRemoteRematch(control) {
    if (mode !== 'remote' || !control || control.stale || !state?.winner || state.phase !== 'over'
      || control.startedAt !== state.startedAt) return false;
    const next = control.available ? control.rematch || null : { status: 'unavailable' };
    const changed = JSON.stringify(state.rematch || null) !== JSON.stringify(next);
    state.rematch = next;
    rematchActionFailed = false;
    if (next?.status === 'accepted' && isRemoteHost()) { startNextGame({ publish: true }); return true; }
    if (changed) renderGameOverModal();
    return changed;
  }

  async function performRemoteRematchAction(action) {
    if (rematchActionBusy) return false;
    rematchActionBusy = true; rematchActionFailed = false;
    const epoch = state.startedAt, code = remoteCode;
    try {
      const control = await promiseWithTimeout(window.NarduRooms.rematchAction(code, action, {
        startedAt: epoch, requestId: state.rematch?.id || null,
      }), 5000, 'Rematch confirmation timed out');
      if (code !== remoteCode || epoch !== state.startedAt) return false;
      if (control.stale) { await pollRemoteState({ force: true }); return false; }
      receiveRemoteRematch(control);
      return control.available === true;
    } catch { rematchActionFailed = true; return false; }
    finally {
      if (code === remoteCode && epoch === state.startedAt) {
        rematchActionBusy = false;
        if (state.phase === 'over' && state.rematch?.status !== 'accepted') renderGameOverModal();
      }
    }
  }

  function rematchMarkup() {
    const rematch = state.rematch || null;
    if (mode !== 'remote') {
      return `
        <div class="go-actions">
          <button class="go-btn primary" id="go-again">${tr('rematch_again')}</button>
          <button class="go-btn" id="go-lobby">${tr('lobby')}</button>
        </div>`;
    }
    if (rematch?.status === 'unavailable') {
      return `<div class="go-note">${tr('rematch_unavailable')}</div><div class="go-actions">
        <button class="go-btn primary" id="go-lobby">${tr('lobby')}</button></div>`;
    }
    if (rematch?.status === 'pending' && rematch.requestedBy === playerColor) {
      return `
        <div class="go-note">${tr('rematch_sent')}</div>
        <div class="go-actions">
          <button class="go-btn primary" disabled>${tr('rematch_again_question')}</button>
          <button class="go-btn" id="go-lobby">${tr('lobby')}</button>
        </div>`;
    }
    if (rematch?.status === 'pending' && rematch.requestedBy !== playerColor) {
      return `
        <div class="go-note strong">${tr('rematch_offer')}</div>
        <div class="go-actions">
          <button class="go-btn primary" id="rematch-yes">${tr('yes')}</button>
          <button class="go-btn" id="rematch-no">${tr('no')}</button>
        </div>`;
    }
    if (rematch?.status === 'declined') {
      return `
        <div class="go-note">${tr('rematch_declined')}</div>
        <div class="go-actions">
          <button class="go-btn primary" id="go-lobby">${tr('lobby')}</button>
        </div>`;
    }
    if (rematch?.status === 'accepted') {
      return `
        <div class="go-note">${tr('rematch_starting')}</div>
        <div class="go-actions">
          <button class="go-btn primary" disabled>${tr('preparing')}</button>
        </div>`;
    }
    return `
      <div class="go-actions">
        <button class="go-btn primary" id="go-again">${tr('rematch_again_question')}</button>
        <button class="go-btn" id="go-lobby">${tr('lobby')}</button>
      </div>`;
  }

  function showMatchProgress(retry = null) {
    const panel = document.getElementById('match-between');
    if (!panel) return;
    continuationRetry = retry;
    const { white, dark } = state.matchScore;
    document.getElementById('match-next-label').textContent =
      [white + ' : ' + dark, retry ? '' : tr('next_game')].filter(Boolean).join(' · ');
    const button = document.getElementById('match-next-retry');
    button.hidden = !retry;
    button.textContent = tr('next_retry');
    panel.hidden = false;
  }

  async function continueMatch() {
    const epoch = state.startedAt;
    if (continuationEpoch === epoch) return;
    continuationEpoch = epoch;
    document.getElementById('game-over')?.remove();
    showMatchProgress();
    // Only the host starts a new epoch. The other player and spectators
    // adopt the new board through ordinary versioned room updates.
    if (mode === 'remote' && !isRemoteHost()) return;
    const current = () => state?.startedAt === epoch && continuationEpoch === epoch && window.NarduCube.betweenGames(state);
    const saved = mode === 'remote' ? await ensureRemoteFinalStatePublished()
      : canPublishBotAnalysis({ force: true }) ? await waitForFinishedBotPersistence() : true;
    if (!current()) return;
    if (!saved) {
      showMatchProgress(() => {
        if (!current()) return;
        continuationEpoch = null;
        onGameOver();
      });
      return;
    }
    await Promise.all([wait(950), waitForResultRating().catch(() => {})]);
    if (current()) startNextGame({ publish: mode === 'remote' });
  }

  function renderGameOverModal() {
    if (!practiceMode && window.NarduCube?.betweenGames?.(state)) {
      void continueMatch();
      return;
    }
    const didWin = state.winner === playerColor;
    const resultLabel = resultTypeLabel();
    const rating = lastRatingResult?.key === gameResultKey() ? lastRatingResult : null;
    const user = window.NarduApp?.getUser?.();
    const showPendingRating = !practiceMode && !spectatorMode && user && !user.guest && user.ratingEligible !== false
      && (mode === 'remote' || (mode === 'bot' && botDifficulty !== 'hard-neuro'));

    let modal = document.getElementById('game-over');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'game-over';
      modal.className = 'game-over';
      document.body.appendChild(modal);
    }
    const headline = mode === 'hotseat'
      ? (state.winner === 'white' ? tr('white_won') : tr('dark_won'))
      : (didWin ? tr('win') : tr('lose'));
    const { points, reason } = window.NarduApp?.gameResultSummary?.(state) || {};
    const match = normalizedMatchScore(state.matchScore);
    const matchFinished = match.target > 0 && Math.max(match.white, match.dark) >= match.target;
    const terminal = state.history?.[0];
    const wholeMatch = terminal?.matchResign || terminal?.matchTimeout || terminal?.matchForfeit;
    const stake = !wholeMatch && window.NarduCube?.uses(state) && points ? `${tr('cube_stake')} ×${state.cube.value}` : '';
    const subline = [
      mode === 'hotseat' ? '' : `${tr('opponent')} — ${localizedName(opponentName)}`,
      reason || resultLabel,
      matchFinished ? stake : '',
    ].filter(Boolean).join(' · ');
    const loser = state.winner === 'white' ? 'dark' : 'white';
    const label = color => {
      if (mode === 'hotseat') return sideName(color);
      if (color === playerColor) return tr('you');
      return mode === 'bot' && opponentName ? localizedName(opponentName).replace(/[&<>"']/g, escapeHtml) : tr('opponent');
    };
    const matchResult = matchFinished ? `
      <div class="go-match">
        <div>${tr('match_finished')}</div>
        <div class="go-match-score">
          <span>${label(state.winner)}</span>
          <strong>${match[state.winner]}–${match[loser]}</strong>
          <span>${label(loser)}</span>
        </div>
      </div>` : '';
    const recipient = matchFinished ? tr('last_game_points')
      : mode === 'hotseat' ? sideName(state.winner) : tr(didWin ? 'you' : 'opponent');
    const award = points && !wholeMatch ? `${recipient} — ${points} ${tr('point_' + new Intl.PluralRules(lang()).select(points))}` : '';
    const resultBlock = award ? `<div><div class="go-result">${[!matchFinished && stake, award].filter(Boolean).join(' · ')}</div></div>` : '';
    const ratingBlock = (rating?.rating !== null && rating?.rating !== undefined) ? `
      <div class="go-rating">
        <span class="go-r-num">${rating.rating}</span>
        <span class="go-r-delta ${rating.delta >= 0 ? 'up' : 'down'}">${rating.delta >= 0 ? '+' : ''}${rating.delta}</span>
      </div>` : showPendingRating ? `<div class="go-note" role="status">${tr('rating_pending')}</div>
      ${ratingRetryCount >= 3 && !ratingRetryScheduled && !ratingPendingKey
        ? `<button class="go-btn" type="button" id="go-rating-retry">${tr('rating_retry')}</button>` : ''}` : '';
    modal.innerHTML = `
      <div class="go-card">
        <div class="go-emoji">${mode === 'hotseat' ? '🎲' : (didWin ? '🏆' : '×')}</div>
        <h2 class="go-title">${headline}</h2>
        <p class="go-sub">${subline.replace(/[&<>"']/g, escapeHtml)}</p>
        ${gameOverNoticeBlock()}
        ${matchResult}
        ${resultBlock}
        ${ratingBlock}
        ${rematchActionFailed ? `<div class="go-note">${tr('rematch_check_failed')}</div>` : ''}
        ${rematchMarkup()}
      </div>
    `;
    requestAnimationFrame(() => modal.classList.add('show'));
    document.getElementById('go-rating-retry')?.addEventListener('click', () => {
      ratingRetryCount = 0;
      onGameOver();
    });
    document.getElementById('go-again')?.addEventListener('click', requestRematchOrStart);
    document.getElementById('rematch-yes')?.addEventListener('click', acceptRematch);
    document.getElementById('rematch-no')?.addEventListener('click', declineRematch);
    document.getElementById('go-lobby')?.addEventListener('click', async () => {
      if (!claimGameOverAction('lobby')) return;
      if (mode === 'remote' && !(await ensureRemoteFinalStatePublished())) {
        gameOverActionStarted = null;
        renderGameOverModal();
        return;
      }
      await waitForFinishedBotPersistence();
      await waitForResultRating();
      leaveRoomToLobby(true);
    });
  }

  function claimGameOverAction(action) {
    if (gameOverActionStarted) return false;
    gameOverActionStarted = action;
    document.getElementById('go-again')?.setAttribute?.('disabled', '');
    document.getElementById('go-lobby')?.setAttribute?.('disabled', '');
    return true;
  }

  async function requestRematchOrStart() {
    if (mode !== 'remote') {
      if (!claimGameOverAction('again')) return;
      if (mode === 'bot') {
        await waitForFinishedBotPersistence();
        await waitForResultRating();
        startBotGameInNewRoom();
        return;
      }
      startNextGame({ publish: false });
      return;
    }
    if (!(await ensureRemoteFinalStatePublished())) return;
    if (window.NarduRooms?.rematchAction) { await performRemoteRematchAction('request'); return; }
    state.rematch = {
      id: `${Date.now()}-${Math.random()}`,
      status: 'pending',
      requestedBy: playerColor,
      requestedAt: new Date().toISOString(),
    };
    publishRemoteState();
    renderGameOverModal();
  }

  async function acceptRematch() {
    if (mode !== 'remote') return;
    if (!(await ensureRemoteFinalStatePublished())) return;
    if (window.NarduRooms?.rematchAction) { await performRemoteRematchAction('accept'); return; }
    const id = state.rematch?.id || `${Date.now()}-${Math.random()}`;
    state.rematch = {
      ...(state.rematch || {}),
      id,
      status: 'accepted',
      acceptedBy: playerColor,
      acceptedAt: new Date().toISOString(),
    };
    if (isRemoteHost()) {
      startNextGame({ publish: true });
      return;
    }
    await publishRemoteState();
    renderGameOverModal();
  }

  async function declineRematch() {
    if (mode === 'remote') {
      if (!(await ensureRemoteFinalStatePublished())) return;
      if (window.NarduRooms?.rematchAction) {
        if (await performRemoteRematchAction('decline')) leaveRoomToLobby(true);
        return;
      }
      state.rematch = {
        ...(state.rematch || {}),
        status: 'declined',
        declinedBy: playerColor,
        declinedAt: new Date().toISOString(),
      };
      await publishRemoteState();
    }
    leaveRoomToLobby(true);
  }

  function startNextGame({ publish = false, autoStart = true } = {}) {
    if (mode === 'remote' && publish) {
      const token = state.rematch?.id || `${Date.now()}-${Math.random()}`;
      if (rematchRestartToken === token) return;
      rematchRestartToken = token;
    }
    const nextMatchScore = normalizedMatchScore(state.matchScore);
    if (nextMatchScore.target > 0 && Math.max(nextMatchScore.white, nextMatchScore.dark) >= nextMatchScore.target) {
      nextMatchScore.white = 0; nextMatchScore.dark = 0;
    }
    const nextRollMode = manualRollMode() ? 'manual' : 'auto';
    const nextCubeMode = window.NarduCube?.uses(state) === true;
    const previousMatch = state;
    const previousCubeState = nextCubeMode ? { cube: { ...state.cube } } : null;
    const reuseBotRoom = mode === 'bot' && botAnalysisReady && window.NarduCube?.betweenGames?.(state);
    const previousRemoteVersion = remoteVersion, previousBotVersion = botAnalysisVersion;
    nextMatchScore.recordedWinner = null;
    clearRoomSnapshots();
    document.getElementById('game-over')?.remove();
    clearAll();
    schedule(async () => {
      if (state !== previousMatch) return;
      const deferRemoteStart = mode === 'remote' && publish;
      init({
        mode,
        previousMatch,
        matchClockSeconds: previousMatch.matchClock?.seconds || 0,
        roomCode: remoteCode,
        previousRemoteVersion,
        reuseBotRoom,
        previousBotVersion: reuseBotRoom ? previousBotVersion : 0,
        opponent: opponentName,
        opponentRating,
        difficulty: botDifficulty,
        rollMode: nextRollMode,
        doublingCube: nextCubeMode,
        previousCubeState,
        variant,
        playerColor,
        matchScore: nextMatchScore,
        freshGame: true,
        skipRemoteSync: deferRemoteStart,
        skipAutoStart: deferRemoteStart || reuseBotRoom || !autoStart,
      });
      state.rematch = null;
      if (reuseBotRoom) {
        const proposed = state;
        const commit = async () => {
          if (state !== proposed || state.phase !== 'opening') return;
          showMatchProgress();
          const saved = await publishBotAnalysisState({ force: true });
          if (state !== proposed) return;
          if (!saved) { showMatchProgress(commit); return; }
          document.getElementById('match-between')?.setAttribute('hidden', '');
          if (autoStart) ensureAutoProgressAfterExperience(650);
        };
        await commit();
        return;
      }
      if (publish) {
        const proposedEpoch = state.startedAt;
        await publishRemoteState();
        if (window.NarduRooms?.rematchAction && window.NarduRooms?.getGameState) {
          try {
            const current = await window.NarduRooms.getGameState(remoteCode);
            if (current.state && current.state.startedAt !== proposedEpoch) {
              fairDiceError = '';
              applyRemoteState(current.state, current.version);
              receiveRemoteRematch(current.rematchControl);
              startRemoteSync();
              return;
            }
          } catch { /* The ordinary protected read/retry path remains active. */ }
        }
        startRemoteSync();
        ensureAutoProgress(650);
      }
    }, 200);
  }

  function trayRollAnimation() {
    const row = document.getElementById('dice-row');
    if (!row) return Promise.resolve();
    row.classList.add('rolling');
    return new Promise(resolve => {
      setTimeout(() => {
        row.classList.remove('rolling');
        resolve();
      }, 380);
    });
  }

  /* ── event delegation: clicks on .point and bear tracks ── */
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointermove', onPointerMove, { passive: false });
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('blur', cancelActiveDrag);
  window.addEventListener('pagehide', cancelActiveDrag);
  window.addEventListener('scroll', cancelActiveDrag, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelActiveDrag();
    else {
      if (botAnalysisRestoreError !== 'locked') void retryBotAnalysisStartup();
      ensureAutoProgress(350);
    }
  });
  window.addEventListener('online', () => {
    if (botAnalysisRestoreError !== 'locked') void retryBotAnalysisStartup();
    ensureAutoProgress(350);
  });

  // Mobile WebKit needs a click listener inside the document to dispatch
  // taps on empty points. Delegate once to the board, which survives renders.
  document.getElementById('board')?.addEventListener?.('click', e => {
    if (Date.now() < suppressClickUntil) return;
    const point = e.target.closest('[data-point]');
    if (!point) return;
    const number = parseInt(point.dataset.point, 10);
    if (!Number.isNaN(number)) onPointClick(number);
  });

  document.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const copyButton = e.target.closest('[data-copy-hash]');
    if (copyButton) {
      e.preventDefault();
      e.stopPropagation();
      copyHashToClipboard(copyButton.dataset.copyHash, copyButton);
      return;
    }
    const bt = e.target.closest('.bear-track');
    if (bt) {
      const color = bt.classList.contains('white') ? 'white' : 'dark';
      onBearTrackClick(color);
    }
  });

  document.getElementById('bear-btn')?.addEventListener('click', onBearButtonClick);
  document.getElementById('roll-btn')?.addEventListener('click', rollFromButton);
  document.getElementById('undo-btn')?.addEventListener('click', undoLastMove);
  document.getElementById('resign-btn')?.addEventListener('click', requestResignation);
  document.getElementById('resign-flag')?.addEventListener('click', requestResignation);
  document.getElementById('resign-game')?.addEventListener('click', () => confirmResignation('game'));
  document.getElementById('resign-match')?.addEventListener('click', () => confirmResignation('match'));
  document.getElementById('resign-cancel')?.addEventListener('click', () => document.getElementById('match-resign').close());
  document.getElementById('match-next-retry')?.addEventListener('click', () => continuationRetry?.());
  document.getElementById('practice-confirm')?.addEventListener('click', confirmPracticeTurn);
  document.getElementById('turn-confirmation')?.addEventListener('change', event => {
    const enabled = event.currentTarget.checked;
    changeTurnConfirmation(enabled);
    window.NarduApp?.setTurnConfirmation?.(enabled);
  });
  window.NarduApp?.watchTurnConfirmation?.(changeTurnConfirmation);
  document.getElementById('confirm-turn-btn')?.addEventListener('click', confirmTurn);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'u' && e.key !== 'U' && e.key !== 'г' && e.key !== 'Г') return;
    if (e.target.closest('input, textarea, [contenteditable="true"]')) return;
    if (document.getElementById('undo-btn')?.disabled) return;
    e.preventDefault();
    undoLastMove();
  });

  return {
    init,
    getState,
    syncWaitingCube,
    getPracticeStatus,
    setPracticeGuideActive,
    resumePracticeGuide,
    startPracticeBearOff,
    render,
    setRenderer,
    onPointClick,
    publishRemoteState,
    receiveRemoteState,
    receiveMatchClock,
    prepareRoomReload,
    concedeRemoteGameByLobbyExit,
    startBotGameInNewRoom,
    startNextGame,
    resolveBotDifficulty,
    retryBotAnalysisStartup,
    preferredMoveAction,
  };
})();
