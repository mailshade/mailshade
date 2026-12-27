<!-- markdownlint-disable MD013 MD034 MD033 MD060 -->

# First 14 days — post-launch operations

Day-by-day operator checklist for the **14 days following Chrome Web Store approval** (`T+0` = the moment CWS marks the item `Published`). This doc is the English operator-facing extension of [`docs/10-launch-checklist.md`](10-launch-checklist.md) §7 — same cadence, expanded with explicit script / runbook / template links so the operator has a one-command morning routine and a one-line answer for "what does day N look like".

The legacy roadmap sentence reproduced in `## Definition of done` says
"triage GitHub issues". The current normalized contract is channel-neutral:
reports arrive through the advertised support surfaces and are triaged in the
private operator tracker within 24 hours. No public GitHub repository or issue
tracker is required.

## Preconditions

Do not start Day 1 until all five lines below are true. Each one corresponds to a launch-tracker checkbox; if any is unticked, finish that runbook first.

- **CWS Published.** Chrome Web Store developer dashboard shows the listing in state `Published`, public URL `chrome.google.com/webstore/detail/<extension-id>` resolves and serves the install button. Owning runbook: [`operator-runbooks/chrome-web-store-submit.md`](operator-runbooks/chrome-web-store-submit.md).
- **mailshade.org live.** Landing page resolves over HTTPS, install CTA links to the CWS URL, hero copy quotes the current version. Owning runbook: [`operator-runbooks/dns-and-email-forwarding.md`](operator-runbooks/dns-and-email-forwarding.md); content owned by [`landing.md`](landing.md).
- **Polar webhook accepting events.** `https://auth.mailshade.org/polar/webhook` responds 200 to a Polar test event; one real $19 purchase + refund round-trip was verified per [`operator-runbooks/polar-setup.md`](operator-runbooks/polar-setup.md) step 9. If the webhook or billing activation route is down, the Pro tier silently fails to activate after purchase — that is the worst-possible-day-1 bug.
- **Feedback channel reachable.** `support@mailshade.org` works and is present
  in the public listing. If Discord is configured, its invite is an additional
  channel; Discord is not a launch prerequisite.
- **Week-1 hotfix path tested.** Operator has walked through [`hotfix-playbook.md`](hotfix-playbook.md) at least once on a dry-run branch—knows where `scripts/release.sh` lives, knows that the tag workflow uploads the immutable ZIP to the fixed CWS item and a separate receipt-bound manual workflow submits it, and knows that a bug fix requires a regression test. The first real incident must not be the first rehearsal.

## Daily routine (every day, T+0 … T+14)

Estimated 15–30 minutes/day, more if a critical bug is in flight. Three steps, in this order — `hawk-check` first because it is the earliest-warning signal; reviews next because they are the most-visible-public touchpoint; issues last because they have the longest SLA.

1. **Check diagnostics.** If optional Hawk.so reporting is enabled, run
   `node scripts/launch/hawk-check.mjs` or inspect its dashboard for the last
   24 hours. Otherwise use local diagnostics and support reports. Any critical
   signal is a hotfix candidate per [`hotfix-playbook.md`](hotfix-playbook.md).
2. **Spot-check CWS reviews.** Open <https://chrome.google.com/webstore/devconsole> → Mailshade → Stats → Reviews. Sort by date descending. For each new review since yesterday's check: pick the matching star-rating template from [`community.md`](community.md) `## CWS-review reply playbook`, personalise the `{{...}}` placeholders, post the reply. Reply within 24h is the SLA; aim for the same day. Spam / abusive → flag via the dashboard, no public reply.
3. **Triage the private operator tracker.** Copy reproducible reports from
   `support@mailshade.org`, Discord, CWS reviews/support, and social replies
   into the private tracker described in [`community.md`](community.md). Give
   every new case a first acknowledgement within 24 hours, classify it as
   `bug`, `enhancement`, `not-reproducible`, or `duplicate`, and record the
   disposition. If it meets the hotfix bar in
   [`hotfix-playbook.md`](hotfix-playbook.md), branch immediately and follow the
   playbook from step 1.

**Friday batch rule.** On Fridays, do the routine in the morning so Saturday/Sunday issues + reviews + Hawk events do not pile up unacknowledged into Monday. Weekend incoming is batched and replied to in Monday's routine — explicitly call out the lag in the reply ("Thanks for the report — coming back from the weekend, here is the status …"). Silent weekend gaps are fine; pretending they did not happen is not.

## Day 1 (T+24h since CWS approval)

The single highest-leverage day. Most of the install count for week 1 lands in the 24-48h window after a Show HN / Reddit burst, so reply latency on Day 1 has outsized effect on community trust + future reviews.

- **Morning routine** as above (`hawk-check`, CWS reviews, private tracker). Day 1 Hawk.so check is the first one against real-user telemetry—there is no historical baseline yet, so even one unique error is worth a closer look (open the stack trace in the Hawk UI and decide hotfix vs document).
- **Monitor Hacker News / Reddit / Twitter replies from the launch burst.** The four Reddit posts + Show HN + Twitter thread from [`../marketing/launch/launch-day-schedule.md`](../marketing/launch/launch-day-schedule.md) were posted yesterday; by Day 1 morning most threads have accumulated overnight comments. **Respond to every HN front-page comment within 30 min** while the thread is on the front page (HN ranking is sensitive to author engagement; ignored comments → ranking falls → no further installs). Reddit reply window is a few hours; Twitter is "during the day".
- **First real Hawk.so look.** If any unique critical error is in the dashboard:
  1. Open the stack trace. Identify which file + which user action triggered it.
  2. Decide: hotfix candidate (per [`hotfix-playbook.md`](hotfix-playbook.md)) or "documented behaviour"?
  3. If hotfix, branch `hotfix/<short-slug>` today; do NOT defer to the Day 5 window. The Day 5 hotfix window is for _accumulated_ bugs, not Day-1 criticals.
- **Update the chosen feedback channel.** If Discord is configured, post a short
  Day-1 update in `#general`; otherwise use the active launch thread or support
  channel. This step is conditional and must not block launch operations.
- **End-of-day:** record install count + review count + Hawk unique-critical count in the launch tracker issue under a fresh `## Day 1 — T+24h` heading. Three numbers, one line each, no commentary. This becomes the seed for the Day 7 retrospective + the Day 12 transparency snapshot.

## Days 2-7 — week 1

Daily routine every day. Layer the day-specific tasks below on top.

- **D2 — overnight Reddit / HN replies.** The four Reddit posts hit different time zones on different days (per launch-day-schedule.md); D2 catches the slowest of them. Sweep every thread that was posted during the burst; reply to anything that lost a parent-comment reply during D1. Reddit dings ranking on threads where the OP is unresponsive after 24h — D2 is the deadline to keep the threads warm.
- **D3 — first CWS-reviews triage sweep.** By D3 the CWS listing has accumulated enough reviews to inspect as a cohort. Sort by star rating ascending; reply to every 1★ / 2★ / 3★ first using the templates from [`community.md`](community.md). Anything that looks like a hotfix candidate goes through `## Bug-report → operator-tracker handoff` and lands on the candidate list for the D5 hotfix window.
- **D4 — continue CWS reviews + private-tracker triage.** No new task; classify the accumulated cases. By end of D4 the unclassified list should be ≤ 5; anything older than 48 hours has either been resolved, escalated, or closed with a reason.
- **D5 — Hotfix window.** If the accumulated bug-candidate list from D1-D4 has ANY entry that meets the hotfix bar in [`hotfix-playbook.md`](hotfix-playbook.md) `## When to hotfix vs feature branch`:
  1. Branch `hotfix/<short-slug>` from `main`.
  2. Write a new test under `tests/` or `src/**/__tests__/**` that fails on `main` and passes with the fix (the `pr-bug-test-gate` CI workflow enforces this).
  3. Open the PR, get the `pr-bug-test-gate` workflow green, merge.
  4. Ship via `bash scripts/release.sh patch` → push the branch and immutable tag. The tag workflow verifies and publishes corresponding source, uploads the resulting `.output/mailshade-X.Y.Z-chrome.zip` to the fixed existing CWS item, and emits an upload receipt without submitting. Review the visible package/listing/privacy fields, then manually dispatch **CWS publish** with the tag, successful release run ID, dashboard version, and confirmation phrase. Confirm `PENDING_REVIEW` in the workflow and dashboard; never upload the ZIP a second time.
  5. If the hotfix touches Polar (licence-check path), re-run the live webhook smoke from [`operator-runbooks/polar-setup.md`](operator-runbooks/polar-setup.md) step 8 to confirm purchases still flow.

  If the list is empty, skip the hotfix window entirely — do NOT ship a release "because it is the window". The window exists for safety, not cadence.

- **D6 — update `mailshade.org/changelog` if a hotfix shipped.** Per [`changelog-page.md`](changelog-page.md), every shipped patch gets a changelog entry on the public site. If D5 shipped nothing, this step is a no-op (but still verify the existing changelog renders).
- **D7 — week-1 retrospective.** Log into the launch tracker issue and append a `## Week 1 retro — T+7d` block with four numbers and one paragraph:
  1. **Install count** (from CWS dashboard `Active installs` column).
  2. **W1 retention if the cohort window has opened** — for users who installed on D0, W1 retention is the percentage active on D7; use [`metrics-runbook.md`](metrics-runbook.md) + `docs/metrics/compute-w1-retention.mjs`. Note: CWS reports `Active 7-day users` not true cohort retention; the script normalises this — read the runbook before quoting a number.
  3. **CWS review count + average star.**
  4. **Hawk.so unique critical errors over the week.** This is the **most load-bearing number** in the retro — the roadmap deliverable line `Hawk.so dashboard shows 0 unique critical errors for the 7 days following launch` is binary, and D7 is the cut.
  5. One-paragraph commentary: what worked, what burned, what to do differently in week 2.

## Days 8-14 — week 2

Cadence shifts: daily routine continues, but the bulk of the week-2 effort is the **transparency-metrics post** scheduled for D13. D11-D12 are the prep window.

- **D8 — daily routine only.** No layered task. The deliberate gap after the D7 retro is intentional — gives the operator a recovery day before the metrics-collection lap.
- **D9 — daily routine only.** Same.
- **D10 — daily routine + check Polar dashboard.** Open <https://polar.sh> → Dashboard → Orders. Confirm webhook is still firing (most recent order's `processed` flag) and the order count matches what the licence-validation endpoint thinks is active. If there is drift, debug per [`operator-runbooks/polar-setup.md`](operator-runbooks/polar-setup.md) before D11 (metrics depend on Polar being trustworthy).
- **D11 — pull metrics CSVs.** Two exports per [`metrics-runbook.md`](metrics-runbook.md):
  1. Chrome Web Store stats → CSV export (last 14 days) → save as `docs/metrics/cws-export-<YYYY-MM-DD>.csv` (gitignored if it contains PII per the runbook; the fixture under `docs/metrics/sample-cws-stats.csv` is a scrubbed shape-only example).
  2. Polar orders → CSV export (same date window) → save as `docs/metrics/polar-export-<YYYY-MM-DD>.csv`.
     Confirm both files have the expected header row per the runbook; localised Polar / CWS dashboards rename headers and the parser will fail silently on the wrong locale.
- **D12 — run `node scripts/launch/transparency-snapshot.mjs`** _(script ships in phase3-w1-t6; until then, the manual fallback is to compute the three numbers by hand from the D11 CSVs per [`metrics-runbook.md`](metrics-runbook.md) `## Worked example`)_. The snapshot computes:
  - install count over the 14-day window;
  - W1 retention for the D0-D6 install cohort (`compute-w1-retention.mjs`);
  - trial → Pro conversion percentage (Polar orders / install count).

  Output is a JSON blob + a tweet-shaped text block. **Draft the Twitter post body using the text block as the seed** — do not post yet; edit for tone, add the "what we learned" paragraph from the D7 retro, save as a draft in Twitter / a local file.

- **D13 — publish the week-2 transparency Twitter post.** Schedule for `Tue 09:00 ET` if D13 is not a Tue (use Twitter's native scheduler or post at the time on the day). The post follows the format the roadmap calls "2 weeks update": install count, W1 retention, conversion, one honest "what surprised us" line, one ask ("if you uninstalled, please tell us why — reply or DM"). Cross-post a thread continuation linking to <https://mailshade.org/source/> and, when configured, Discord; otherwise use `support@mailshade.org`. Pin the post on the `@mailshade` profile for the rest of week 2.
- **D14 — close the launch-tracker issue if all DoD lines green.** Walk the launch-tracker checkbox list one last time:
  1. Every operator-action checkbox ticked.
  2. Every deliverable-action checkbox ticked.
  3. `## Reviews — flagged` block reconciled (anything still pending CWS spam triage stays as an open follow-up but does not block closure).
  4. Week-2 retro paragraph appended to the issue: install count, retention, conversion, Hawk unique-critical 14-day total, "v0.2 go / no-go" decision per [`docs/10-launch-checklist.md`](10-launch-checklist.md) §7 week-2 line.

  If the private tracker is a GitHub issue and all lines are green, close it with
  `gh issue close <launch-tracker-issue-number> --comment "Launch complete — closing per docs/post-launch-14d.md D14."`.
  For another private tracker, perform the equivalent close action. If amber,
  leave it open and record what is still pending.

## Definition of done (phase3-w1 ops bullet)

Legacy source sentence, quoted **verbatim** from `.lead/roadmap.json` phase3-w1:

> First 14 days community ops — daily Hawk.so check, reply to Chrome Web Store reviews, triage GitHub issues within 24h, reply on Reddit/HN; week-2 transparency-metrics post in Twitter

Annotated sub-clause → proof:

| Sub-clause                                  | Proven by                                                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| daily Hawk.so check                         | Conditional when Hawk.so is enabled; otherwise step 1 uses local diagnostics and support signals. |
| reply to Chrome Web Store reviews           | `## Daily routine` step 2 + the five star-rating templates in [`community.md`](community.md) `## CWS-review reply playbook`. SLA: 24h.                             |
| triage GitHub issues within 24h             | Normalized as `## Daily routine` step 3: user reports from advertised channels enter a private operator tracker and receive first acknowledgement within 24h.      |
| reply on Reddit/HN                          | D1 — "respond to every HN front-page comment within 30 min"; D2 — overnight Reddit sweep.                                                                          |
| week-2 transparency-metrics post in Twitter | D12 prep (`transparency-snapshot.mjs` from t6) → D13 publish.                                                                                                      |

Cross-reference to canonical source: [`docs/10-launch-checklist.md`](10-launch-checklist.md) §7 enumerates the same cadence in Russian (Daily / Week 1 / Week 2) — this English doc is the operator-facing extension with explicit tooling links; lineage is intentional, drift between the two should be flagged in code review.

Cadence rationale (recorded so a future operator does not re-litigate the design):

- The **daily Hawk.so check is the most load-bearing post-launch action** because the roadmap DoD line `Hawk.so dashboard shows 0 unique critical errors for the 7 days following launch` is binary and is exposed first via Hawk. A regression that slips past launch QA always shows up in Hawk before it shows up in a CWS review (users hit the broken path before they sit down to write a review), so daily Hawk is the earliest-warning signal — that is why it is step 1 of the routine, not step 3.
- **CWS-reviews reply latency** has outsized public-visibility effect — a 1★ review with no reply stays at the top of the listing for every future visitor. That is why CWS-reviews triage is daily (not weekly) even though the volume is low; the cost of missing one is high.
- **Private tracker cases** are last in the daily order because they have the longest SLA (24h acknowledgement, days for full disposition). They do not lose ground while Hawk and public CWS reviews are handled first.

## See also

- [`community.md`](community.md) — channels, source/support entry points, Discord layout, CWS-review reply templates, and private operator-tracker handoff.
- [`metrics-runbook.md`](metrics-runbook.md) — how to pull the CWS + Polar CSVs that feed the D11-D12 transparency snapshot.
- [`post-launch-monitoring.md`](post-launch-monitoring.md) — owns `scripts/launch/hawk-check.mjs` + `scripts/launch/transparency-snapshot.mjs`; manual fallbacks are documented above.
- [`hotfix-playbook.md`](hotfix-playbook.md) — the D5 hotfix window's owning playbook; reproducing-test requirement enforced by `pr-bug-test-gate` workflow.
- [`changelog-page.md`](changelog-page.md) — D6 update target for `mailshade.org/changelog` after a hotfix.
- [`../marketing/launch/launch-day-schedule.md`](../marketing/launch/launch-day-schedule.md) — the 24h burst that precedes Day 1.
- [`10-launch-checklist.md`](10-launch-checklist.md) §7 — the canonical Russian-language cadence this doc extends.
