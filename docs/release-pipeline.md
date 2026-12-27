# Release pipeline

## Store-growth candidate — 2026-10-27

The current candidate is 1.2.6, based on the accepted 1.2.4 source lineage at
`50427efa032a6b36f1f93d5ec955fee421253d41`, not the historical 1.2.2 baseline below.
It changes onboarding, neutral review copy and localized Store media. Billing
provider, prices, permissions and server behavior are unchanged. The current
production build uses Lemon Squeezy; retain the four public build settings from
the accepted 1.2.4 release when building this candidate.

Mature-solution review: reuse the existing React onboarding and local review
eligibility state instead of adding a tour or ratings SDK. Reuse the existing
Playwright persistent-Chromium capture with Chrome i18n catalogs, following
[Playwright's extension guidance](https://playwright.dev/docs/chrome-extensions)
and [Chrome's listing guidance](https://developer.chrome.com/docs/webstore/best-listing).
`pnpm store:capture --locale=<locale>` produces five 1280×800 screenshots from
the candidate UI with localized captions and explicitly synthetic email/report data.
The no-argument command retains the historical English full-asset workflow.

This candidate is not published yet. Exact packaged QA passed, and the
corresponding source was published through own Jenkins build #8 (details in
`docs/deploy.md`). CWS readback on October 28 UTC shows Draft 1.2.5 and Published
1.2.4 after uploading `mailshade-1.2.5-chrome.zip`, SHA-256
`ce011b37fb412e8741112491a37ac3ccca03f32ec01fdc534af4943b5b5e2a32`.
The prior listing-only review was canceled to prepare this complete update.
No new review was submitted. The owner subsequently confirmed replacement of
screenshots in all three items and requested independent SEO/ASO and SMM review.
Both reviews accepted the revised copy and all ten five-image galleries. The
review restored inbox markers and link warnings, a genuinely connected popup,
and corrected ES/IT report wording. Two nonblocking UI details were also fixed:
native language-aware KPI hyphenation and consistent German onboarding/review
address. Since 1.2.5 corresponding source is already public and immutable,
these product changes use 1.2.6; the earlier ZIP/draft is superseded, not evidence
for the final package. A fresh ZIP and corresponding-source publication are
required before submission. The September operational paragraphs
below are historical; current deployment scope is described in `docs/deploy.md`
and the shared entrypoint.

Local candidate checks: 1,414 unit tests pass; coverage is 87.96% lines,
85.06% branches and 92.52% functions. TypeScript, formatting, ESLint (one
pre-existing unused-argument warning), DNR/rule scope, bundle limits and the
packaged metadata contract pass. Five core browser scenarios and eleven
runtime-locale scenarios pass, including the inactive-protection path in all
ten languages. The repeated extension verification also passed after the review
fixes. All 50 new screenshots pass language, canvas, caption and onboarding-bound
checks; independent SMM review inspected every locale. Metadata
lint reports zero errors; its 17 phrase warnings are repetitions needed in
the existing scope/privacy explanations, not keyword lists. Title and short
description already express the intended search task in every locale and
remain unchanged. No claim of live inbox/provider acceptance is added.

Growth hypothesis: a same-language gallery showing the actual product and
clear first-use instructions will improve qualified installs and activation.
Compare equal 28-day CWS windows per locale after publication; use installs
per listing visit where available, with uninstalls and support complaints as
guardrails. This is not a native randomized experiment. The October 27
dashboard showed 29 users, not 29 activations; conversion/activation baseline
is unavailable here and must not be inferred from that count. The new review
copy remains optional and independent of payment or positive sentiment; the
existing local eligibility, two-impression cap and opt-out behavior are kept.

## Current preparation and delivery rules — 2026-09-04

The active work is the local
[1.2.3 QA follow-up candidate](release-1.2.3-qa-polish-20260904.md), based on
public 1.2.2 at `2f5bbeb7947df602157346d8f93157722d35c616`.
Follow that dated plan for implementation, local checks and exact ZIP/source
hashes. This preparation does not push a release tag, publish corresponding
source, upload/submit a Store package or deploy the server. Accepted Kwork QA
applies to selected public 1.2.2 scenarios; candidate QA and the remaining live
client/billing gaps are recorded separately in the plan and
[launch status](launch-status.md).

For shared VPS work, the only current authority is the
[deployment entrypoint](/Users/local-user/development/shared-vps-deployments/docs/deployment-entrypoint.md),
its linked status and the
[Mailshade Jenkins webhook card](/Users/local-user/development/mailshade-jenkins-webhook-20260903/docs/jenkins-webhook-job.md).
The standard path is stock Jenkins, one dedicated executor, the project's
existing fixed deploy command and Docker/Compose. The provisioned `mailshade`
job deploys only the webhook. Its build 1 / 9 public checks do not publish
extension/static/source files or establish paid activation. No static/source
job is defined or implied here.

The tag-triggered GitHub workflows, hosted Actions artifacts, direct SSH
`deploy-source.sh` commands and manual retry recipes below are retained as
history. Do not execute them for this candidate. Paid hosted compute,
artifacts/caches/packages are not allowed. Old FIFO/deployctl is disabled and
is not an alternative; no replacement adapter or queue should be created.
Corresponding-source publication and Store delivery need a separately verified
current path before execution; an old recipe is not that verification.

## Historical pipeline reference — superseded 2026-09-03

The following description and command examples preserve the earlier release
design. They are not current operational instructions or fallback procedures.
The same-commit artifact/source invariant remains valid; historical workflows
and rollback commands are not authorized by retaining them in this document.

Mailshade releases are built around one invariant: the extension archive,
version, changelog entry, Git tag, checksums, and published corresponding source
must all describe the same commit.

The tag workflow builds and verifies the immutable package, publishes its
corresponding source with `scripts/deploy-source.sh`, uploads the package to the
existing Chrome Web Store item, writes a receipt, and stops without submitting
it for review. The operator reviews the Dashboard and explicitly dispatches
`.github/workflows/cws-publish.yml` to validate the tagged package and receipt
from that exact release run before calling the publish API. Edge submission
remains an operator action using the same checksum-verified ZIP.

## Release invariants

- Release tags use `vX.Y.Z` and must equal `package.json` version `X.Y.Z`.
- The tag must point at the exact commit being built.
- `CHANGELOG.md` must contain a `## [vX.Y.Z]` section.
- The packed manifest must satisfy the permission/privacy contract and load in
  Chromium with client-scoped dynamic DNR rules.
- Corresponding source is produced with `git archive` from the release tag,
  never from an arbitrary post-release `HEAD`.
- Public source files are append-only: every versioned archive remains on the
  server, while `mailshade-source.tar.gz` aliases the current release.

## Historical local release procedure

Do not invoke this commit/tag-producing flow during the current local candidate
preparation. In particular, pushing the tag can trigger the superseded workflows.

Start from a clean working tree, then choose the semantic-version bump:

```bash
git status --short
pnpm release patch
# or: pnpm release minor
# or: pnpm release major
```

`scripts/release.sh` performs the complete flow:

1. Refuses tracked or untracked working-tree changes.
2. Refuses an already-existing target tag, installs the root, webhook, and SEO
   dependencies from frozen lockfiles, and installs the lockfile-selected
   Playwright Chromium. Linux uses Playwright's `--with-deps` bootstrap,
   including the libraries and Xvfb needed by headed MV3 tests.
3. Bumps `package.json` and regenerates `CHANGELOG.md`.
4. Runs `pnpm verify:release` against the bumped version. On headless Linux it
   automatically uses `xvfb-run`.
5. Commits only the version and changelog, then creates annotated tag
   `vX.Y.Z`.
6. Creates versioned and current-alias AGPL source archives from that tag.

The flow is transactional for tracked files. Gates must not generate diffs; if
they do, the script restores the clean starting tree and asks for generated
output to be committed first. Failure after the commit or tag deletes only a
tag created by the current run, rewinds the release commit with a non-destructive
mixed reset, and restores the tracked tree.

The script does not push. Inspect the result first:

```bash
git show --stat HEAD
git cat-file -t vX.Y.Z       # tag
jq -r .version package.json  # X.Y.Z
sha256sum site/downloads/mailshade-vX.Y.Z-source.tar.gz
```

Then push the branch and tag:

```bash
git push origin main
git push origin vX.Y.Z
```

## Historical `verify:release` inventory

`pnpm verify:release` is the local release gate. It runs:

- formatting, ESLint, TypeScript, DNR rule, locale, and Hawk wiring checks;
- all extension unit/integration/component tests;
- the production WXT build and bundle budgets;
- the repository-side CWS manifest/permission/privacy metadata contract
  (`remote_dashboard_verified=false` remains an explicit operator gate);
- webhook typecheck, tests, and build;
- SEO catalog validation, typecheck, and deterministic static build;
- localized Chrome Web Store copy and asset checks;
- the complete Playwright extension suite;
- WXT zip creation;
- packed-zip Chromium smoke, including manifest privacy assertions and the
  complete per-profile grant lifecycle: synced Gmail enablement intent with no
  local grant produces 0 block rules, intent plus a local grant produces
  the exact direct catalog rules plus its derived Gmail-proxy variants, paired
  benign proxy controls remain allowed, and revocation returns to 0.

The repository is not a pnpm workspace, so the release script explicitly
installs `apps/webhook` and `landing-seo` rather than assuming their dependencies
exist.

The committed static export uses the fixed Next.js build ID
`mailshade-static-v1`. Re-running `pnpm --dir landing-seo seo:publish
--no-deploy` on unchanged inputs must leave both the generated-file checksums
and the Git diff unchanged; otherwise the release tree is not reproducible and
must not be tagged.

## Historical tag-triggered CI — do not dispatch

Pushing `v*.*.*` starts `.github/workflows/release.yml`. The job checks out full
history and first runs `pnpm check:release-tag`, which rejects a mismatched tag,
version, commit, or changelog.

The source publication and upload jobs use the GitHub `production`
environment. Its release secrets are:

- source publication: `VPS_HOST` or `VPS_IP`, plus `VPS_USER`,
  `VPS_DEPLOY_PATH`, `VPS_DEPLOY_KEY`, and `VPS_KNOWN_HOSTS`;
- CWS submission: `CWS_EXTENSION_ID` fixed to
  `opdjbaphkkfkngiaafcdaommanebfamn`, plus `CWS_PUBLISHER_ID`,
  `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, and `CWS_REFRESH_TOKEN`.

The repository is private and its current GitHub plan does not provide a usable
required-reviewer environment gate. Submission therefore uses the separate
manual-dispatch workflow `.github/workflows/cws-publish.yml` and the existing
`production` environment secrets. Merely pushing a tag cannot call the CWS
publish endpoint. The workflow dispatcher must type the immutable release tag,
the successful tag workflow run ID, the package version visibly confirmed in
the Developer Dashboard, and the literal confirmation phrase. The workflow
fails unless all four values agree.

Both workflows use the global `mailshade-production-release` concurrency group.
It serializes active source/upload/publish mutations, including a publish
started while another release run is active. GitHub does not keep a concurrency
slot after the tag workflow has completed, so it does **not** reserve the
mutable CWS draft during the idle Dashboard-review gap. Do not push another
release tag and do not perform any manual/API package upload until the current
receipt is either submitted or deliberately abandoned.

This is an operational exclusion, not a remote-content proof. The CWS API can
report upload/submission state and, in some responses, a version; it cannot
return the current unsubmitted draft ZIP hash. The receipt proves which local
ZIP the tag workflow sent, while the operator's immediate Dashboard version
check and the no-other-upload rule protect the gap. The manual workflow must
not be described as cryptographically proving the remote draft bytes.

`VPS_KNOWN_HOSTS` contains the pre-verified OpenSSH host-key line(s), not a
filename. CI validates that content with `ssh-keygen`, writes it to a mode-0600
file, and exports the path as `VPS_KNOWN_HOSTS_FILE`. Source publication uses
`StrictHostKeyChecking=yes` with that pinned file and never learns a host key at
release time.

CI then independently repeats the extension, webhook, SEO, store, E2E, bundle,
and packed-zip gates. Headed MV3 tests run under Xvfb. Only after every gate
passes does it produce:

- `.output/mailshade-X.Y.Z-chrome.zip`;
- `.output/SHA256SUMS`;
- `site/downloads/mailshade-vX.Y.Z-source.tar.gz` and checksum;
- `site/downloads/mailshade-source.tar.gz` current aliases.

These files are uploaded as the `mailshade-vX.Y.Z-chrome` Actions artifact with
90-day retention. The Actions artifact is the Edge/operator handoff, not the
long-term source host. The workflow then:

1. publishes and verifies the immutable source archive;
2. runs `cws-submit.ts --upload-only` against the fixed item and stores a
   receipt bound to tag, commit, version, ZIP SHA-256, and logical payload hash;
3. uploads that receipt as a second, run-scoped Actions artifact and completes
   without a publish request;
4. requires the operator to save and review every Dashboard tab, confirm the
   visible package version, and manually run **CWS publish** within 24 hours;
5. has the manual workflow verify that the selected run is a successful
   tag-triggered `release.yml` run for the selected tag commit, download both
   artifacts from that exact run, verify tag/version/checksums/receipt, and run
   `cws-submit.ts --publish-only`.

CWS submission is never allowed to target a second item, and upload success no
longer implies that a publish request was made. The 24-hour limit comes from
the receipt and the CWS asynchronous-status window; if it expires, do not
weaken the checks or edit the receipt.

## Historical source-publication procedure — do not execute

The direct SSH publication and recovery commands in this section are
superseded. The current webhook Jenkins job does not cover this source path.

`scripts/build-source-archive.mjs` rejects a dirty tree. With no explicit ref it
resolves `v<package.json version>`, so a later commit that still says `1.0.0`
cannot silently replace the 1.0.0 source with `HEAD`.

For a specific release:

```bash
pnpm build:source-archive -- vX.Y.Z
```

The tag workflow owns release-source publication. It calls the dedicated
append-only deploy after building the archive:

```bash
bash scripts/deploy-source.sh vX.Y.Z
```

Use that command manually only as a recovery/retry for the same immutable tag.
It accepts an identical repeat and refuses to overwrite a conflicting remote
versioned archive or checksum. Normal full/static site deploys preserve
`site/downloads/`; they are not the release-source publication mechanism.

A local recovery invocation reads `.env.local` and requires `VPS_USER`,
`VPS_DEPLOY_PATH`, `VPS_DEPLOY_KEY`, `VPS_KNOWN_HOSTS_FILE`, and either
`VPS_HOST` or `VPS_IP`. The known-hosts file must already contain the verified
key for every hostname or address that can be selected, including the IP
fallback.

Verify both the current alias and versioned URL:

```bash
curl -fsSLO https://mailshade.org/downloads/mailshade-source.tar.gz
curl -fsSLO https://mailshade.org/downloads/mailshade-source.tar.gz.sha256
sha256sum -c mailshade-source.tar.gz.sha256

curl -I https://mailshade.org/downloads/mailshade-vX.Y.Z-source.tar.gz
```

The public entry point is `https://mailshade.org/source/`.

`bash scripts/deploy-source.sh --dry-run vX.Y.Z` validates its arguments and
prints the immutable source publication plan without a remote mutation.

## Historical Store handoff — not the current candidate workflow

Before pushing the tag, save any intentional listing-copy/media edits on the
existing CWS item as described in
`docs/operator-runbooks/chrome-web-store-submit.md`; the package API does not
rewrite dashboard listing fields.

After the tag is pushed:

1. The workflow builds the ZIP and source from the same immutable tag, writes
   checksums, and runs all release gates.
2. It publishes and verifies the versioned corresponding source first.
3. It runs `cws-submit.ts --upload-only`, which re-checks
   tag/version/manifest/checksum/store assets, re-hashes the upload bytes,
   rejects policy warnings, active submissions, and already-published target
   versions, targets only `opdjbaphkkfkngiaafcdaommanebfamn`, and emits an
   immutable upload receipt without calling publish.
4. Save and review Listing, Privacy practices, and Distribution in the
   Dashboard. Immediately before continuing, confirm that the existing item
   visibly shows the uploaded `X.Y.Z` package. Do not upload another package
   through the Dashboard, API, or a newer release run during this gap.
5. From the Actions page, manually run **CWS publish** with:
   - `release_tag`: `vX.Y.Z`;
   - `release_run_id`: the numeric ID of the successful tag-triggered
     `release` run which produced both artifacts;
   - `dashboard_version`: `X.Y.Z`, copied only after the immediate Dashboard
     check;
   - `confirmation`: `SUBMIT_EXISTING_CWS_ITEM`.
6. The manual workflow checks the run path/event/conclusion/tag commit,
   downloads both named artifacts by run ID, validates the ZIP checksum and
   receipt binding, and accepts only the expected submitted/recovery state. It
   also rechecks remote policy and submission state before publishing. Confirm
   the Dashboard shows **Pending review** on the existing item.
   A matching **Staged** state is not success: it means review finished but the
   item is still unpublished and requires a separate, explicit
   `STAGED_PUBLISH` decision. The default publish workflow stops fail-closed in
   that state.
7. If shipping Edge, download `mailshade-vX.Y.Z-chrome`, verify
   `.output/SHA256SUMS`, and upload that exact compatible ZIP manually.

For a local no-network rehearsal against the downloaded artifact:

```bash
node --experimental-strip-types scripts/release/cws-submit.ts \
  --dry-run .output/mailshade-X.Y.Z-chrome.zip
```

Canonical submission copy and privacy answers live in
`marketing/store/store-listing.md`, `marketing/store/privacy-practices.md`, and
`docs/CWS-LISTING-PASTE.md`.

## Historical failure and undo

These old rollback examples are not instructions to alter the current worktree
or remove another contributor's changes.

The script rolls back its own failures automatically. To undo a successful
local release before pushing:

```bash
git tag -d vX.Y.Z
git reset --mixed HEAD~1
git checkout -- package.json CHANGELOG.md
```

To preview changelog generation without changing files:

```bash
LAST="$(git describe --tags --abbrev=0 2>/dev/null || echo '')"
node scripts/build-changelog.mjs \
  --since="$LAST" \
  --to=HEAD \
  --version=vX.Y.Z-preview \
  --unreleased
```

## Key files

| Path                                      | Purpose                                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `scripts/release.sh`                      | transactional local version, gate, commit, tag, and source flow                          |
| `scripts/verify-release-tag.mjs`          | immutable tag/version/commit/changelog verifier                                          |
| `scripts/build-source-archive.mjs`        | versioned deterministic corresponding-source builder                                     |
| `scripts/check-extension-zip.mjs`         | packed manifest, service-worker, and 0 → packaged count → 0 local-grant/DNR smoke        |
| `scripts/check-cws-metadata-contract.mjs` | repository manifest → Dashboard paste contract (remote state remains manual)             |
| `scripts/release/cws-submit.ts`           | fail-closed, receipt-bound CWS upload and publish phases                                 |
| `.github/workflows/release.yml`           | tag build, source publication, receipt-bound CWS upload, and Edge artifact handoff       |
| `.github/workflows/cws-publish.yml`       | explicit manual gate that validates one release run and submits its receipt-bound upload |
| `scripts/deploy-source.sh`                | append-only source publication with immutable conflict checks                            |
| `scripts/deploy.sh`                       | full application/site deploy that preserves source downloads                             |
| `scripts/deploy-static.sh`                | SEO/static deploy that preserves source downloads                                        |
| `site/source/index.html`                  | public corresponding-source entry point                                                  |
