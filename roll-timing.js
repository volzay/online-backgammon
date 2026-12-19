/* Local diagnostics. Never read by the dice protocol or included in game state. */
(function (root) {
  'use strict';
  const now = () => root.performance?.now?.() ?? Date.now();
  const key = 'narduh-roll-timings-v1';
  const maxRolls = 256;
  const maxSteps = 256;
  const panel = root.document?.getElementById('roll-timing');
  const selector = panel?.querySelector('[data-timing-roll]');
  let rolls = [], active, phase, phaseStart, started, timer;
  const round = ms => Math.round(Math.max(0, ms) * 100) / 100;
  const safe = action => (...args) => { try { return action(...args); } catch { /* Optional diagnostics. */ } };

  function restore() {
    const params = new URLSearchParams(root.location.search);
    const code = params.get('room') || params.get('game');
    const saved = JSON.parse(root.sessionStorage.getItem(key));
    if (code && Array.isArray(saved) && saved.length && saved.length <= maxRolls &&
        saved.every(r => r?.code === code && Array.isArray(r.steps) && r.steps.length <= maxSteps)) {
      rolls = saved;
      if (panel) panel.hidden = false;
    }
  }
  const flush = safe(() => {
    if (!rolls.length) return;
    // Keep at most one game's recent diagnostics. Never clear unrelated storage.
    let count = rolls.length;
    let data = JSON.stringify(rolls);
    while (data.length > 1500000 && count > 1) {
      count = Math.ceil(count / 2);
      data = JSON.stringify(rolls.slice(-count));
    }
    root.sessionStorage.setItem(key, data);
  });
  const changed = () => {
    if (timer != null) return;
    timer = root.setTimeout(() => {
      timer = null;
      if (panel?.open) safe(render)();
      flush();
    }, 350);
  };
  function append(code, operation, ms, { attempt, status, outcome = 'ok' } = {}) {
    if (!active || active.code !== code || !Number.isFinite(ms) || active.steps.length >= maxSteps) return;
    if (!phase && !['bot.plan', 'wait.endTurn'].includes(operation)) return;
    active.steps.push({ at: new Date().toISOString(), operation, ms: round(ms), outcome,
      ...(Number.isInteger(attempt) ? { attempt } : {}), ...(Number.isInteger(status) ? { status } : {}) });
    changed();
  }
  function record(code, operation, start, options) { append(code, operation, now() - start, options); }
  function server(code, path, attempt, header) {
    if (typeof header !== 'string') return;
    for (const token of header.slice(0, 2048).split(',')) {
      const match = /^([a-zA-Z]{1,32});dur=(\d+(?:\.\d+)?)$/.exec(token.trim());
      if (match) append(code, 'server.' + path + '.' + match[1], Number(match[2]), { attempt });
    }
  }
  function step(next, outcome = 'ok') {
    if (!active) return;
    const time = now();
    if (phase && phase !== 'begin') append(active.code, phase, time - phaseStart, { outcome });
    if (next === 'animation') append(active.code, 'toAnimation', time - started);
    phase = next;
    phaseStart = time;
  }
  function begin(code, gameId, label, color, start) {
    if (rolls.at(-1)?.code !== code || rolls.at(-1)?.gameId !== gameId) rolls = [];
    active = { code, gameId, label, color, roll: null, steps: [] };
    rolls.push(active);
    if (rolls.length > maxRolls) rolls.shift();
    phase = 'begin';
    started = start;
    if (panel) panel.hidden = false;
  }
  function identify(code, request) {
    if (active?.code !== code || !request) return;
    active.roll = request.nonce;
    active.gameId = request.gameId;
    if (request.commitment) active.derivation = request.derivation || 1;
  }
  function finish(code, outcome = 'ok') {
    if (active?.code !== code || !phase) return;
    if (phase !== 'begin') record(code, phase, phaseStart, { outcome });
    record(code, 'total', started, { outcome });
    phase = null;
  }
  function entries(code) {
    return rolls.filter(r => !code || r.code === code).flatMap(({ steps, ...meta }) =>
      steps.map(item => ({ ...meta, ...item })));
  }

  const names = {
    policy: ['Режим проверки', 'Verification policy'], checkpoint: ['Сохранение позиции', 'Checkpoint'],
    proof: ['Получение и проверка', 'Proof exchange'], apply: ['Применение броска', 'Apply roll'],
    commit: ['Подтверждение результата', 'Confirm result'], render: ['Отрисовка', 'Render'],
    readOpening: ['Чтение первого броска', 'Read opening'], openingVerify: ['Проверка первого броска', 'Verify opening'],
    toAnimation: ['До начала анимации', 'Until animation'], animation: ['Анимация', 'Animation'],
    total: ['Всего с анимацией', 'Total with animation'], 'bot.plan': ['Расчёт хода бота', 'Bot planning'],
    'wait.endTurn': ['Ожидание конца хода', 'End-turn wait'],
    retry: ['Пауза перед повтором', 'Retry wait'], timeout: ['нет ответа', 'timeout'],
    error: ['ошибка', 'error'], aborted: ['прервано', 'aborted'], reused: ['повторно', 'reused'],
  };
  function render() {
    const lang = Number(root.document.documentElement.lang === 'en');
    const label = name => names[name]?.[lang] || name;
    const chosen = selector.value;
    const options = rolls.map((r, i) => {
      const option = root.document.createElement('option');
      option.value = String(i);
      const side = r.color === 'white' ? ['Белые', 'White'] : r.color === 'dark' ? ['Тёмные', 'Dark'] : ['Старт', 'Opening'];
      option.textContent = '#' + (r.roll ?? '…') + ' · ' + side[lang] + ' · ' + (r.steps[0]?.at?.slice(11, 19) || '') + ' UTC';
      return option;
    });
    selector.replaceChildren(...options.reverse());
    if (chosen && options.some(item => item.value === chosen)) selector.value = chosen;
    const rows = panel.querySelector('[data-timing-rows]');
    rows.replaceChildren();
    const details = root.document.createElement('details');
    details.className = 'timing-group';
    const title = root.document.createElement('summary');
    title.textContent = lang ? 'Network and server details' : 'Запросы и операции сервера';
    details.append(title);
    for (const item of rolls[Number(selector.value)]?.steps || []) {
      const row = root.document.createElement('div');
      row.className = 'timing-row';
      const name = root.document.createElement('span');
      const duration = root.document.createElement('strong');
      const retry = item.operation.endsWith('.retry');
      name.textContent = (retry ? label('retry') : label(item.operation)) +
        (item.attempt ? ' · ' + item.attempt : '') +
        (item.outcome !== 'ok' ? ' · ' + label(item.outcome) : '');
      duration.textContent = item.ms + (lang ? ' ms' : ' мс');
      row.append(name, duration);
      (Object.hasOwn(names, item.operation) || retry || ['error', 'timeout'].includes(item.outcome) ? rows : details).append(row);
    }
    rows.append(details);
  }

  root.NarduRollTiming = Object.freeze({ now, begin: safe(begin), record: safe(record), server: safe(server),
    get stage() { return phase; }, identify: safe(identify), step: safe(step), finish: safe(finish),
    fail: safe(code => finish(code, 'error')), entries });
  safe(restore)();
  root.addEventListener?.('pagehide', flush);
  if (!panel) return;
  panel.addEventListener('toggle', () => { if (panel.open) render(); });
  selector.addEventListener('change', render);
  panel.querySelector('[data-timing-export]').addEventListener('click', () => {
    const data = new Blob([JSON.stringify(entries(), null, 2)], { type: 'application/json' });
    const link = root.document.createElement('a');
    link.href = URL.createObjectURL(data);
    link.download = 'roll-timings-' + rolls.at(-1).code + '.json';
    link.click();
    root.setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  });
})(window);
