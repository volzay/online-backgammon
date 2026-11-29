# Recovering a manual opening that has not rolled

An older manual bot room can have `openingDiceMode: "opening-dice-v1"`
without the individual opening marker. On restoration, the browser requests
`POST /fair-dice/v1/opening-mode`. The coordinator validates the caller's
room membership; only the host can trigger an upgrade. The private service
RPC locks the room and adds only the individual marker and an empty receipt
list, incrementing the state version. Game epoch, initial board, timestamps,
match score and analysis remain unchanged.

The upgrade is refused if **any** dice request exists in that game epoch,
including a cancelled or consumed reservation. Existing dice and incomplete
signed requests continue through their original flow. Repeated requests are
idempotent, and concurrent state changes require a fresh version check.

Deploy `supabase/manual-opening-recovery-v1.sql` after the individual opening
migration, then activate the coordinator identified by
`manual-opening-recovery-coordinator-lock.json` before publishing the browser.
This adds one service-only RPC and one authenticated coordinator route;
ordinary dice derivation, receipts and game rules are unchanged.

When experience loading finishes, the controller repaints manual controls
even if no automatic action is scheduled. This fixes the disabled opening
button in old manual rooms and in restored rooms where the bot's die is
already saved. The opening banner also identifies the button below the board.
