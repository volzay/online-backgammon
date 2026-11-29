# Individual opening dice in manual rooms

New protected manual rounds use `individualOpening: "individual-v1"`.
Each player requests an ordinary signed `system-csprng-v1` roll in their own
color. Its **fixed first output** is that player's opening die. The second
output is unused. The server commits the receipt and consumes that request
atomically before replying to `/challenge`; retrying that challenge returns
the same die. A player cannot roll again until both dice tie.

`individualDice` preserves every original signed receipt, including ties.
The final opening event contains an `individual-opening-v1` aggregate with
both players' faces and all source receipts. It is a derived digest, not a
new signed reservation. Verification checks the aggregate and each original
receipt with the existing pinned public key. The two final faces are reused
for the first move, with one opening event in the training archive. Ordinary
turn rolls continue at the next source nonce.

Deployment order:

1. Apply `supabase/individual-opening-dice-v1.sql` after fair-dice v37 and
   `supabase/dice-roll-mode-v1.sql`. Its anchored patches reject unexpected
   installed function bodies and run in one transaction.
2. Build and activate the coordinator sources identified by
   `individual-opening-coordinator-lock.json`, preserving the signing key,
   runtime image base, and compose configuration.
3. Publish the browser assets, including `individual-opening.js` before
   `fair-dice.js`. Check two separate player scopes and a bot room through
   the public API.

Automatic rooms and already initialized rounds without the marker retain
their existing behavior. Game rules, bot policy, and the 25 training library
files in `opening-dice-library-runtime-lock.json` are unchanged. Never roll
back the coordinator to a build that cannot read the marker while an
individual opening round is active; use a compatible forward fix instead.
