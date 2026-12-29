const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const roomData = require(path.join(ROOT, "admin-room-data.js"));

function monitorResult(variant = "short") {
  const finishedAt = Date.UTC(2027, 0, 1);
  const game = {
    variant, finishedAt, winner: "dark", phase: "over", mode: "bot",
    history: [{ resign: true, color: "white" }, { roll: "2:4", color: "white" }],
    chat: [{ text: "private" }], analysis: { botMemory: {} },
  };
  const room = { id: "room-id", code: "TEST-ROOM", variant, winner: game.winner, finishedAt, historyCount: 2 };
  const players = [{ color: "dark", name: "Player", id: "user-id" }, { name: "Bot", color: "white" }];
  return { room, session: { id: room.id, code: room.code, players, game, variant } };
}

for (const variant of ["short", "long"]) test("monitor reviews only the displayed " + variant + " result", () => {
  const { room, session } = monitorResult(variant);
  const game = roomData.reviewGame(room, session);
  assert.equal(game.resultKey, room.finishedAt + ":dark:normal");
  assert.equal(game.roomCode, room.code);
  assert.equal(game.playerColor, "dark");
  assert.equal(game.didWin, true);
  assert.equal(game.variant, variant);
  assert.deepEqual(game.history, session.game.history);
  for (const field of ["players", "chat", "analysis", "liveGame", "id"]) assert.ok(!(field in game));
  assert.equal(roomData.reviewGame(room, { ...session, id: "other" }), null);
  for (const patch of [
    { finishedAt: room.finishedAt + 1 }, { roomCode: "different" }, { winner: "white" },
    { resultType: "mars" }, { phase: "move" }, { history: [] },
    { variant: variant === "long" ? "short" : "long" },
  ]) {
    assert.equal(roomData.reviewGame(room, { ...session, game: { ...session.game, ...patch } }), null);
  }
});

test("monitor excludes old, unfinished or missing games and ignores a live rematch", () => {
  const { room, session } = monitorResult();
  for (const candidate of [
    undefined, { ...room, finishedAt: Date.UTC(2026, 11, 20) },
    { ...room, finishedAt: null }, { ...room, historyCount: 0 }, { ...room, winner: null },
  ]) assert.equal(roomData.reviewKey(candidate), "");
  const selected = roomData.displayedGame({
    game_state: { phase: "move", history: [{ roll: "5:6" }] },
    room_game_archives: [{ final_state: session.game, winner: "dark" }],
  });
  const result = roomData.reviewGame(room, { ...session, ...selected });
  assert.deepEqual(result.history, session.game.history);
});

test("monitor checks Supabase admin rights before fetching a snapshot without chat", async () => {
  const source = fs.readFileSync(path.join(ROOT, "homegate.js"), "utf8");
  const body = source.slice(source.indexOf("async function readAdminRoom("), source.indexOf("async function openRoom("));
  const calls = [];
  let allowed = false;
  const client = {
    rpc(name) { calls.push(name); return { data: allowed }; },
    from(table) { calls.push(table); return this; },
    select(fields) { calls.push(fields); return this; },
    eq(field, id) { calls.push([field, id]); return this; },
    maybeSingle() { return { data: { id: "123" } }; },
  };
  const read = require("node:vm").runInNewContext(body + "\nreadAdminRoom", {
    state: { backend: "supabase" }, supabaseClient: () => client,
    t: key => key, supabaseRoomDetail: room => room, SUPABASE_ROOM_MONITOR_SELECT: "monitor-fields",
  });
  await assert.rejects(read({ id: "123" }, true), /err_admin_access/);
  assert.deepEqual(calls, ["is_admin_user"]);
  allowed = true;
  assert.equal((await read({ id: "123" }, true)).id, "123");
  assert.deepEqual(calls.slice(1), ["is_admin_user", "rooms", "monitor-fields", ["id", "123"]]);
});

test("admin preview uses the latest completed game without losing the live rematch", () => {
  const finishedHistory = Array.from({ length: 306 }, (_, index) => ({
    color: index % 2 ? "white" : "dark",
    from: 1,
    to: index < 15 ? "снято" : 2,
    die: 1,
  }));
  const room = {
    game_state: {
      phase: "move",
      winner: null,
      off: { white: 0, dark: 0 },
      history: [{ color: "white", roll: "2:6" }],
    },
    room_game_archives: [
      {
        completed_at: "2026-07-10T17:00:00Z",
        winner: "white",
        result_type: "mars",
        borne_off: { white: 15, dark: 0 },
        final_state: { winner: "white", resultType: "mars", off: { white: 15, dark: 0 }, history: [] },
      },
      {
        completed_at: "2026-07-10T19:15:00Z",
        winner: "dark",
        result_type: "normal",
        borne_off: { white: 7, dark: 15 },
        final_state: { winner: "dark", resultType: "normal", off: { white: 7, dark: 15 }, history: finishedHistory },
      },
    ],
  };

  const selected = roomData.displayedGame(room);
  assert.equal(selected.archived, true);
  assert.equal(selected.game.winner, "dark");
  assert.equal(selected.game.history.length, 306);
  assert.equal(selected.liveGame.history.length, 1);
  assert.deepEqual(roomData.borneOff(selected.game), { white: 7, dark: 15 });
});

test("borne-off totals can be reconstructed from the complete move history", () => {
  const game = {
    history: [
      { color: "white", to: "снято" },
      { color: "white", to: "borne-off" },
      { color: "dark", to: "снято" },
      { color: "dark", to: 4 },
    ],
  };
  assert.deepEqual(roomData.borneOff(game), { white: 2, dark: 1 });
});

test("archive summary derives rolls, doubles and last roll from the final snapshot", () => {
  const history = [
    { color: "white", roll: "6:6", at: "2026-07-13T06:48:00Z", sha256: "latest" },
    { color: "dark", roll: "2:5", at: "2026-07-13T06:47:00Z", sha256: "older" },
  ];
  const stats = roomData.rollStats({ history });

  assert.equal(stats.rolls, 2);
  assert.equal(stats.doubles, 1);
  assert.equal(stats.doubleRate, 0.5);
  assert.deepEqual(stats.lastRoll, history[0]);
});

test("the room-list payload produces the same completed-game totals as room detail", () => {
  const finalState = {
    phase: "over",
    winner: "white",
    off: { white: 15, dark: 5 },
    history: [
      { color: "white", roll: "6:6", at: "2026-07-13T07:37:00Z" },
      { color: "dark", roll: "2:4", at: "2026-07-13T07:36:00Z" },
    ],
  };
  const listRoom = {
    game_state: { phase: "move", winner: null, off: { white: 0, dark: 0 }, history: [] },
    room_game_archives: [{
      id: "archive-5sce",
      winner: "white",
      result_type: "normal",
      borne_off: finalState.off,
      history_count: finalState.history.length,
      final_state: finalState,
      completed_at: "2026-07-13T07:37:30Z",
    }],
  };

  const selected = roomData.displayedGame(listRoom);
  assert.deepEqual(roomData.borneOff(selected.game), { white: 15, dark: 5 });
  assert.deepEqual(roomData.rollStats(selected.game), {
    historyAvailable: true,
    byColor: {
      white: { rolls: 1, doubles: 1, doubleRate: 1 },
      dark: { rolls: 1, doubles: 0, doubleRate: 0 },
    },
    rolls: 2,
    doubles: 1,
    doubleRate: 0.5,
    lastRoll: { color: "white", roll: "6:6", at: "2026-07-13T07:37:00Z", sha256: undefined },
  });
});

test("admin preview recovers a finished bot game when the live room stopped at 14 checkers", () => {
  const history = Array.from({ length: 283 }, (_, index) => ({
    color: index === 282 ? "white" : (index % 2 ? "dark" : "white"),
    to: index === 282 ? "снято" : 4,
  }));
  const room = {
    game_state: {
      phase: "move",
      winner: null,
      off: { white: 14, dark: 0 },
      history: history.slice(0, -1),
    },
    room_game_archives: [],
    bot_training_games: [{
      id: "training-game",
      winner: "white",
      result_type: "koks",
      completed_at: "2026-07-11T18:28:08Z",
      final_state: {
        phase: "over",
        winner: "white",
        resultType: "koks",
        off: { white: 15, dark: 0 },
        history,
      },
    }],
  };

  const selected = roomData.displayedGame(room);
  assert.equal(selected.archived, true);
  assert.equal(selected.game.winner, "white");
  assert.equal(selected.game.resultType, "koks");
  assert.equal(selected.game.history.length, 283);
  assert.deepEqual(roomData.borneOff(selected.game), { white: 15, dark: 0 });
});

test("database schema archives every finished room state", () => {
  const schema = fs.readFileSync(path.join(ROOT, "supabase", "schema.sql"), "utf8");
  assert.match(schema, /create table if not exists public\.room_game_archives/);
  assert.match(schema, /create trigger on_room_game_finished/);
  assert.match(schema, /after insert or update of game_state on public\.rooms/);
  assert.match(schema, /'history', event\.history/);
  assert.match(schema, /create or replace function public\.record_rating_result/);
  assert.match(schema, /resolved_room_code text := upper/);
  assert.match(schema, /game_state = resolved_final_state/);
  assert.match(schema, /'analysis', coalesce\(/);
  assert.match(schema, /r\.game_state->'analysis'/);
  assert.match(schema, /status = 'over'/);
  const archiveStart = schema.indexOf("create or replace function public.archive_bot_training_game");
  const archiveEnd = schema.indexOf("revoke all on function public.archive_bot_training_game", archiveStart);
  const archiveFunction = schema.slice(archiveStart, archiveEnd);
  assert.doesNotMatch(archiveFunction, /update\s+public\.rooms/i);
  assert.doesNotMatch(archiveFunction, /game_state\s*=\s*target_state/);
  assert.match(schema, /resolved_result_key := concat\(/);
  assert.match(schema, /create or replace function public\.finish_room_game/);
  assert.match(schema, /for update;/);
  assert.match(schema, /grant execute on function public\.finish_room_game\(text, jsonb\) to authenticated/);
});

test("admin room polling keeps full game states out of the collection requests", () => {
  const source = fs.readFileSync(path.join(ROOT, "homegate.js"), "utf8");
  const listSelect = source.match(/const SUPABASE_ROOM_LIST_SELECT = `([^`]+)`;/)?.[1] || "";

  assert.doesNotMatch(listSelect, /final_state/);
  assert.doesNotMatch(listSelect, /game_state/);
  assert.match(source, /\.select\(SUPABASE_ROOM_LIST_SELECT\)/);
  assert.match(source, /\.select\(SUPABASE_ROOM_MONITOR_SELECT\)\s*\.in\("id", watchedIds\)/);
});

test("admin marks an unrecoverable loser borne-off count as unknown", () => {
  const source = fs.readFileSync(path.join(ROOT, "homegate.js"), "utf8");

  assert.match(source, /game\.analysis\?\.resultRepair\?\.borneOffUnknown/);
  assert.match(source, /room\.closed_reason === "result_repaired"/);
  assert.match(source, /room\.borneOffUnknown \? "\?" :/);
});

test("admin history auto-refresh pauses while the operator is scrolling", () => {
  const source = fs.readFileSync(path.join(ROOT, "homegate.js"), "utf8");
  assert.match(source, /adminScrollInteractionUntil = Date\.now\(\) \+ 8000/);
  assert.match(source, /Date\.now\(\) < adminScrollInteractionUntil/);
  assert.match(source, /autoRefreshInFlight/);
  assert.match(source, /Timeweb мониторинг/);
  assert.match(source, /room_game_archives\([^)]*final_state/);
  assert.match(source, /bot_training_games\([^)]*final_state/);
  assert.match(source, /\.eq\("status", "closed"\)/);
  assert.match(source, /let archivedRooms = archiveResponse\.data \|\| \[\]/);
  assert.match(source, /state\.archive = archivedRooms\.map/);
  const schema = fs.readFileSync(path.join(ROOT, "supabase", "schema.sql"), "utf8");
  assert.match(schema, /create policy "admins can see all rooms"/);
});

test("rating client dispatches saved bot and full remote results through atomic server RPCs", () => {
  const source = fs.readFileSync(path.join(ROOT, "rating.js"), "utf8");
  assert.match(source, /savedBotResult \? 'record_saved_bot_rating' : 'record_rating_result'/);
  assert.match(source, /client\.rpc\(rpcName, payload\)/);
  assert.match(source, /syncPromise/);
  assert.match(source, /delta:\s*Number\(result\?\.delta/);
  assert.match(source, /rating:\s*user\.rating/);
});

test("game-over modal refreshes from the authoritative Timeweb rating result", () => {
  const source = fs.readFileSync(path.join(ROOT, "game-controller.js"), "utf8");
  assert.match(source, /if \(r\) \{[\s\S]*localRatingRecordedKey = resultKey/);
  assert.match(source, /Promise\.resolve\(r\.syncPromise\)[\s\S]*authoritative/);
  assert.match(source, /lastRatingResult = \{[\s\S]*authoritative\.delta[\s\S]*authoritative\.rating/);
  assert.match(source, /renderGameOverModal\(\)/);
  assert.match(source, /ratingRetryCount < 3/);
  assert.match(source, /ensureBotFinalStatePublished/);
  assert.match(source, /ensureBotFinalStatePublished\(botFinalPayload\)/);
  assert.match(source, /saved\?\.trainingArchived === true/);
  assert.doesNotMatch(source, /analysis:\s*undefined/);
  assert.match(source, /archived\?\.decisionCount/);
  assert.doesNotMatch(source, /waitForFinalPersistence/);
  assert.doesNotMatch(source, /saving_result/);
  assert.doesNotMatch(source, /Boolean\(saved && ratingSaved\)/);
  assert.match(source, /claimGameOverAction/);
  assert.doesNotMatch(source, /results\.every\(Boolean\)/);
});
