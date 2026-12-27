<!-- markdownlint-disable MD013 -->

# Metrics runbook

How the operator pulls three launch KPIs — install count, W1 retention,
trial→Pro conversion — from the two exports we control: the Chrome Web
Store stats CSV and the Polar orders CSV.

The numeric examples in this runbook are derived from the two fixtures
under `docs/metrics/`. They are reproducible: the `## Worked example`
section quotes the literal stdout of `compute-w1-retention.mjs`.

## Chrome Web Store export — column reference

Pull this from the developer console:

1. Open <https://chrome.google.com/webstore/devconsole>.
2. Pick the Mailshade item.
3. Stats tab → date range (last 14 / 30 days) → **Export to CSV**.

The export emits one row per `Date × Country × Language` slice. The
header row uses these exact strings (whitespace and capitalisation
preserved — a follow-up automation can grep these byte-for-byte):

```text
Date,Active 7-day users,Active installs,Country,Language,Weekly active users by language
```

| Column                            | Meaning                                       |
| --------------------------------- | --------------------------------------------- |
| `Date`                            | ISO `YYYY-MM-DD`, UTC day boundary            |
| `Active 7-day users`              | Unique users active in the trailing 7 days    |
| `Active installs`                 | Snapshot — installs present at end of day     |
| `Country`                         | ISO 3166-1 alpha-2 (e.g. `US`, `DE`)          |
| `Language`                        | BCP-47 (e.g. `en`, `ru`, `de`)                |
| `Weekly active users by language` | Same as `Active 7-day users`, sliced by lang  |

Localisation note: if the developer console is set to a non-English
locale the headers are translated (e.g. `Дата` instead of `Date`).
Always switch the console to English before exporting so this runbook
and the script can grep stable header names.

Fixture: [`docs/metrics/sample-cws-stats.csv`](metrics/sample-cws-stats.csv).

## Polar export — column reference

Pull this from <https://polar.sh>:

1. Dashboard → Orders → **Export** (top-right) → CSV.
2. Pick the same date window as the CWS pull so cohorts align.

The header row uses these exact strings:

```text
order_id,created_at,customer_email,product_id,status,amount_cents,refunded_at,license_key
```

| Column            | Meaning                                                   |
| ----------------- | --------------------------------------------------------- |
| `order_id`        | Polar order id (`ord_...`); unique per transaction        |
| `created_at`      | ISO 8601 timestamp with `Z` suffix (UTC)                  |
| `customer_email`  | Buyer email; treat as PII (do NOT log)                    |
| `product_id`      | One of `founders_lifetime`, `lifetime`, `annual`,         |
|                   | `monthly` (Polar exports the slug; the raw API uses UUID) |
| `status`          | `paid`, `refunded`, or `cancelled`                        |
| `amount_cents`    | Integer cents charged; `0` for cancelled trials           |
| `refunded_at`     | ISO 8601, or empty when `status != refunded`              |
| `license_key`     | Issued key (`LK-...`), or empty when `status = cancelled` |

Null/empty conventions: Polar emits empty strings (not `null`) for
absent values. `refunded_at` is empty unless `status = refunded`;
`license_key` is empty unless the order minted a key (so cancelled
trials always have empty `license_key`).

Fixture:
[`docs/metrics/sample-polar-orders.csv`](metrics/sample-polar-orders.csv).

## Definitions

**Install** — one increment of `Active installs` in the CWS export for
the day the user added the extension. We do NOT count uninstall →
reinstall as a fresh install (Chrome dedupes by user account).

**W1 retention** — `active_installs_at_t+7d / installs_at_t`. Cohort
semantics are defined in
[`docs/10-launch-checklist.md`](10-launch-checklist.md) §7 (post-launch
tracking, Week 2). Do not duplicate the definition here; cross-ref it.

**Trial→Pro conversion** — `count(orders where product_id ∈
{founders_lifetime, lifetime, annual, monthly} within 14 days of
install) / count(distinct trial_starts)`. Trial start ≈ install date
(the extension begins the 14-day trial on first activation). See the
privacy caveat below for why this is an aggregate rate and not a
per-user funnel.

## Worked example

Using the fixtures in `docs/metrics/`:

1. Run the script:

   ```sh
   node docs/metrics/compute-w1-retention.mjs
   ```

   It prints exactly one line:

   ```text
   W1 retention: 47.50%
   ```

   Derivation: the fixture has `Active installs = 200` on `2026-05-08`
   (t) and `Active installs = 95` on `2026-05-15` (t+7d). The script
   reads the first row as t, adds 7 days, finds the matching row, and
   divides: `95 / 200 = 0.475`.

2. Trial→Pro conversion, by hand, against the Polar fixture:

   - Distinct trial starts during the 2026-05-08 cohort window: assume
     `30` new installs on launch day (CWS only exposes snapshot
     `Active installs`; the operator derives daily new-installs by
     diffing consecutive rows in a longer export, or reads the
     "Installs" sheet of the same CSV bundle).
   - Paid-or-refunded conversion orders in the fixture: `ord_001`
     (Founders Lifetime), `ord_002` (Annual), `ord_003` (Monthly),
     `ord_004` (Annual, later refunded) → 4.
   - `ord_004` (Annual, later refunded) is COUNTED as a conversion;
     refunds are tracked separately in the refund-rate KPI.
   - `ord_005` (Monthly, cancelled before payment) is NOT counted.
   - Conversion: `4 / 30 = 13.3%`.

3. Install count, by hand: read `Active installs` for the most recent
   `Date` in the export (`84` on `2026-05-21` in the fixture).

## Privacy caveat — no CWS↔Polar join key

There is **no per-user join key between CWS stats and Polar orders.**
CWS gives us anonymised, aggregated counts (per day, per country, per
language); Polar gives us order-level rows keyed by `order_id` and
`customer_email`. We deliberately do NOT push the buyer's CWS user
identifier into Polar (and Chrome does not expose one to extensions),
because doing so would let us reverse-engineer per-user activity from a
purchase — exactly the kind of cross-system tracking Mailshade is built
to prevent.

Implication for this runbook: every metric here is an **aggregate
cohort rate**, not a per-user funnel. Concretely:

- We cannot answer "did Alice convert to Pro?" from these exports.
- We CAN answer "of users who installed in the launch-day cohort, what
  fraction of the cohort produced a paid order within 14 days?".
- Future operators: do NOT build a per-user dashboard that joins these
  two sources. If you need that, change the privacy posture first — it
  is a product decision, not a tooling decision.

## Cadence

| Window               | Pull frequency | Notes                              |
| -------------------- | -------------- | ---------------------------------- |
| First 4 weeks        | Weekly         | Same weekday each week (Mon UTC)   |
| After week 4         | Monthly        | First business day of the month    |

Refresh latency:

- CWS stats refresh once per day, ~03:00 UTC. A pull before 03:00 UTC
  misses yesterday's data — wait, or accept a 1-day lag.
- Polar orders update in real time; the export reflects the moment you
  click "Export".

Snapshot filing convention: save each pulled CSV to
`docs/metrics/snapshots/YYYY-MM-DD-cws.csv` and
`docs/metrics/snapshots/YYYY-MM-DD-polar.csv`. **Do not create the
`snapshots/` directory yet** — this runbook only documents the
convention; the directory is created the first time the operator
files a snapshot.

## See also

- [`docs/10-launch-checklist.md`](10-launch-checklist.md) §7 —
  retention KPI definitions and Week-2 metrics review.
- [`docs/launch-readiness.md`](launch-readiness.md) §6 — post-launch
  smoke gates (the operator pulls metrics right after the smoke
  passes).
- [`docs/qa-matrix-results.md`](qa-matrix-results.md) — current QA
  scenarios; keep one consistent metrics canon across both docs.
- [`docs/polar-products.md`](polar-products.md) — canonical product
  catalog (slugs, prices, env-var ids) referenced by the Polar export
  column table above.
