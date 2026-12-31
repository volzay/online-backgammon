# Timeweb Operations

Production backend:

- host: `201.51.7.193`
- project: `/opt/online-backgammon-supabase`
- public API: `https://api.201-51-7-193.sslip.io`

## Health check

```sh
sudo /usr/local/sbin/online-backgammon-healthcheck
```

The check verifies Docker health states and the HTTPS Auth gateway response.

## Database backup

```sh
sudo /usr/local/sbin/online-backgammon-backup
```

Daily backups are stored in `/var/backups/online-backgammon` and retained for
14 days. Copy them off the VPS for disaster recovery.

## Stack commands

```sh
cd /opt/online-backgammon-supabase
sh run.sh start
sh run.sh stop
docker compose ps
```

`docker-compose.production.yml` binds the Postgres pooler to localhost so ports
5432 and 6543 are not exposed to the Internet. Keep it in `COMPOSE_FILE` before
the Caddy override:

```text
COMPOSE_FILE=docker-compose.yml:docker-compose.production.yml:docker-compose.caddy.yml
```

Do not publish `.env`, the Postgres password, dashboard password, secret key,
legacy service-role key, or database dumps.

## Admin transport — 19 October 2026

The self-hosted authentication stack still uses the Supabase SDK internally;
this is not a connection to the former Supabase cloud project. Do not remove
the SDK or change accounts to repair a network timeout.

The additional hostname
`api.201-51-7-193.2a03-6f00-a--ae1e.sslip.io` resolves to the existing VPS
over both IPv4 and IPv6. `admin-dual-stack.caddy` retains the original portal
hostname, API routes and dashboard basic authentication. The installer validates
the candidate, saves a private original and reloads Caddy gracefully, restoring
the original on reload failure. It was applied on 19 October; its backup is
`/var/backups/online-backgammon/Caddyfile-before-admin-dual-stack-20261019`.
Do not rerun the installer over that backup.

Only `#admin-app` reads `ADMIN_API_URL`. The player client independently
allows the same fixed dual-stack hostname for the production deployment.

An IPv6-forced HTTPS check passed with a valid certificate; an unauthenticated
gateway 401 is a connectivity check, **not** proof of administrator sign-in.
The external IPv4 path still timed out from the diagnostic network. Although
public DNS returned AAAA, this Mac's system resolver returned only IPv4 even
for the dual-stack hostname. A VPN/DNS filter can therefore defeat automatic
IPv6 selection. Verify ordinary browser access and actual sign-in from the
administrator's network; do not disable TLS, reset passwords or weaken server
authorization to work around transport failure.

### Player connections — 31 December 2026

The original hostname has only an A record. During affected connections from
the test network the VPS received repeated IPv4 SYNs and sent SYN-ACKs without
receiving a final ACK. The application never received an HTTP request.
The same health endpoint responded over IPv6 during these failures.

When the production Supabase URL, coordinator URL and public key match,
the player client tries an anonymous GET of `/fair-dice/v1/health` on the
dual-stack origin while loading the SDK. It tries the original origin after
350 ms or immediately on failure. The first healthy response matching the
coordinator key selects the address for Auth, REST, Realtime and dice.
After 2.2 seconds or two failed probes the SDK defaults to the original
address so that a coordinator outage cannot prevent ordinary authentication.
The token key stays `sb-api-auth-token`. Selection never repeats a write.
The existing receipt-bound dice retries still use the same request bytes.

For diagnostics compare a new connection to each name and the remote address
actually used by the browser. Some IPv4-only resolvers send both names down
the same path. Compare the handshake separately from the service response.

### Short bot v7 reply reviews

Apply `supabase/short-bot-verified-reply-v7.sql` before publishing the v7 frontend.
Deploy `game.js`, the generated `short-bot-engine.js`, `vendor/wildbg/`,
`scripts/simulate-short-bot-regression.js`, `scripts/short-bot-reply-review.js`,
and `scripts/short-bot-reply-worker.js` from the same commit to
`/opt/online-backgammon-short-reviewer`. Install the matching
`short-bot-reply-review.service` and `.timer` units from this directory.

The reviewer takes one archived position per activation, visits previously
unreviewed games first, then rotates by each game's last review. It checks up to
four near-leading choices against all 21 weighted opponent dice pairs (weight
36). A lesson needs at least 0.005 expected-point improvement over the neural
baseline. These are complete model-based comparisons, not statistically
confirmed terminal rollouts. No game outcome is used as per-move credit.

The service is limited to 10% of one CPU, nice 19, and 512 MB; it does not run
inside game requests. Invalid historical positions are retained with an error
and cannot block later work. Non-lesson results retain compact summaries and
hashes, while useful lessons retain their response evidence. Source deletion
sets the audit reference to null and leaves useful lessons available. Only the
read-only `get_short_bot_verified_lessons()` RPC is exposed to clients.

## Room conflicts and background CPU limits

For current installations apply these steps **after** the historical dice
and v34 installers. Run the final migrations again if restoring those
function definitions from a snapshot. All SQL files below are relative to
the repository root.

1. Back up the current coordinator release, the four function definitions
   named in `supabase/room-state-conflicts-v1.sql` and the v34 cron job.
   Deploy the coordinator with the updated Supabase store first. The
   adapter handles both conflict codes during the transition.
2. Run `supabase/room-state-conflicts-v1.sql` as the function owner with
   `psql -X -v ON_ERROR_STOP=1`. Its single transaction preserves current
   function bodies, signatures and grants apart from the five explicit
   conflict codes. It aborts on an unexpected guard count. PostgreSQL
   serialization failures retain their native behavior. Version and
   reconnect conflicts return HTTP 409 so the coordinator can reread
   the room within its existing retry limits.
3. If PostgREST is already retrying old requests, drain the affected
   service by restarting only `supabase-rest` during recovery. Confirm
   that the rollback rate settles, requests to rooms succeed, and no new
   PGRST003 errors appear. A stale version on a finished test room must
   return PT409 immediately and leave the room version unchanged.
4. For a backlog, pause only the existing refresh job using
   `cron.alter_job(jobid, active := false)` on its row in `cron.job`.
   Commit separately and wait for the scheduler to retire the active
   attempt. Apply `supabase/long-bot-refresh-budget-v1.sql` as the cron
   owner to resume. Check the original job ID in `cron.job_run_details`.
   Re-enable the saved job if the migration fails. The two-key batch
   leaves a maintenance slot for personalized entries. The v34 cache and
   the current training library have different consumers.
5. Install the matching files under `training-budget/` relative to
   `/etc/systemd/system/` for the five existing Timeweb services.
   Reload systemd with `systemctl daemon-reload` and confirm each
   `CPUQuotaPerSecUSec` and `CPUWeight` with `systemctl show`. Preserve
   existing timers and leases. Together the worker processes can use
   90% of one core. PostgreSQL runs separately. Check host CPU during
   play, successful refresh times, advancing library review cursors for
   the enabled runtime, and experience loading in a new hard long game.
   A new reviewed position does not guarantee a new approved lesson.

To undo a quota change, restore the previous drop-ins and reload systemd.
Restore the saved cron definition by job ID if its budget needs adjustment.
Keep the PT409-compatible adapter while the SQL functions use PT409.
Restoring application-raised 40001 errors on affected PostgREST versions
can saturate the connection pool again.
