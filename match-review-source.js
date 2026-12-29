/* A review is available only if the result was marked at creation.
   Never reconstruct an older match from room state or the profile cache. */
window.NarduMatchReviewSource = (function () {
  'use strict';

  const guestKey = 'narduh-review-guest-v1';
  const user = () => window.NarduApp?.getUser?.();
  const initialOwner = user()?.id;
  const owners = new WeakMap();
  const color = value => value === 'white' || value === 'dark' ? value : '';
  const variants = ['long', 'short'];
  const resultPattern = /^(\d+):(white|dark):(normal|mars|koks)$/;
  const list = value => Array.isArray(value) ? value : [];
  function time(value) {
    const ts = Number(value) || Date.parse(value || '');
    return Number.isFinite(ts) && ts > 0 && ts <= 8640000000000000 ? ts : 0;
  }

  function keyFor(game) {
    return game?.reviewVersion === 1 && typeof game.resultKey === 'string' ? game.resultKey : '';
  }

  function href(game) {
    const key = keyFor(game);
    return key ? 'match-review.html?gameMatchId=' + encodeURIComponent(key) : '';
  }

  function findGame(games, id) {
    if (!id) return games.find(keyFor) || null;
    const matches = games.filter(game => keyFor(game) === id);
    return matches.length === 1 ? matches[0] : null;
  }

  function matchesResult(final, parts, code) {
    if (code && final.roomCode && code !== final.roomCode) return false;
    if (list(final.history).length && (!parts || !final.finishedAt)) return false;
    if (!parts) return true;
    return (!final.finishedAt || time(final.finishedAt) === Number(parts[1]))
      && (!final.winner || final.winner === parts[2])
      && (!final.resultType || final.resultType === parts[3]);
  }

  function normalise(row, account) {
    const resultKey = row.result_key || row.resultKey || '';
    const parts = resultPattern.exec(resultKey);
    let score = row.score || null;
    const final = score?.finalState;
    const code = row.room_code || row.roomCode || score?.roomCode;
    if (final && !matchesResult(final, parts, code)) {
      // A stale embedded board must never override the selected result.
      score = { ...score, finalState: undefined };
    }
    const state = score?.finalState || row;
    const history = list(row.history).length ? row.history : list(state.history);
    const proof = history.find(event => event?.fairDiceProof?.request)?.fairDiceProof
      || history.find(event => event?.fairDiceProof?.sourceRolls)?.fairDiceProof.sourceRolls[0];
    const variant = [state.variant, row.variant, proof?.request?.variant].find(v => variants.includes(v)) || null;
    const winner = color(row.winner || state.winner || parts?.[2]);
    const didWin = row.did_win ?? row.didWin;
    const playerColor = winner && typeof didWin === 'boolean'
      ? (didWin ? winner : winner === 'white' ? 'dark' : 'white')
      : color(row.playerColor || state.analysis?.playerColor);
    const playerName = account.name || account.nickname || '';
    const opponent = row.opponent || '';
    const ts = time(row.ts || row.created_at || row.at || row.finishedAt || parts?.[1]);

    const game = {
      reviewVersion: 1, resultKey, ts, at: row.created_at || row.at || (ts ? new Date(ts).toISOString() : ''),
      mode: row.mode || '', variant, history, score, winner, didWin,
      roomCode: row.room_code || row.roomCode || score?.roomCode || state.roomCode || proof?.request?.roomCode || '',
      playerColor, playerName, opponent,
      whiteName: playerColor === 'white' ? playerName : playerColor === 'dark' ? opponent : '',
      darkName: playerColor === 'dark' ? playerName : playerColor === 'white' ? opponent : '',
      opponentRating: row.opponent_rating ?? row.opponentRating ?? null,
      ratingAfter: row.rating_after ?? row.ratingAfter ?? null, delta: Number(row.delta || 0),
      resultType: row.result_type || row.resultType || state.resultType || parts?.[3] || '',
      endReason: row.endReason || window.NarduApp?.gameEndReason?.({ history }) || '',
      phase: 'over', startedAt: state.startedAt, finishedAt: time(state.finishedAt || parts?.[1]),
      points: state.points, bar: state.bar, off: state.off || score?.off,
      cube: state.cube, cubeMode: state.cubeMode, matchScore: state.matchScore,
      openingDiceMode: state.openingDiceMode, openingRoll: state.openingRoll, diceRollMode: state.diceRollMode || row.diceRollMode,
      guestReview: Boolean(row.guestReview),
    };
    owners.set(game, account.id);
    return game;
  }

  function reviews(rows, account) {
    return list(rows).filter(keyFor).map(row => normalise(row, account)).sort((a, b) => b.ts - a.ts);
  }

  // The guest ledger is deliberately separate from ratings. Keep just the
  // replay events, never room credentials, bot analysis or the proof ledger.
  function readGuestRows(account) {
    try {
      const ledger = JSON.parse(localStorage.getItem(guestKey));
      if (ledger?.owner === account.id) return list(ledger.games);
      if (ledger) localStorage.removeItem(guestKey);
    } catch {}
    return [];
  }

  function guestGames() {
    const account = user();
    if (!account?.guest || !account.id) return [];
    // The account table, unlike the review picker, also shows earlier results.
    const rows = readGuestRows(account);
    const games = reviews(rows, account);
    const seen = new Set(games.map(keyFor));
    for (const old of [...rows, ...list(account.history)]) {
      if (!old || (old.resultKey && seen.has(old.resultKey))) continue;
      seen.add(old.resultKey);
      games.push({ ...old, reviewVersion: 0, history: [], ts: time(old.ts || old.finishedAt || old.at) });
    }
    return games.sort((a, b) => b.ts - a.ts);
  }

  function saveGuestGame(state, { mode, playerColor, opponent, roomCode }) {
    const account = user();
    if (!initialOwner || !account?.guest || account.id !== initialOwner
      || state?.phase !== 'over' || !color(state.winner) || !color(playerColor)
      || !['bot', 'remote'].includes(mode) || !variants.includes(state.variant)
      || !Number.isSafeInteger(state.finishedAt) || state.finishedAt <= 0
      || !list(state.history).length) return false;

    const fields = ['opening', 'openingMove', 'host', 'guest', 'winnerColor', 'rerolls',
      'roll', 'pass', 'color', 'from', 'to', 'die', 'hit', 'hitColor', 'cubeAction', 'value',
      'resign', 'leave', 'timeout', 'networkLoss', 'adminClosed', 'at'];
    const history = state.history.map(event => {
      const item = Object.fromEntries(fields
        .filter(field => ['string', 'number', 'boolean'].includes(typeof event?.[field]))
        .map(field => [field, event[field]]));
      const roll = event?.roll;
      if (Array.isArray(roll) && [2, 4].includes(roll.length)
        && roll.every(die => Number.isInteger(die) && die >= 1 && die <= 6)) item.roll = [...roll];
      return item;
    });
    const opening = state.openingRoll;
    const seat = side => ({ color: side?.color, die: side?.die });
    const resultType = state.resultType || 'normal';
    const resultKey = [state.finishedAt, state.winner, resultType].join(':');
    const prior = readGuestRows(account);
    if (prior.some(row => row?.resultKey === resultKey && !keyFor(row))) return false;
    const game = {
      reviewVersion: 1, resultKey, guestReview: true, mode, opponent, roomCode: roomCode || state.roomCode,
      variant: state.variant, winner: state.winner, didWin: playerColor === state.winner, resultType,
      startedAt: state.startedAt, finishedAt: state.finishedAt, ts: state.finishedAt,
      points: state.points, bar: state.bar, off: state.off, score: state.score,
      cube: state.cube, cubeMode: state.cubeMode, matchScore: state.matchScore,
      openingDiceMode: state.openingDiceMode, diceRollMode: state.diceRollMode, history,
      openingRoll: opening && { host: seat(opening.host), guest: seat(opening.guest), winnerColor: opening.winnerColor },
    };
    const games = [game, ...prior.filter(row => row?.resultKey !== resultKey)].slice(0, 15);
    while (games.length) {
      try {
        const json = JSON.stringify({ owner: account.id, games });
        if (json.length <= 512 * 1024) {
          localStorage.setItem(guestKey, json);
          return true;
        }
      } catch (error) {
        if (error?.name !== 'QuotaExceededError') return false;
      }
      games.pop();
    }
    return false;
  }

  function ensureCurrent(account) {
    if (!account?.id || user()?.id !== account.id) throw new Error('Review account changed');
  }

  async function authenticatedClient(account, background = false) {
    const client = await window.NarduSupabase.client();
    // On a refresh the current session is just a local identity check. The
    // authenticated rating_events request is still authorised by RLS.
    const local = background && typeof client.auth.getSession === 'function';
    const { data, error } = await (local ? client.auth.getSession() : client.auth.getUser());
    const id = local ? data?.session?.user?.id : data?.user?.id;
    if (error || id !== account.id) throw new Error('Review session expired');
    ensureCurrent(account);
    return client;
  }

  async function ratings(client, account, { summariesOnly, key, latestOnly }) {
    const fields = 'review_version,result_key,opponent,opponent_rating,did_win,mode,result_type,winner,delta,rating_after,created_at';
    // Summaries omit the signed ledger until the player selects a match.
    const payload = summariesOnly ? 'room_code:score->>roomCode,variant:score->finalState->>variant' : 'score,history';
    const query = client.from('rating_events').select(latestOnly ? 'review_version,result_key' : fields + ',' + payload)
      .eq('user_id', account.id).eq('review_version', 1);
    const { data, error } = await (key ? query.eq('result_key', key).limit(1)
      : query.order('created_at', { ascending: false }).order('result_key', { ascending: false }).limit(latestOnly ? 1 : 100));
    ensureCurrent(account);
    // During rollout an older schema must never cause an unfiltered retry.
    if (error && /review_version/i.test(error.message || '')
      && (['42703', 'PGRST204'].includes(error.code) || /column|schema cache/i.test(error.message))) return [];
    if (error) throw new Error('Failed to load game results');
    return list(data).filter(row => row?.review_version === 1 && row.result_key);
  }

  async function loadGame(game) {
    const account = user();
    ensureCurrent(account);
    const key = keyFor(game);
    if (!key || owners.get(game) !== account.id) throw new Error('Unknown game');
    if (account.guest || game.history.length || !window.NarduSupabase?.configured?.()) return game;
    const client = await authenticatedClient(account);
    const [row] = await ratings(client, account, { key });
    if (row?.result_key !== key) throw new Error('Unknown game');
    return normalise(row, account);
  }

  async function loadGames({ summariesOnly = false, refresh } = {}) {
    const account = user();
    if (refresh && (!summariesOnly || !account?.id || account.guest || account.id !== refresh.userId)) {
      throw new Error('Review account changed');
    }
    if (!account?.id) return [];
    if (account.guest) return reviews(readGuestRows(account), account);
    if (!window.NarduSupabase?.configured?.()) {
      const response = await window.fetch('/api/account/profile', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Failed to load profile');
      const profile = await response.json();
      ensureCurrent(account);
      if (profile.user?.id !== account.id) throw new Error('Review account mismatch');
      return reviews(profile.games, account);
    }
    const client = await authenticatedClient(account, Boolean(refresh));
    // A passive check never reads the score JSON unless the list changed.
    // A confirmed new result from another tab can skip this round trip.
    if (typeof refresh?.latestKey === 'string') {
      const [latest] = await ratings(client, account, { latestOnly: true });
      if ((latest?.result_key || '') === refresh.latestKey) return null;
      if (!latest) return [];
    }
    const rows = await ratings(client, account, { summariesOnly });
    return rows.map(row => normalise(row, account));
  }

  return { loadGames, loadGame, guestGames, saveGuestGame, href, keyFor, findGame };
})();
