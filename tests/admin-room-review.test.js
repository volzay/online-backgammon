const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const roomData = require("../admin-room-data.js");
const source = fs.readFileSync(path.join(__dirname, "../homegate.js"), "utf8");

function roomWithRematches() {
  const games = ["white", "dark", "white", "dark"].map((playerColor, i) => {
    const finishedAt = Date.UTC(2027, 0, 1, 10, i);
    const winner = i < 2 ? "white" : "dark";
    return {
      id: `game-${i}`, room_code: "DEMO-ABCD", winner, result_type: "normal",
      result_key: `${finishedAt}:${winner}:normal`, completed_at: new Date(finishedAt).toISOString(),
      history_count: 2,
      final_state: {
        variant: "long", mode: "bot", phase: "over", winner, resultType: "normal", finishedAt,
        analysis: { playerColor }, chat: [{ text: "private" }],
        history: [{ resign: true, color: winner === "white" ? "dark" : "white" },
          { roll: `${i + 1}:6`, color: winner }],
      },
    };
  });
  return {
    id: "room-id", code: "DEMO-ABCD", variant: "long", status: "closed",
    host_name: "Player", guest_name: "Bot", host_user_id: "private-id",
    room_game_archives: [games[2], games[0], games[3], games[1]],
    game_state: structuredClone(games[3].final_state),
  };
}

function runtime() {
  const dialogs = [];
  const ui = vm.createContext({
    document: {
      querySelector: () => ({}), getElementById: () => null, documentElement: { setAttribute() {} },
      createElement: tag => ({
        tag, setAttribute() {}, addEventListener() {},
        append(frame) { this.frame = frame; },
        showModal() { this.open = true; },
      }),
      body: { append: dialog => dialogs.push(dialog) },
    },
    localStorage: { getItem: () => null, setItem() {} },
    window: { NarduAdminRoomData: roomData, addEventListener() {} },
  });
  vm.runInContext(source.slice(0, source.indexOf('document.addEventListener("submit"')), ui);
  const state = vm.runInContext("state", ui);
  state.admin = { id: "admin" };
  function watch(summary) {
    state.archive = [summary];
    state.watch = [ui.roomKey(summary)];
    return ui.reviewWatchedRoom(state.watch[0]);
  }
  function reviewRoom(summary, read) {
    state.backend = "supabase";
    ui.window.NarduSupabase = { client: () => ({
      rpc: () => ({ data: true }),
      from() { return this; }, select() { return this; }, eq() { return this; },
      maybeSingle: () => ({ data: read() }),
    }) };
    return watch(summary);
  }
  return { ui, state, dialogs, watch, reviewRoom };
}

test("the monitor keeps only review metadata until a full review is requested", () => {
  const { ui, state } = runtime();
  const raw = roomWithRematches();
  const summary = ui.supabaseRoomSummary(raw);
  assert.equal(summary.reviewCount, 4);
  assert.equal(summary.lastReviewKey, `${raw.game_state.finishedAt}:dark:normal`);
  assert.doesNotMatch(JSON.stringify(summary), /"history"|"final_state"|"game_state"|"reviews"/);
  state.archive = [summary];
  assert.match(ui.monitorCard(ui.roomKey(summary)), /data-review="[^"]+"[^>]*>[^<]*\(4\)<\/button>/);
  assert.equal(ui.supabaseRoomDetail(raw).reviews, undefined);
  const detail = ui.supabaseRoomDetail(raw, true);
  assert.equal(detail.reviews.length, 4);
  assert.equal(detail.session.game.finishedAt, raw.game_state.finishedAt);
  assert.equal(detail.summary.lastReviewKey, summary.lastReviewKey);
});

test("the review iframe receives four fresh games in order with each game's own player color", async () => {
  const { ui, reviewRoom, dialogs } = runtime();
  const raw = roomWithRematches();
  const summary = ui.supabaseRoomSummary(raw);
  const fresh = structuredClone(raw);
  const first = fresh.room_game_archives.find(game => game.id === "game-0");
  first.final_state.history[1].roll = "5:6";
  first.host_name = "Earlier name";
  await reviewRoom(summary, () => fresh);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].open, true);
  const { frame } = dialogs[0];
  assert.equal(frame.tag, "iframe");
  assert.equal(frame.src, "match-review.html?monitor=1");
  assert.deepEqual(Array.from(frame.monitorGames, game => [
    game.history[1].roll, game.playerColor, game.didWin,
  ]), [
    ["5:6", "white", true], ["2:6", "dark", false],
    ["3:6", "white", false], ["4:6", "dark", true],
  ]);
  assert.equal(frame.monitorGames[0].playerName, "Earlier name");
  assert.equal(frame.monitorGame.playerName, raw.host_name);
  assert.equal(frame.monitorGame.resultKey, summary.lastReviewKey);
  assert.deepEqual(frame.monitorGame, frame.monitorGames.at(-1));
  assert.doesNotMatch(JSON.stringify(frame.monitorGames), /private|"chat"|"analysis"/);
});

test("a rematch finishing since the last monitor refresh invalidates the click", async () => {
  const { ui, reviewRoom, dialogs } = runtime();
  const raw = roomWithRematches();
  const summary = ui.supabaseRoomSummary(raw);
  raw.game_state.finishedAt += 60000;
  await assert.rejects(reviewRoom(summary, () => raw), { message: ui.t("review_changed") });
  assert.equal(dialogs.length, 0);
});

test("short match keeps completed games during a live rematch and ignores old, mismatched and compact records", () => {
  const { ui } = runtime();
  const raw = roomWithRematches();
  raw.variant = "short";
  raw.game_state = { variant: "short", phase: "move", history: [{ roll: "2:4" }] };
  const first = raw.room_game_archives[1];
  const game = { ...first.final_state, variant: "short", roomCode: raw.code,
    diceRollMode: "manual", matchScore: { white: 1, dark: 0, target: 3 } };
  const next = { ...game, finishedAt: game.finishedAt + 50000 };
  const wrongKey = { ...first, final_state: next };
  raw.room_game_archives = [
    { ...first, final_state: game }, wrongKey,
    { room_code: "OTHER", final_state: next }, { room_id: "other", final_state: next },
    { variant: "long", final_state: next }, { winner: "dark", final_state: next },
    { final_state: { ...next, roomCode: "OTHER" } },
    { final_state: { ...next, variant: "long" } },
    { final_state: { ...next, finishedAt: Date.UTC(2026, 11, 28) } },
    { final_state: { ...next, phase: "move" } },
    { final_state: { ...next, history: [] } },
  ];
  raw.bot_training_games = [{ final_state: game }, { final_state: { ...next, history: [] } }];
  const detail = ui.supabaseRoomDetail(raw, true);
  assert.equal(detail.summary.reviewCount, 1);
  assert.equal(detail.summary.lastReviewKey, first.result_key);
  assert.deepEqual(detail.reviews[0].matchScore, game.matchScore);
  assert.equal(detail.reviews[0].diceRollMode, game.diceRollMode);
});

test("empty live and training copies cannot hide earlier full games or inflate the count", () => {
  const { ui } = runtime();
  const raw = roomWithRematches();
  raw.game_state.history = [];
  raw.bot_training_games = [{ final_state: raw.game_state }];
  assert.equal(ui.supabaseRoomSummary(raw).reviewCount, 4);
  raw.room_game_archives = raw.room_game_archives.filter(a => a.id !== "game-3");
  const summary = ui.supabaseRoomSummary(raw);
  assert.equal(summary.reviewCount, 3);
  assert.equal(summary.lastReviewKey, raw.room_game_archives[0].result_key);
});

test("a change of admin during the fresh read discards the response", async () => {
  const { ui, state, reviewRoom, dialogs } = runtime();
  const raw = roomWithRematches();
  await reviewRoom(ui.supabaseRoomSummary(raw), () => {
    state.admin = { id: "another-admin" };
    return raw;
  });
  assert.equal(dialogs.length, 0);
});

test("a standalone archive still opens the single game returned by the server", async () => {
  const { ui, watch, dialogs } = runtime();
  const game = roomWithRematches().game_state;
  const summary = {
    source: "archive", archiveId: "archive-id", id: "room-id", code: "DEMO-ABCD",
    variant: game.variant, winner: game.winner, finishedAt: game.finishedAt, historyCount: game.history.length,
  };
  const players = [{ name: "Player", color: "dark" }, { name: "Bot", color: "white" }];
  const session = { id: summary.id, code: summary.code, variant: summary.variant, game, players };
  ui.fetch = async url => {
    assert.equal(url, "/api/admin/sessions/archive-id");
    return { ok: true, json: async () => ({ summary, session }) };
  };
  await watch(summary);
  assert.equal(dialogs.length, 1);
  const { monitorGame, monitorGames } = dialogs[0].frame;
  assert.deepEqual(Array.from(monitorGames), [monitorGame]);
  assert.equal(monitorGame.resultKey, roomData.reviewKey(summary));
  assert.equal(monitorGame.playerColor, "dark");
  assert.deepEqual(monitorGame.history, game.history);
});
