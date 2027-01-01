(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.NarduAdminRoomData = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  function archives(room) {
    const completed = [...(room?.room_game_archives || [])];
    (room?.bot_training_games || []).forEach(item => {
      const finalState = item?.final_state || {};
      const hasFinalState = Boolean(finalState.winner || finalState.finishedAt || finalState.history);
      if (!finalState.winner && !item?.winner) return;
      // The training payload may omit history. Prefer the full room snapshot
      // of that same finished game, without replacing a genuinely newer game.
      if (finalState.finishedAt && completed.some(archive =>
        archive.final_state?.finishedAt === finalState.finishedAt
        && (archive.final_state?.winner || archive.winner) === (finalState.winner || item.winner))) return;
      completed.push({
        id: `training:${item.id || item.room_code || completed.length}`,
        result_key: `training:${item.id || item.room_code || completed.length}`,
        winner: finalState.winner || item.winner,
        result_type: finalState.resultType || item.result_type || "normal",
        borne_off: finalState.borneOff || finalState.off || {},
        history_count: Array.isArray(finalState.history)
          ? finalState.history.length
          : Number(item.decision_count || 0),
        final_state: hasFinalState ? finalState : null,
        bot_color: item.bot_color || null,
        completed_at: item.completed_at || finalState.finishedAt || "",
      });
    });
    return completed
      .sort((a, b) => String(b.completed_at || "").localeCompare(String(a.completed_at || "")));
  }

  function latestArchive(room) {
    return archives(room)[0] || null;
  }

  function borneOff(game = {}) {
    const explicit = game.borneOff || game.off || {};
    const result = {
      white: Math.max(0, Number(explicit.white || 0)),
      dark: Math.max(0, Number(explicit.dark || 0)),
    };
    if (result.white || result.dark || !Array.isArray(game.history)) return result;
    game.history.forEach(item => {
      if (!item || !["снято", "borne-off"].includes(item.to)) return;
      if (item.color === "white" || item.color === "dark") result[item.color] += 1;
    });
    return result;
  }

  function rollStats(game = {}) {
    game = game || {};
    const byColor = {
      white: { rolls: 0, doubles: 0, doubleRate: 0 },
      dark: { rolls: 0, doubles: 0, doubleRate: 0 },
    };
    const seen = new Set();
    const rolls = (Array.isArray(game.history) ? game.history : []).filter(item => {
      if (!item || !Object.hasOwn(byColor, item.color) || item.opening || item.openingRoll
        || item.fairDiceProof?.request?.label === "opening" || !/^[1-6]:[1-6]$/.test(String(item.roll))) return false;
      const id = item.fairDiceProof?.request?.id;
      if (typeof id === "string" && id) {
        if (seen.has(id)) return false;
        seen.add(id);
      }
      const stats = byColor[item.color];
      stats.rolls += 1;
      if (item.roll[0] === item.roll[2]) stats.doubles += 1;
      return true;
    });
    for (const stats of Object.values(byColor)) {
      stats.doubleRate = stats.rolls ? stats.doubles / stats.rolls : 0;
    }
    const doubles = byColor.white.doubles + byColor.dark.doubles;
    return {
      historyAvailable: Array.isArray(game.history) && !(game.winner && game.history.length === 0),
      byColor,
      rolls: rolls.length,
      doubles,
      doubleRate: rolls.length ? doubles / rolls.length : 0,
      lastRoll: rolls[0]
        ? { color: rolls[0].color, roll: rolls[0].roll, at: rolls[0].at, sha256: rolls[0].sha256 }
        : null,
    };
  }

  function botPlayerColor(game = {}, fallbackBotColor = null) {
    const outcomeColor = game.analysis?.botMemory?.outcome?.botColor;
    if (game.mode !== "bot" && !outcomeColor && !fallbackBotColor) return null;
    if (["white", "dark"].includes(game.analysis?.playerColor)) return game.analysis.playerColor;
    const botColor = ["white", "dark"].includes(outcomeColor) ? outcomeColor : fallbackBotColor;
    return botColor === "white" ? "dark" : botColor === "dark" ? "white" : null;
  }

  function displayedGame(room) {
    const liveGame = room?.game_state || {};
    const archive = latestArchive(room);
    if (liveGame.winner || !archive) return { game: liveGame, liveGame, archive, archived: false };
    const game = archive.final_state || {
      winner: archive.winner,
      resultType: archive.result_type,
      off: archive.borne_off,
      history: [],
    };
    return { game, liveGame, archive, archived: true };
  }

  // The room archive (unlike rating_events) has no review_version. Use the
  // first millisecond after the production guard_review_start cutover.
  const reviewStart = Date.parse("2026-12-29T13:42:49.077Z");

  function reviewKey(room) {
    const finishedAt = Number(room?.finishedAt);
    if (!Number.isSafeInteger(finishedAt) || finishedAt < reviewStart
      || !["long", "short"].includes(room.variant) || !["white", "dark"].includes(room.winner)
      || !(room.historyCount > 0)) return "";
    return [finishedAt, room.winner, room.resultType || "normal"].join(":");
  }

  // Recheck identity after reading a fresh detail. A rematch can finish
  // between the last monitor refresh and the click on the previous result.
  function reviewGame(room, session) {
    const key = reviewKey(room);
    const game = session?.game;
    if (!key || !game || session.id !== room.id || session.code !== room.code
      || session.variant !== room.variant || (game.variant && game.variant !== room.variant)
      || (game.roomCode && game.roomCode !== room.code) || game.phase !== "over"
      || [game.finishedAt, game.winner, game.resultType || "normal"].join(":") !== key
      || !Array.isArray(game.history) || !game.history.length) return null;
    const [host, guest] = session.players || [];
    const playerColor = host?.color === "dark" ? "dark" : "white";
    // Whitelist only the replay data. Never forward messages, credentials,
    // player identifiers, training data or the admin session to the viewer.
    const { phase, winner, resultType, history, startedAt, finishedAt, points, bar,
      off, cubeMode, cube, openingDiceMode, openingRoll, diceRollMode, matchScore, mode } = game;
    return {
      phase, winner, resultType, history, startedAt, finishedAt, points, bar,
      off, cubeMode, cube, openingDiceMode, openingRoll, diceRollMode, matchScore, mode,
      variant: room.variant, roomCode: room.code, resultKey: key, ts: Number(finishedAt),
      playerColor, playerName: host?.name || "", opponent: guest?.name || "",
      didWin: winner === playerColor,
    };
  }

  // A match reuses the room. Its last game can also appear in game_state
  // and in the bot training data, sometimes without a complete move log.
  function reviewGames(room, playersForGame) {
    const { id, code, variant } = room;
    const games = new Map();
    function add(game, archive) {
      if (!game?.history?.length || (archive?.room_code && archive.room_code !== code)
        || (archive?.variant && archive.variant !== variant)
        || (archive?.room_id && archive.room_id !== id)) return;
      const result = {
        id, code, variant, finishedAt: game.finishedAt, historyCount: game.history.length,
        winner: archive?.winner || game.winner, resultType: archive?.result_type || game.resultType,
      };
      const key = reviewKey(result);
      if (!key || games.has(key) || (archive?.result_key && /^\d+:/.test(archive.result_key)
        && archive.result_key !== key)) return;
      const review = reviewGame(result, { id, code, variant, game, players: playersForGame(game, archive) });
      if (review) games.set(key, review);
    }
    for (const archive of room.room_game_archives || []) add(archive.final_state, archive);
    add(room.game_state);
    for (const training of room.bot_training_games || []) add(training.final_state, training);
    return [...games.values()].sort((a, b) => a.ts - b.ts);
  }

  return { archives, latestArchive, borneOff, rollStats, botPlayerColor, displayedGame, reviewKey, reviewGame, reviewGames };
});
