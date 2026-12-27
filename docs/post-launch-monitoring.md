<!-- markdownlint-disable MD013 MD034 MD060 -->

# Post-launch monitoring

Three operator-facing helper scripts under `scripts/launch/` that back the
recurring actions in [`docs/post-launch-14d.md`](post-launch-14d.md). One
command per action — daily Hawk green/red gate, on-demand webhook log
tailer, weekly transparency-post composer.

| Script                                     | Cadence   | Used in `post-launch-14d.md`                    |
| ------------------------------------------ | --------- | ----------------------------------------------- |
| `scripts/launch/hawk-check.mjs`            | daily     | `## Daily routine` step 1 (every day, T+0…T+14) |
| `scripts/launch/webhook-tail.sh`           | on demand | hotfix-investigation entry point (D5 window)    |
| `scripts/launch/transparency-snapshot.mjs` | weekly    | D12 prep → D13 publish (week-2 Twitter post)    |

Until any of these scripts ship a feature you need, fall back to the
manual procedure documented in
[`docs/metrics-runbook.md`](metrics-runbook.md) `## Worked example` (for
the snapshot numbers) or the Hawk Garage UI at https://garage.hawk.so/
(for live error triage).

## Daily — hawk-check.mjs

**What it does.** Calls the Hawk.so Garage API for the configured project,
counts unique events in a trailing window (default 24h), prints one line
of summary, and exits with a green/red gate code so the operator's
crontab can pipe it into a daily alert.

**Invocation.**

```sh
# Human-readable one-liner (default 24h window).
node scripts/launch/hawk-check.mjs

# 7-day rollup (use during D7 retro to record the week's unique-critical count).
node scripts/launch/hawk-check.mjs --since 7d

# Offline contract check — no live API call, prints a fixture summary.
node scripts/launch/hawk-check.mjs --dry-run

# JSON output for the cron pipeline below.
node scripts/launch/hawk-check.mjs --format json
```

**`--help` reference.**

```text
USAGE:
  node scripts/launch/hawk-check.mjs [--since <duration|iso>] [--format text|json] [--dry-run] [--help]

FLAGS:
  --since <window>   trailing-window selector. Accepts `24h`, `7d`, `2h`,
                     or an ISO 8601 timestamp (`2026-05-08T00:00:00Z`).
                     Default: 24h.
  --format <fmt>     `text` (default) — one-line summary for terminals;
                     `json` — single-line JSON for cron-pipe-into-issue.
  --dry-run          do NOT call the API; emit a fixture summary so the
                     script's contract can be verified offline.
  --help             this message + exit 0.

EXITS:
  0  no critical events in the window (green)
  1  ≥ 1 critical event in the window (red — hotfix-playbook candidate)
  2  misconfig (token unset) or API failure (network / 401 / 5xx)
```

**Env prerequisites.** Set in `.env.production` (or `.env.local` as a
local-dev fallback):

```dotenv
HAWK_GARAGE_TOKEN=...    # Bearer token from https://garage.hawk.so/ → API tokens
HAWK_PROJECT_ID=...      # project id (NOT VITE_HAWK_TOKEN — that is the catcher SDK ingest token)
```

`HAWK_GARAGE_TOKEN` is the _management_ API token (read-only is enough).
`VITE_HAWK_TOKEN` (already in `.env.example`) is the SDK ingest token
written into the bundle; it cannot read events back. Two different
tokens, two different roles — do not reuse one for the other.

**Cron one-liner for the operator's local crontab.** Picks an off-:00
minute to avoid the global cron-storm clock (per the harness convention
of NEVER landing on `0 *` / `30 *`):

```cron
7 9 * * * cd /path/to/mailshade && node scripts/launch/hawk-check.mjs --format json >> ~/.mailshade/hawk.jsonl
```

The append-to-JSONL pattern keeps a historical log the operator can
`tail -n 30` to see the 30-day error trend without re-querying the API.
Pair with a second line if you want a non-zero exit to page you:

```cron
12 9 * * * cd /path/to/mailshade && node scripts/launch/hawk-check.mjs --format text >&2 || curl -sX POST -d "Hawk red" https://ntfy.sh/<your-topic>
```

## On-demand — webhook-tail.sh

**What it does.** SSHes to the mailshade VPS using the deploy key and
runs `docker logs -f <container> --since <window>` filtered for
`polar.` and `webhook.` log namespaces. The operator reads what scrolls;
the script does not parse or transform.

**When to use.**

- Investigating a Polar order that returned 5xx — the webhook container
  logs the signature-verify result and the upstream license-key-mint
  call. Run with `--since 1h` to scope to the failure window.
- Debugging a license-key generation issue — the container logs the
  `polar.subscription.created` → `webhook.license.minted` chain. Watch
  for missing emit of the second event.
- Watching a webhook deploy come online — start `webhook-tail.sh`
  before invoking `scripts/deploy.sh` and confirm the boot lines stream
  in (`webhook.boot ready` or equivalent for the current container).

**Invocation.**

```sh
# Live tail, default 24h backfill.
bash scripts/launch/webhook-tail.sh

# Live tail, last hour only.
bash scripts/launch/webhook-tail.sh --since 1h

# One-shot dump of the last 6 hours, redirected for triage.
bash scripts/launch/webhook-tail.sh --since 6h --no-follow > /tmp/wh.log
```

**Env prerequisites** (loaded from `.env.local` — same vars as
`scripts/deploy.sh`):

```dotenv
VPS_HOST=...                      # canonical hostname
VPS_USER=...                      # project user (e.g. mailshade)
VPS_DEPLOY_KEY=~/.ssh/autodev_mailshade_rsa
VPS_CONTAINER_PREFIX=mailshade    # compose project name; trailing _ stripped
```

**The deploy key must be loaded into ssh-agent** before the script
will run. The check is intentional — auto-loading would mask the case
where the key has been removed from the agent (a common state after
reboot) and the operator unknowingly forwards a passphrase prompt to
the remote.

```sh
ssh-add ~/.ssh/autodev_mailshade_rsa
ssh-add -l | grep autodev_mailshade_rsa    # confirm
```

If the key is not loaded the script exits 2 with the literal message
`webhook-tail: deploy key not loaded — run ssh-add ~/.ssh/autodev_mailshade_rsa`.

## Weekly — transparency-snapshot.mjs

**What it does.** Reads a CWS stats CSV and a Polar orders CSV (the two
exports documented in [`docs/metrics-runbook.md`](metrics-runbook.md)),
computes the four week-2 transparency numbers, and emits a
Twitter-shaped markdown body (≤ 4 tweets) to stdout. Used on D12 of
[`docs/post-launch-14d.md`](post-launch-14d.md) to compose the post the
operator publishes on D13 at 09:00 ET.

**Computed numbers.**

| Number                 | Source                                                    |
| ---------------------- | --------------------------------------------------------- |
| Install count          | Last row's `Active installs` in the CWS CSV               |
| 14-day install delta   | `last - first` row's `Active installs` (sign preserved)   |
| W1 retention           | Same algorithm as `docs/metrics/compute-w1-retention.mjs` |
| Trial → Pro conversion | Paid Polar orders / `--trial-starts` (default 30)         |
| Hawk uniques           | `--hawk-uniques <n>` (pre-fetched from `hawk-check.mjs`)  |

The conversion **denominator** (`--trial-starts`) is a manual input
because CWS snapshot exports do **not** expose daily NEW installs —
only cumulative `Active installs`. The default `30` is the illustrative
value used in `docs/metrics-runbook.md` `## Worked example`; **the
operator MUST override** with a real number when computing live metrics
(derive from a longer-window CWS export by diffing consecutive rows, or
read the "Installs" sheet of the same CSV bundle).

**Invocation.**

```sh
# DoD-verifiable contract test against the fixtures from phase2-w1-t3:
node scripts/launch/transparency-snapshot.mjs \
  --cws docs/metrics/sample-cws-stats.csv \
  --polar docs/metrics/sample-polar-orders.csv

# Real-data invocation on D12 — operator passes real trial-starts + hawk-uniques:
node scripts/launch/transparency-snapshot.mjs \
  --cws docs/metrics/snapshots/2026-06-04-cws.csv \
  --polar docs/metrics/snapshots/2026-06-04-polar.csv \
  --trial-starts 42 \
  --hawk-uniques "$(node scripts/launch/hawk-check.mjs --since 7d --format json | jq .uniqueEvents)"
```

**Expected stdout** (against the sample fixtures — these literal
substrings are the DoD acceptance test):

```text
W1 retention: 47.50%
Trial → Pro: 10.00%

--- tweet body (copy below this line) ---

📊 Mailshade — 2 weeks in:
→ 84 installs (-116 since launch)
→ 47.50% W1 retention
→ 10.00% trial → Pro conversion
→ 0 unique errors in Hawk

[commentary line, 280 char cap]

Source + checksum: https://mailshade.org/source/ · Feedback: support@mailshade.org
```

The source and support addresses are stable public entry points and require no
GitHub-repository placeholder replacement.

## API contracts

### Hawk.so Garage — REST + GraphQL

The script tries REST first and falls back to GraphQL if REST returns 404. Both surfaces are documented at https://docs.hawk.so/ and the
schema is stable from Garage v2 onward.

**REST.**

```http
GET https://api.hawk.so/projects/<HAWK_PROJECT_ID>/events
    ?sort=-occurredAt
    &limit=100
    &since=<unix_ts>
Authorization: Bearer <HAWK_GARAGE_TOKEN>
Accept: application/json
```

Response is either a top-level array or `{ events: [...] }` /
`{ data: [...] }` — the script normalises all three shapes. Each event
has at minimum `id`, `severity` (or `level`), and `message`.

**GraphQL fallback.**

```graphql
query ($id: ID!, $from: String!) {
  project(id: $id) {
    events(limit: 100, occurredFrom: $from) {
      id
      severity
      message
    }
  }
}
```

`POST https://api.hawk.so/graphql` with the standard
`Authorization: Bearer <token>` and `Content-Type: application/json`.

**Token rotation.** Revoke in Hawk Garage → workspace settings → API
tokens → "Revoke". Issue a fresh token, paste into `.env.production`,
restart any cron pipeline that holds the previous value. The script
re-reads the env every invocation, so no service restart is needed on
the dev machine.

### Polar webhook — payload shape

The `polar.*` events the operator greps for in `webhook-tail.sh` come
from the upstream Polar webhook listener; the payload shape and
signature-verification contract is owned by `apps/webhook/` and
documented in
[`docs/operator-runbooks/polar-webhook-smoke.md`](operator-runbooks/polar-webhook-smoke.md)
(if present in this build of the runbook set). Key invariants:

- Every accepted event logs `polar.<type> ok` with the order id or
  subscription id. A missing `polar.<type> ok` after a Polar dashboard
  fire is the signature-verify-failure signal (`polar.<type> rejected
invalid-signature` will appear instead).
- License-key minting logs `webhook.license.minted <key>` on success;
  `webhook.license.mint-failed <reason>` on failure (rotate the
  per-product license-key benefit token in Polar if "expired").
- The webhook never logs the Polar webhook secret, the access token,
  or the customer's email body. Do NOT add any of those to the grep
  pattern in `webhook-tail.sh`.

Cross-ref: [`scripts/deploy.sh`](../scripts/deploy.sh) — the deploy
script is what ships the webhook container to the VPS in the first place.

## Recovery — what to do if a script fails

| Symptom                                                                          | Diagnosis                                                                | Remediation                                                                                                                                                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hawk-check: cannot authenticate — set HAWK_GARAGE_TOKEN in .env.production`     | Token unset in env + both `.env.production` and `.env.local`             | Issue a fresh token in Hawk Garage → workspace settings → API tokens; paste into `.env.production` (NOT `.env.example`, which is committed). Re-run.                                                |
| `hawk-check: API call failed (REST 401, GraphQL 401)`                            | Token rotated upstream or revoked                                        | Same as above — rotate + paste. Confirm the workspace id has not changed (`HAWK_PROJECT_ID`).                                                                                                       |
| `hawk-check: API call failed (network ...)`                                      | Transient connectivity                                                   | Re-run after a network check (`curl -I https://api.hawk.so`). The script does NOT auto-retry — daily gate should fail loudly, not silently.                                                         |
| `webhook-tail: deploy key not loaded — run ssh-add ~/.ssh/autodev_mailshade_rsa` | ssh-agent lost the key (typically after reboot)                          | `ssh-add ~/.ssh/autodev_mailshade_rsa`; confirm with `ssh-add -l`. Re-run.                                                                                                                          |
| `webhook-tail: VPS_HOST not set in .env.local`                                   | `.env.local` missing or template-only                                    | Copy `.env.example` → `.env.local`, fill VPS\_\* per `.dev-profile/playbooks/vps-deploy.md` §4. Permissions `chmod 600 .env.local`.                                                                 |
| `ssh: connect to host ... port 22: Connection refused`                           | VPS down, SSH service down, or wrong host                                | Check provider dashboard. If the host is up but SSH is filtering, the deploy key may be wrong — confirm against the playbook.                                                                       |
| `transparency-snapshot: --cws CSV missing required columns`                      | Wrong CSV in `--cws` (likely Polar export passed where CWS was expected) | Swap the two flag values; OR re-export the CSV per `docs/metrics-runbook.md`. The header row MUST start `Date,Active 7-day users,Active installs,...` for CWS, `order_id,created_at,...` for Polar. |
| `transparency-snapshot: no CWS row for t+7d (YYYY-MM-DD)`                        | CWS export's first row is too recent for the +7d cohort to exist         | Re-export with an earlier date range (need at least one row 7 days after the baseline). Default cohort = first row of the export.                                                                   |
| `transparency-snapshot: --trial-starts must be a positive integer`               | Operator passed `--trial-starts 0` or a non-numeric value                | Pass a real number derived from a longer-window CWS export (diff consecutive rows of `Active installs`). The default `30` is illustrative only.                                                     |

When a script fails repeatedly with no fixable root cause, file an issue
in the launch tracker (label `triage`) and note in
`docs/post-launch-14d.md`'s daily-routine log that the day's gate was
checked manually via the Hawk dashboard fallback at
https://garage.hawk.so/.

## See also

- [`docs/metrics-runbook.md`](metrics-runbook.md) — CWS / Polar export
  column reference and the `## Worked example` the
  `transparency-snapshot.mjs` defaults mirror.
- [`docs/post-launch-14d.md`](post-launch-14d.md) — the 14-day
  operations cadence these scripts plug into.
- [`docs/hotfix-playbook.md`](hotfix-playbook.md) — what to do when
  `hawk-check.mjs` exits 1 (red gate).
- [`scripts/deploy.sh`](../scripts/deploy.sh) — ships the webhook
  container that `webhook-tail.sh` tails; same env-var conventions.
- [`BLOCKERS.md`](../BLOCKERS.md) — known infrastructure caveats that
  affect these scripts (Hawk token provisioning is one).
