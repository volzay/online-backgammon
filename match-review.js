(() => {
  'use strict';
  // Only the same-origin monitor frame carries already authorised games.
  // A URL by itself never grants access to a room or another player's ledger.
  const monitor = window.frameElement?.monitorGame ? window.frameElement : null;
  const roomGames = monitor && (monitor.monitorGames || [monitor.monitorGame])
    .map((g, i, rows) => NarduMatchReplay.withFullScore(g, rows[i-1]));
  const account = monitor ? null : NarduApp.requireAuth();
  if (!monitor && !account) return;
  const source = window.NarduMatchReviewSource;
  const analyzer = NarduMatchReviewAnalysis.create();
  const $ = id => document.getElementById(id);
  const t = (ru, english) => NarduApp.currentLang() === 'en' ? english : ru;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
  const icons = {
    link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
    back: 'M20 12H4m7-7-7 7 7 7', choose:'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
    theme: 'M21 12a9 9 0 1 1-9-9 7 7 0 0 0 9 9Z',
    first:'M18 5l-8 7 8 7M5 5v14', prev:'M15 5l-7 7 7 7', next:'M9 5l7 7-7 7',
    last:'M6 5l8 7-8 7M19 5v14', play:'M7 4l12 8-12 8Z', pause:'M8 5v14M16 5v14',
    flip:'M3 10a9 9 0 0 1 15-5l2 2m0-5v5h-5M21 14a9 9 0 0 1-15 5l-2-2m0 5v-5h5',
    help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v5m0-9v.4',
    close:'M6 6l12 12M6 18 18 6', scan:'M4 20v-6m6 6V9m6 11V4m5 16H2',
  };
  const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[key]}"/></svg>`;
  function button(id, title, symbol = id, label = '') {
    const element = $(id);
    element.title = title;
    element.setAttribute('aria-label', title);
    element.innerHTML = (symbol ? icon(symbol) : '') + (label ? `<span>${esc(label)}</span>` : '');
  }

  let games = [], game, replay, loading, index = 0, side, after, preview, timer;
  let loadingList = false, listReady = false, queuedResult = '';
  let lastListRead = 0, pickerRefreshDue = false;
  let cache, pending, scanning, statsOpen = false, filter = 'all';
  const signed = n => (n > 0 ? '+' : '') + n.toLocaleString(t('ru-RU','en-GB'), {minimumFractionDigits:1, maximumFractionDigits:1});
  const frame = () => replay.turns[index];
  const timestamp = at => Number(at) || Date.parse(at || '');
  const variant = v => v === 'short' ? t('Короткие нарды','Backgammon') : v === 'long' ? t('Длинные нарды','Long narde') : t('Нарды','Narde');
  const opponent = g => (g.mode === 'bot' ? NarduApp.botDisplayName(g.opponent) || t('Бот','Bot') : g.opponent) || t('Соперник','Opponent');
  const player = (c, g = game) => g.playerColor ? (c === g.playerColor ? g.playerName || t('Вы','You') : opponent(g)) : c === 'white' ? t('Белые','White') : t('Тёмные','Dark');
  const token = c => `<i class="piece ${c === 'white' ? 'light' : 'dark'}" aria-hidden="true"></i>`;
  const date = g => g.ts ? new Date(g.ts).toLocaleString(t('ru-RU','en-GB'), { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
  function result(g) {
    if (monitor) return `<span class="outcome win">${t('Победитель', 'Winner')} · ${esc(player(g.winner, g))}</span>`;
    if (typeof g.didWin !== 'boolean') return '';
    return `<span class="outcome ${g.didWin ? 'win' : 'loss'}">${g.didWin ? t('Победа','Win') : t('Поражение','Loss')}</span>`;
  }
  function notation(moves) {
    return moves.map(m => {
      const from = m.from === 25 || m.from === -1 ? t('бар','bar') : Number(m.from);
      return `${from}/${m.to ? Number(m.to) : t('снят','off')}${m.hit ? '*' : ''}`;
    }).join('  ') || t('Пропуск','Pass');
  }
  const dice = turn => `<span class="review-dice" aria-label="${turn.dice.join('–')}">${turn.dice.map(n => `<i>${Number(n)}</i>`).join('')}</span>`;
  function init() {
    document.title = t('Разбор партий · Нарды','Game review · Narde');
    $('back').insertAdjacentHTML('beforeend', icon('back') + `<span>${t('Личный кабинет','My account')}</span>`);
    $('back').title = t('Вернуться к истории партий','Back to game history');
    $('back').setAttribute('aria-label', $('back').title);
    if (monitor) {
      $('back').innerHTML = icon('back') + `<span>${t('На монитор','Monitor')}</span>`;
      $('back').title = t('Вернуться на монитор','Return to monitor');
      $('back').setAttribute('aria-label', $('back').title);
      $('back').href = 'homegate.html';
      $('back').onclick = event => {
        event.preventDefault();
        window.frameElement.closest('dialog').close();
      };
      $('choose').hidden = !(monitor.monitorGames?.length > 1);
      $('search').hidden = true;
    }
    const choose = t('Выбрать партию','Choose game');
    button('choose', choose, 'choose', choose);
    button('theme', t('Сменить тему','Switch theme'));
    button('language', t('English','Русский'), null, t('EN','RU'));
    $('pick-title').textContent = choose;
    $('search').placeholder = t('Соперник, код комнаты или вид нард','Opponent, room code or variant');
    $('search').setAttribute('aria-label', $('search').placeholder);
    for (const id of ['close-picker','close-help']) button(id, t('Закрыть','Close'), 'close');
    button('first',t('Первый ход','First turn'));
    button('prev',t('Предыдущий ход','Previous turn'));
    button('next',t('Следующий ход','Next turn'));
    button('last',t('Последний ход','Last turn'));
    button('flip',t('Перевернуть доску','Flip board'));
    button('help',t('Как читать разбор','How to read this review'));
    $('help-title').textContent = $('help').title;
    $('notes').innerHTML = `<p>${t('Выберите ход в списке или используйте стрелки на клавиатуре. «До хода» показывает путь шашек, «После» показывает результат выбранного варианта.', 'Choose a turn or use the arrow keys. Before shows the path of the checkers. After shows the resulting position.')}</p>
      <p>${t('Звёздочка означает удар. Зелёные стрелки показывают сыгранный ход, золотые — альтернативу.', 'An asterisk means a hit. Green arrows show the played move and gold arrows show a different line.')}</p>
      <p>${t('Движок сравнивает позиции, доступные при этом броске. Ходы с одинаковым итогом объединены. Меньший номер означает более высокую оценку. При равной оценке места совпадают.', 'The engine ranks distinct positions reachable with this roll. Equal scores share a rank. A lower number is better.')}</p>
      <p>${t('Оценка учитывает только позицию сразу после хода. Она не предсказывает победителя и не учитывает будущие броски. Решения по кубу показаны без оценки.', 'This static evaluation looks only at the resulting position. It does not predict the winner or use future rolls. Cube decisions are listed without rankings.')}</p>
      <p>${t('«Разобрать все» проверяет ходы обоих игроков на этом устройстве. Статистика обновляется по мере расчёта.', 'Analyse all checks both players’ turns on this device. Statistics update as results arrive.')}</p>`;
    $('before').textContent = t('До хода','Before');
    $('after').textContent = t('После','After');
    $('turns-tab').textContent = t('Ходы','Turns');
    $('stats-tab').textContent = t('Статистика','Stats');
    $('all').textContent = t('Все ходы','All turns');
    $('key').textContent = t('Ключевые','Key turns');
    $('differences').textContent = t('Другой выбор','Different choice');
    $('columns').innerHTML = `<span>№</span><span></span><span>${t('Кости','Dice')}</span><span>${t('Ход','Move')}</span><span>${t('Удача','Luck')}</span><span>${t('Место','Rank')}</span>`;
    $('notes').insertAdjacentHTML('beforeend', `<p>${t('Ключевые ходы включают удары, пропуски, первое снятие у каждой стороны, смену лидера по пипсам, решения по кубу и последний ход. «Другой выбор» показывает оценённые ходы, для которых движок нашёл вариант сильнее.', 'Key turns include hits, passes, the first bear-off on each side, changes in the pip leader, cube decisions and the last turn. Different choice shows evaluated turns with a higher-ranked option.')}</p>
      <p>${t('Удача в пипсах показывает, как бросок изменил возможность оторваться или догнать соперника. Из максимального улучшения разницы пипсов при этом броске вычитается среднее по всем возможным броскам из той же позиции. Учитываются удары и пропуски. Эта величина не измеряет шансы на победу.', 'Pip luck compares the maximum pip swing available on this roll with the mean maximum over all possible rolls from the same position, including hits and passes. It measures distance, not winning chances.')}</p>
      ${monitor ? '' : `<p>${t('Ссылка на ход открывается только в вашем аккаунте. Гостю она доступна в этом браузере до выхода.', 'Turn links are private to your account. Guest links only work in this browser until sign-out.')}</p>`}`);
  }
  function matchScore(g) {
    const score = g.matchScore;
    if (!(score?.target > 0) || !Number.isInteger(score.white) || !Number.isInteger(score.dark)) return '';
    return `${t('Белые','White')} ${score.white}–${score.dark} ${t('Тёмные','Dark')}`;
  }
  function showGames() {
    const q = $('search').value.toLowerCase().trim();
    $('games').innerHTML = games.map((g, i) => {
      if (monitor) {
        return `<button class="monitor-game" data-game="${i}" aria-current="${g.resultKey === monitor.monitorGame.resultKey}">
          <span><strong>${t('Партия','Game')} ${i+1}</strong> · ${date(g)}
          <small>${matchScore(g)}</small></span>${result(g)}${icon('next')}</button>`;
      }
      const title = opponent(g);
      if (![title,g.roomCode,variant(g.variant),date(g)].join(' ').toLowerCase().includes(q)) return '';
      return `<button data-game="${i}" aria-current="${!!game && source.keyFor(g) === source.keyFor(game)}">
        <span><strong>${esc(title)}</strong> · ${variant(g.variant)}
        <small>${date(g)} ${esc(g.roomCode)}</small></span>${result(g)}${icon('next')}</button>`;
    }).join('') || `<p>${t('Партий не найдено','No games found')}</p>`;
  }
  function issueMessage(issue) {
    switch (issue) {
      case 'no-history': return t('Сохранился только результат партии. Для разбора нужен журнал ходов.', 'Only the game result was saved. Review needs a move log.');
      case 'missing-opening': return t('В журнале нет начала партии. Восстановить позицию невозможно.', 'The opening turns are missing. The position cannot be reconstructed.');
      case 'unknown-variant': return t('В журнале не указан вид нард.', 'This record has no game variant.');
      case 'final-mismatch': return t('Итоговая позиция в журнале расходится с сохранённым результатом.', 'The replay and the saved result differ.');
      case 'incomplete-turn': return t('Последний ход записан частично. Для него оценка недоступна.', 'The last turn is incomplete and cannot be evaluated.');
      case 'unfinished': return t('Конец партии не записан. Показаны доступные ходы.', 'The ending is missing. Showing the available turns.');
      default: return t('В журнале есть расхождение с правилами. Разбор остановлен на последнем корректном ходе.', 'The log conflicts with the rules. Replay stops at the last valid turn.');
    }
  }
  function notice(message, retry = false) {
    $('notice').hidden = !message;
    $('notice').textContent = message;
    if (retry) $('notice').insertAdjacentHTML('beforeend', `<button id="retry">${t('Повторить','Retry')}</button>`);
  }
  async function load() {
    stop();
    listReady = false;
    loading?.abort();
    loading = new AbortController();
    const { signal } = loading;
    analyzer.cancel();
    pending = null;
    scanning = false;
    game = replay = null;
    $('bookmark').hidden = true;
    $('workspace').hidden = true;
    $('choose').disabled = true;
    notice(t('Загружаем партию…','Loading game…'));
    try {
      const entries = monitor ? roomGames
        : games.length ? games : await source.loadGames({summariesOnly:true});
      if (signal.aborted) return;
      if (!monitor && !games.length) lastListRead = Date.now();
      games = entries;
      $('choose').disabled = !games.length;
      const params = new URLSearchParams(location.search);
      const entry = monitor ? games.find(g => g.resultKey === monitor.monitorGame.resultKey)
        : source.findGame(games, params.get('gameMatchId'));
      if (monitor && games.length > 1) {
        const count = `${games.indexOf(entry)+1}/${games.length}`;
        button('choose', `${t('Выбрать партию','Choose game')} · ${count}`, 'choose', t('Партия','Game'));
        $('choose').append(count);
      }
      if (!entry) {
        notice(!games.length ? t('Здесь появятся новые партии после завершения игры. Прошлые результаты остаются в личном кабинете.', 'New games will appear here once finished. Past results remain in your account.')
          : t('Для этой партии разбор недоступен. Выберите новую партию.', 'Review is unavailable for this game. Choose a new game.'));
        return;
      }
      const selected = monitor ? entry : await source.loadGame(entry);
      if (signal.aborted) return;
      const record = await NarduMatchReplay.buildAsync(selected, {signal});
      if (signal.aborted) return;
      game = selected;
      replay = record;
      if (record.variant) entry.variant = record.variant;
      if (game.roomCode) entry.roomCode = game.roomCode;
      $('workspace').hidden = false;
      $('viewer').parentElement.hidden = !record.turns.length;
      const summary = NarduApp.gameResultSummary(game);
      const points = summary.points && typeof game.didWin === 'boolean' ? (game.didWin ? summary.points+'–0' : '0–'+summary.points) : '';
      const score = monitor ? matchScore(game) || points : points;
      $('meta').innerHTML = `<strong>${variant(record.variant)}</strong>${result(game)}
        <span>${esc(score)} ${esc(summary.reason)}</span>${game.roomCode ? `<span class="code">${esc(game.roomCode)}</span>` : ''}<time>${date(game)}</time>`;
      notice(record.issue ? issueMessage(record.issue) : record.turns.length ? '' : t('Партия завершилась до первого хода.', 'The game ended before the first turn.'));
      if (!record.turns.length) return;
      cache = new Map();
      filter = 'all';
      index = 0;
      $('bookmark').hidden = Boolean(monitor);
      $('stats').scrollTop = 0;
      side = game.playerColor || 'white';
      $('timeline').max = record.turns.length;
      renderTurns();
      tab(false);
      selectTurn(Number(params.get('turn') || 1) - 1);
    } catch (error) {
      if (signal.aborted) return;
      notice(t('Не удалось загрузить журнал. Проверьте подключение и вход в аккаунт.', 'Could not load the game. Check your connection and account.'), true);
    } finally {
      if (!signal.aborted) {
        listReady = true;
        flushQueuedRefresh();
      }
    }
  }
  // Another device may finish a game while this tab is open. Refresh just
  // the summaries, leaving the current turn, scan and filters intact.
  async function refreshList() {
    if (!listReady || loadingList || document.hidden || !currentPlayer()) return;
    const request = loading;
    const saved = queuedResult;
    const readList = saved || pickerRefreshDue;
    queuedResult = '';
    pickerRefreshDue = false;
    loadingList = true;
    try {
      const latestKey = games.length ? source.keyFor(games[0]) : '';
      const next = await source.loadGames({
        summariesOnly: true, refresh: { userId: account.id, latestKey: readList ? undefined : latestKey },
      });
      if (request !== loading) {
        // Selection changed while the list was loading. Replay a notification
        // against the new selection only if the result is still missing.
        queuedResult ||= saved;
        return;
      }
      if (!next || request.signal.aborted || !currentPlayer()) return;
      lastListRead = Date.now();
      pickerRefreshDue = false;
      if (games.length === next.length && games.every((g,i) => source.keyFor(g) === source.keyFor(next[i]))) return;
      const previous = new Map(games.map(g => [source.keyFor(g), g]));
      games = next.map(g => previous.get(source.keyFor(g)) || g);
      $('choose').disabled = games.length === 0;
      if ($('picker').open) showGames();
      if (!game && games.length) return load();
    } catch {
      // Keep the last readable list when a background refresh is offline.
    } finally {
      loadingList = false;
      flushQueuedRefresh();
    }
  }
  function currentPlayer() {
    if (monitor || !account?.id || account.guest) return false;
    const user = NarduApp.getUser();
    return user?.id === account.id && !user.guest;
  }
  function flushQueuedRefresh() {
    if (queuedResult && games.some(g => source.keyFor(g) === queuedResult)) queuedResult = '';
    if (queuedResult || pickerRefreshDue) return refreshList();
  }
  function refreshPicker() {
    // A delayed submission may be older than the newest finished game.
    // Reconcile on explicit opens only, never on a timer in an idle picker.
    pickerRefreshDue = Date.now() - lastListRead >= 30000;
    return refreshList();
  }
  function resultSaved({ userId, resultKey }) {
    if (!currentPlayer() || account.id !== userId || !resultKey || games.some(g => source.keyFor(g) === resultKey)) return;
    queuedResult = resultKey;
    return refreshList();
  }
  function playerBar(c,state) {
    const active = frame().color === c;
    return `${token(c)}<strong>${esc(player(c))}</strong>${active ? `<b>${t('Ход','Turn')}</b>` : ''}
      <span>${t('Снято','Off')} <strong>${state.off[c]}</strong></span>
      <span>${t('Пипсы','Pips')} <strong>${NarduGame.pipsFor(state,c)}</strong></span>`;
  }
  function board() {
    const turn = frame();
    const line = preview ? cache.get(index).alternatives[preview - 1] : turn;
    const state = after ? line.after : turn.before;
    $('north').innerHTML = playerBar(NarduGame.opponentOf(side), state);
    $('south').innerHTML = playerBar(side,state);
    $('position').innerHTML = NarduReviewBoard.render({state,side,turn,after,moves:line.moves,alternative:!!preview});
    $('position').setAttribute('aria-label', [player(turn.color), turn.dice.join('–'), notation(line.moves), $(after?'after':'before').textContent].join(', '));
    $('before').setAttribute('aria-pressed', String(!after));
    $('after').setAttribute('aria-pressed', String(after));
    $('counter').innerHTML = `${t('Ход','Turn')} <b>${index+1}</b> / ${replay.turns.length}`;
    $('timeline').value = index + 1;
    $('first').disabled = $('prev').disabled = index === 0;
    $('next').disabled = $('last').disabled = index === replay.turns.length - 1;
  }
  function evaluation() {
    const turn = frame(), data = cache.get(index);
    $('move-title').innerHTML = `${t('Ход','Turn')} ${index+1} ${dice(turn)} <span>${esc(player(turn.color))}</span>`;
    const label = t('Сыграно','Played');
    let note;
    if (!turn.complete) note = t('Неполная запись хода','Incomplete turn');
    else if (turn.pass) note = t('Нет допустимых ходов','No legal moves');
    else if (!data) note = t('Сравниваем позиции…','Comparing positions…');
    else if (data.error) note = t('Оценка недоступна','Evaluation unavailable');
    else if (data.status === 'forced') note = t('Единственная позиция','Only possible position');
    else if (data.played.rank === 1) note = t('Лучший ход по оценке движка','Top engine choice');
    else note = t('Есть более сильный ход','Stronger move available');
    const choices = data?.played ? [data.played, ...data.alternatives] : [turn];
    const current = choices[preview];
    const rank = data?.played ? `${data.played.rank} ${t('из','of')} ${data.total}` : '';
    const metrics = current.rank ? [
      replay.variant === 'short' ? `${t('Удары','Hits')} ${current.hits}` : '',
      replay.variant === 'short' ? `${t('Одиночные','Blots')} ${current.blots}` : '',
      `${t('Пунктов подряд','Consecutive points')} ${current.prime}`, current.borneOff ? `${t('Снято','Off')} +${current.borneOff}` : '',
    ].filter(Boolean).join(' · ') : '';
    $('analysis').innerHTML = `<div class="verdict">${note}<strong>${rank}</strong></div>` +
      choices.map((row,i) => `<button data-line="${i}" aria-pressed="${preview===i}">
        <span>${!i ? label : row.rank === 1 ? t('Лучший','Best') : t('Вариант','Option')}</span>
        <code>${notation(row.moves)}</code><b>${row.rank ? '№' + row.rank : ''}</b></button>`).join('') +
      (data?.error ? `<button id="retry-eval">${t('Повторить анализ','Retry analysis')}</button>` : '') +
      `<div class="metrics">${metrics}</div>` +
      (data?.luck ? `<div class="roll-detail">${t('Удача по пипсам','Pip luck')} <b>${signed(data.luck.delta)}</b> · ${t('доступно','available')} ${data.luck.gain} · ${t('в среднем','average')} ${data.luck.expected.toFixed(1).replace('.',t(',','.'))}</div>` : '');
  }
  function eventText(event) {
    const types = {
      offer:t('Удвоение','Double'), take:t('Куб принят','Take'), drop:t('Отказ от куба','Drop'),
      resign:t('Сдача','Resignation'), leave:t('Выход','Left game'), networkLoss:t('Разрыв связи','Disconnected'),
      timeout:t('Время истекло','Timeout'), adminClosed:t('Партия закрыта','Game closed'),
    };
    return `<div class="event">${event.color ? token(event.color) : ''}${types[event.type] || ''} ${event.value ? '×' + Number(event.value) : ''}</div>`;
  }
  function renderTurns() {
    const events = n => replay.events.filter(e => e.turn === n).map(eventText).join('');
    $('turns').innerHTML = replay.turns.map((turn,i) => events(turn.number) +
      `<button data-turn="${i}" class="journal-row" aria-label="${esc(player(turn.color))}, ${turn.number}, ${turn.dice.join('–')}, ${notation(turn.moves)}">
        <small>${turn.number}</small>${token(turn.color)}${dice(turn)}
        <code>${notation(turn.moves)}</code><span class="luck"></span><b></b></button>`).join('') + events(replay.turns.length+1) +
        '<p id="no-turns" hidden></p>';
    applyFilter();
  }
  function isKey(turn) {
    const {before,after,color} = turn;
    const lead = state => Math.sign(NarduGame.pipsFor(state,'dark') - NarduGame.pipsFor(state,'white'));
    return turn.pass || turn.moves.some(m => m.hit) || turn.number === replay.turns.length
      || (before.off[color] === 0 && after.off[color] > 0)
      || lead(before) !== lead(after) || replay.events.some(e => e.turn === turn.number);
  }
  function applyFilter() {
    for (const id of ['all','key','differences']) $(id).setAttribute('aria-pressed',String(id === filter));
    const list = $('turns');
    let visible = 0;
    list.querySelectorAll('[data-turn]').forEach(row => {
      const i = Number(row.dataset.turn);
      row.hidden = filter === 'key' ? !isKey(replay.turns[i])
        : filter === 'differences' && !(cache.get(i)?.played?.rank > 1);
      if (!row.hidden) visible++;
    });
    list.querySelectorAll('.event').forEach(el => { el.hidden = filter === 'differences'; });
    $('no-turns').hidden = !!visible;
    $('no-turns').textContent = scanning ? t('Сравниваем ходы…','Comparing turns…') : t('Среди оценённых ходов расхождений нет.','No differences among evaluated turns.');
  }
  function highlightTurn() {
    const list = $('turns');
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const active = list.querySelector(`[data-turn="${index}"]`);
    active.setAttribute('aria-current','true');
    if (!statsOpen && !active.hidden) {
      const top = active.offsetTop, end = top + active.offsetHeight;
      if (top < list.scrollTop || end > list.scrollTop + list.clientHeight || index === 0) {
        const rows = Math.floor(list.clientHeight / active.offsetHeight);
        list.scrollTop = top - Math.floor(rows / 2) * active.offsetHeight;
      }
    }
  }
  function drawPlot() {
    // Pip lead after each turn, always in the same orientation even when the board is flipped.
    const points = replay.turns.map(({after}) => NarduGame.pipsFor(after,'dark') - NarduGame.pipsFor(after,'white'));
    const max = Math.max(1,...points.map(Math.abs));
    const x = i => (i * 320 / Math.max(1,points.length-1)).toFixed(1);
    const y = n => (46 - 40 * n/max).toFixed(1);
    const value = points[index];
    const title = t('Преимущество по пипсам после хода','Pip lead after turn');
    const label = value ? token(value>0?'white':'dark')+' '+esc(player(value>0?'white':'dark'))+' +'+Math.abs(value) : t('Поровну','Level');
    $('plot').innerHTML = `<div>${title} ${index+1} <strong>${label}</strong></div>
      <svg viewBox="0 0 320 92" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 46H320" stroke="var(--line)" stroke-dasharray="4 3"/>
        <polyline points="${points.map((n,i)=>x(i)+','+y(n)).join(' ')}" fill="none" stroke="var(--mint)" stroke-width="1.8"/>
        <path d="M${x(index)} 0V92" stroke="var(--accent)"/>
        <circle cx="${x(index)}" cy="${y(value)}" r="4" fill="var(--accent)"/>
      </svg>`;
  }
  $('plot').onclick = event => {
    const svg = event.target.closest('svg');
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    selectTurn(Math.round((event.clientX - rect.left) / rect.width * (replay.turns.length-1)));
  };
  function statistics() {
    const colors = ['white','dark'];
    const values = colors.map(color => {
      const turns = replay.turns.filter(r => r.color === color);
      const ranked = turns.map(r => cache.get(r.number-1)).filter(r => r?.status === 'ok');
      const luck = turns.map(r => cache.get(r.number-1)?.luck).filter(Boolean);
      return [turns.length, turns.filter(r => r.dice[0] === r.dice[1]).length, turns.filter(r => r.pass).length,
        replay.variant === 'short' ? turns.flatMap(r => r.moves).filter(m => m.hit).length : turns.flatMap(r => r.moves).filter(m => m.from === (color === 'white' ? 24 : 12)).length,
        turns.reduce((n,r) => n + r.moves.filter(m => !m.to).length,0),
        luck.length ? signed(luck.reduce((total,row) => total + row.delta,0)) : '—',
        ranked.length ? ranked.filter(r => r.played.rank === 1).length + ' / ' + ranked.length : '—'];
    });
    const labels = [t('Ходы','Turns'), t('Дубли','Doubles'), t('Пропуски','Passes'),
      replay.variant === 'short' ? t('Удары','Hits') : t('С головы','Off the head'), t('Снятые шашки','Borne off'),
      t('Удача, пипсы¹','Pip luck¹'), t('Лучшие ходы¹','Top choices¹')];
    const other = [...cache].filter(([,v]) => v.played?.rank > 1).map(([i]) => i).sort((a,b) => a-b);
    const element = $('totals');
    element.innerHTML = `<table><thead><tr><th></th>${colors.map(c=>`<th>${token(c)} ${esc(player(c))}</th>`).join('')}</tr></thead>
      <tbody>${labels.map((label,j) => `<tr><th>${label}</th><td>${values[0][j]}</td><td>${values[1][j]}</td></tr>`).join('')}</tbody></table>
      <p>¹ ${t('По разобранным ходам. Удача суммируется. Доля лучших ходов учитывает только ходы с выбором позиции.','Based on analysed turns. Luck is summed. The top choice ratio excludes forced turns.')}</p>` +
      (other.length ? `<strong>${t('Где движок предлагает другой ход','Different engine choices')}</strong><div>${other.map(i =>
        `<button data-turn="${i}" aria-current="${i===index}">${token(replay.turns[i].color)} ${i+1}</button>`).join('')}</div>` : '');
  }
  function tab(stats) {
    statsOpen = stats;
    $('turns').hidden = stats;
    $('columns').hidden = $('filters').hidden = stats;
    $('stats').hidden = !stats;
    $('turns-tab').setAttribute('aria-pressed',String(!stats));
    $('stats-tab').setAttribute('aria-pressed',String(stats));
    if (stats) { statistics(); drawPlot(); }
    else if (frame()) highlightTurn();
  }

  // At most one worker request. Prioritise the selected turn over a background scan.
  function schedule() {
    if (!replay?.turns.length) return;
    const available = replay.turns.filter(r => r.complete);
    const missing = available.find(turn => !cache.has(turn.number-1));
    const failed = [...cache.values()].filter(r => r.error).length;
    if (!missing && scanning) {
      scanning = false;
      if (filter === 'differences') applyFilter();
    }
    const label = scanning ? `${cache.size} / ${available.length}` : missing ? t('Разобрать все','Analyse all')
      : failed ? t('Повторить','Retry') : t('Готово','Done');
    button('scan',scanning ? t('Приостановить','Pause analysis') : label, scanning ? 'pause' : 'scan',label);
    $('scan').disabled = !missing && !failed;
    const next = frame().complete && !cache.has(index) ? index : scanning ? missing.number-1 : -1;
    if (pending?.index === next && !document.hidden) return;
    analyzer.cancel();
    pending = null;
    if (next < 0 || document.hidden) return;
    const job = pending = { index:next };
    analyzer.analyze(replay.turns[next]).catch(() => ({error:true})).then(data => {
      if (pending !== job) return;
      pending = null;
      cache.set(next,data);
      if (data.error) scanning = false;
      const marker = $('turns').querySelector(`[data-turn="${next}"] b`);
      if (data.luck) {
        marker.previousElementSibling.textContent = signed(data.luck.delta);
        marker.previousElementSibling.classList.add(data.luck.delta > 0 ? 'win' : data.luck.delta < 0 ? 'loss' : 'even');
      }
      if (data.status === 'ok') {
        marker.textContent = `№${data.played.rank}`;
        marker.className = data.played.rank === 1 ? 'win' : 'different';
      } else marker.textContent = data.error ? '!' : '–';
      if (next === index) {
        evaluation();
        highlightTurn();
      }
      if (filter === 'differences') applyFilter();
      if (statsOpen && (!scanning || cache.size%5 === 0 || cache.size === available.length)) statistics();
      schedule();
    });
  }
  function selectTurn(i, autoplay = false) {
    if (!autoplay) stop();
    index = Math.max(0, Math.min(Number.isInteger(i) ? i : 0, replay.turns.length-1));
    after = false;
    preview = 0;
    const elapsed = timestamp(frame().at) - timestamp(game.startedAt || replay.turns[0].at);
    const clock = Number.isFinite(elapsed) && elapsed >= 0 && frame().at
      ? ' · ' + Math.floor(elapsed/60000) + ':' + String(Math.floor(elapsed/1000)%60).padStart(2,'0') : '';
    const linkText = t('Ссылка на ход','Turn link');
    if (!monitor) {
      button('bookmark', linkText + ' ' + (index + 1) + clock, 'link', linkText + clock);
      $('bookmark').href = source.href(game) + '&turn=' + (index+1);
    }
    board();
    evaluation();
    highlightTurn();
    if (statsOpen) { statistics(); drawPlot(); }
    schedule();
  }
  function stop() {
    clearInterval(timer);
    timer = null;
    button('play',t('Воспроизвести','Play'));
  }
  function play() {
    if (timer) return stop();
    if (index === replay.turns.length-1 || preview) selectTurn(preview ? index : 0);
    button('play', t('Пауза','Pause'), 'pause');
    timer = setInterval(() => {
      if (!after) {
        after = true;
        board();
      } else if (index + 1 < replay.turns.length) selectTurn(index+1,true);
      else stop();
    },1100);
  }
  function openDialog(id) {
    stop();
    $(id).showModal();
  }
  $('choose').onclick = () => {
    $('search').value = '';
    showGames();
    openDialog('picker');
    if (monitor) $('games').querySelector('[aria-current=true]')?.focus();
    else refreshPicker();
  };
  $('help').onclick = () => openDialog('explanation');
  $('close-picker').onclick = () => $('picker').close();
  $('close-help').onclick = () => $('explanation').close();
  $('search').oninput = showGames;
  $('bookmark').onclick = async e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !navigator.clipboard?.writeText) return;
    e.preventDefault();
    const link = $('bookmark');
    const url = link.href;
    try {
      await navigator.clipboard.writeText(url);
      if (link.href !== url) return;
      const previous = link.innerHTML;
      button('bookmark',t('Ссылка скопирована','Link copied'),'link',t('Скопировано','Copied'));
      setTimeout(() => {
        if (link.href !== url) return;
        link.innerHTML = previous;
        link.title = t('Ссылка на ход','Turn link')+' '+(index+1);
        link.setAttribute('aria-label',link.title);
      },1500);
    } catch { location.assign(url); }
  };
  $('games').onclick = e => {
    const el = e.target.closest('[data-game]');
    if (!el) return;
    $('picker').close();
    if (monitor) {
      monitor.monitorGame = games[el.dataset.game];
      history.replaceState(null, '', '?monitor=1');
    } else history.pushState(null,'',source.href(games[el.dataset.game]));
    load();
  };
  $('theme').onclick = () => NarduApp.applyTheme(NarduApp.currentTheme() === 'night' ? 'day' : 'night');
  $('language').onclick = () => {
    NarduApp.applyLang(t('en','ru'));
    const url = new URL(location.href);
    if (frameSafe()) {
      if (!monitor) url.searchParams.set('gameMatchId',source.keyFor(game));
      url.searchParams.set('turn',index+1);
    }
    location.replace(url.href);
  };
  $('notice').onclick = e => { if (e.target.id === 'retry') load(); };
  $('analysis').onclick = e => {
    if (e.target.id === 'retry-eval') {
      cache.delete(index);
      selectTurn(index);
      return;
    }
    const el = e.target.closest('[data-line]');
    if (!el) return;
    stop();
    preview = Number(el.dataset.line);
    board();
    evaluation();
    $('analysis').querySelector(`[data-line="${preview}"]`).focus({preventScroll:true});
  };
  $('first').onclick = () => selectTurn(0);
  $('prev').onclick = () => selectTurn(index-1);
  $('next').onclick = () => selectTurn(index+1);
  $('last').onclick = () => selectTurn(replay.turns.length-1);
  $('play').onclick = play;
  $('timeline').oninput = () => selectTurn(Number($('timeline').value)-1);
  $('flip').onclick = () => { side = NarduGame.opponentOf(side); board(); };
  for (const id of ['before','after']) $(id).onclick = () => { stop(); after = id === 'after'; board(); };
  $('turns-tab').onclick = () => tab(false);
  $('stats-tab').onclick = () => tab(true);
  for (const id of ['key','all','differences']) $(id).onclick = () => {
    filter = id;
    if (id === 'differences') { scanning = true; schedule(); }
    applyFilter();
    highlightTurn();
  };
  for (const id of ['turns','stats']) $(id).onclick = e => {
    const el = e.target.closest('[data-turn]');
    if (!el) return;
    selectTurn(Number(el.dataset.turn));
    const viewer = $('viewer');
    const panel = viewer.nextElementSibling;
    if (panel.scrollTop) panel.scrollTop = 0;
    if (viewer.getBoundingClientRect().top < 0) viewer.scrollIntoView({block:'start'});
  };
  $('scan').onclick = () => {
    for (const [i,row] of cache) if (row.error) cache.delete(i);
    scanning = !scanning;
    schedule();
  };
  function frameSafe() { return !!replay?.turns.length; }
  document.addEventListener('keydown', e => {
    if (monitor && e.key === 'Escape' && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      window.frameElement.closest('dialog').close();
      return;
    }
    if (!frameSafe() || e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input,dialog')) return;
    const step = { ArrowRight:1,ArrowLeft:-1 }[e.key];
    if (step) { e.preventDefault(); selectTurn(index + step); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else refreshList();
    schedule();
  });
  if (!monitor && !account.guest) {
    NarduApp.onGameResultSaved?.(resultSaved);
    window.addEventListener('focus', refreshList);
    setInterval(() => {
      if (!document.hidden && (!games.length || $('picker').open)) refreshList();
    }, window.NarduSupabase?.configured?.() ? 5000 : 15000);
  }
  window.addEventListener('storage', () => {
    if (!monitor && NarduApp.getUser()?.id !== account.id) location.reload();
  });
  window.addEventListener('popstate', load);
  window.addEventListener('pagehide', () => { stop(); analyzer.cancel(); pending = null; });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    if (!monitor && NarduApp.getUser()?.id !== account.id) return location.reload();
    if (currentPlayer()) {
      refreshList();
      schedule();
      return;
    }
    games = [];
    load();
  });
  init();
  load();
})();
