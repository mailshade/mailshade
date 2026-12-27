# Historical launch status — 2026-09-04

Last reconciled for that historical development checkpoint: 2026-09-04. The mirrored Chrome distribution is 1.2.16. See [README](../README.md) and [official source archives](https://mailshade.org/source/) for the release identity; the following dated notes do not describe the current public version.

## Release and QA state as of 2026-09-04

The existing Chrome Web Store item is `opdjbaphkkfkngiaafcdaommanebfamn`.
The [public listing](https://chromewebstore.google.com/detail/opdjbaphkkfkngiaafcdaommanebfamn)
was checked on 2026-09-04: version **1.2.2**, updated August 29. Its immutable
source was `2f5bbeb7947df602157346d8f93157722d35c616`.

The [1.2.3 QA follow-up plan](release-1.2.3-qa-polish-20260904.md) was the candidate
scope at that checkpoint: Pro activation configuration, a truthful visible Shield status
and a settings shortcut, with only narrowly reproduced license regressions.
Preparation was local at that checkpoint; no candidate source publication,
Store upload/submission or server release was recorded there. The 1.1.0 snapshot
below describes an earlier checkpoint.

The independent QA report was accepted after the revised report, CSV and video.
Selected authenticated scenarios passed on public 1.2.2 in Gmail, Outlook.com
and Proton: tracking-link detection/interaction, ordinary message workflows,
CSV and retention. Opt-in Shield was checked in Gmail. All eleven recorded
defects concern Trocker. The report and exact evidence identity are retained in
the candidate plan; this accepted work is not a complete product-wide PASS.

Remaining evidence gaps are explicit:

- Yahoo and separate Microsoft 365/OWA: NOT TESTED.
- Shield Outlook/Proton: NOT TESTED; no advertising requests were available.
- Proton pixel controls: provider-side blocking prevented independent
  attribution. Image controls returning 404 do not prove normal rendering.
- Paid purchase/settlement, connected activation/restore/portal and persisted
  post-payment entitlement: not verified for this candidate. Historical
  sandbox or purchase records do not establish current production behavior.
- The new 1.2.3 package still needs its own local and packed-artifact acceptance
  under the dated plan; earlier 1.2.2 QA is baseline evidence.

## Server delivery boundary as of the 2026-09-04 checkpoint

At that checkpoint, a dedicated Jenkins job deployed the Mailshade webhook.
Its accepted build 1 and nine public checks covered that webhook. Extension,
static site, source distribution and paid billing were separate checks.
Deployment work was managed outside this public source snapshot.

## Historical snapshot — 2026-08-23

The rest of this page preserves the earlier launch record. Its references to
"current", 1.1.0, unpublished Shield and remaining launch gates describe that
date only and are superseded by the sections above. Old checklist items do not
resume marketing, monitoring, Edge submission or release workflows.

## Historical Chrome Web Store state

- Existing item: `opdjbaphkkfkngiaafcdaommanebfamn` (no replacement item).
- Current-public version: `1.1.0`, reconciled from the operator's publication
  confirmation on 2026-08-19. Its frozen source is release commit
  `a9f2374c6a5816c864143372552b924e001cc15f`.
- Historical `1.0.8` review work is superseded and requires no further action.
- The Mailshade Shield worktree is an unreleased successor candidate based on
  the frozen `1.1.0` source. Its package metadata still says `1.1.0`, so it must
  not be uploaded until a greater release version is cut and the remaining
  Shield gates pass.
- The listing uses the verified official site `mailshade.org`.

The current public listing remains a tracking-protection listing. Exact Shield
copy and privacy disclosures are prepared and validated locally in ten
dashboard locales, but they remain unpublished and must not be applied as a
listing-only change to public `1.1.0`. Shield screenshots and
advertising-blocking claims remain on HOLD until an exact Shield package is
versioned, verified, submitted, and published. A superiority claim additionally
requires that signed current-public package to pass the precommitted comparison
and independent evidence gates.

## Historical public infrastructure observations

The following infrastructure endpoints were rechecked on 2026-08-02:

- `mailshade.org`, `www.mailshade.org`, and `auth.mailshade.org` resolve to the
  production host.
- The landing page, Privacy Policy, Terms, Refund Policy, source page, and auth
  health endpoint return HTTP 200.

Corresponding-source publication was independently audited on 2026-08-21:

- The versioned `v1.1.0` source archive and its neighboring SHA-256 declaration
  were publicly available.
- The live `mailshade-source.tar.gz` alias was byte-identical to the versioned
  `v1.1.0` archive, and both published checksum declarations matched the
  downloaded archive bytes.
- This is dated public-source evidence for the frozen `1.1.0` release identity
  at commit `a9f2374c6a5816c864143372552b924e001cc15f`; it is not benchmark or
  leadership evidence.

The operator also confirmed that the legal, domain, and commercial areas were
reviewed with counsel. Private receipts and account records remain outside the
repository; this status records the operator confirmation without duplicating
private evidence.

## Historical remaining launch gates

- [x] Chrome Web Store published `1.1.0` on the existing item.
- [x] Freeze the `1.1.0` source identity before beginning Shield work.
- [ ] Complete authenticated Shield coverage and breakage checks on the
      supported webmail clients; paid-client coverage may remain an explicit
      missing-evidence gate rather than being simulated.
- [ ] Cut a Shield version greater than `1.1.0`, then pass all extension,
      webhook, benchmark, landing, store, E2E, and packed-ZIP gates on that exact
      package.
- [ ] Update and validate the localized CWS listing against the exact Shield
      package before submission. Candidate copy/privacy is locally synchronized
      across ten locales; final package binding and Dashboard inspection remain.
- [ ] After Shield becomes current-public, acquire its official signed CRX and
      verify ID, version, signature, and exact product tree before running the
      precommitted comparison, exactly-once holdout, authenticated client
      coverage, and named human review.
- [ ] Keep `winner=null` and the public leadership claim on HOLD until every
      required machine and human evidence gate passes with Mailshade as the
      unique winner and no hard failure or missing evidence.
- [ ] Edge Add-ons submission has a current dashboard receipt or status
      record before it can be marked complete.
- [ ] Approval-day marketing runs after the public CWS release.
- [ ] The 14-day monitoring, review-response, retention, and transparency cadence
      begins only after approval.

Optional Hawk.so and community-channel setup remain non-submission gates unless
the operator explicitly enables those programs.

## Historical repository maintenance note

Dependency updates are triaged separately from the immutable public `1.1.0`
package. They do not change either the frozen public source or the exact Shield
candidate unless deliberately included and reverified.
