<!-- markdownlint-disable MD013 MD034 -->

# Chrome Web Store update — existing published Mailshade item

Operator runbook for updating the existing Mailshade listing. This procedure
must never create a second Chrome Web Store item. The release input is the
artifact built from an immutable `vX.Y.Z` tag, not a locally rebuilt zip.

## Fixed item identity

| Field                                         | Expected value                     |
| --------------------------------------------- | ---------------------------------- |
| Chrome Web Store item ID                      | `opdjbaphkkfkngiaafcdaommanebfamn` |
| Operator account                              | `[operator email withheld]`           |
| Public state at the 2026-07-27 baseline check | `Published`                        |
| Public version at that baseline               | `1.0.3`                            |
| Store card “Updated” date at that baseline    | July 27, 2026                      |

Before uploading anything, run
`node scripts/check-cws-publication.mjs --identity-only` and
open the item from the dashboard URL in `docs/CWS-LISTING-PASTE.md`. Confirm
the account and item ID against the fixed values above, then reconcile the live
public version and Dashboard status with `docs/launch-status.md`. The dated
version and update-date rows in this table are historical baseline evidence,
not mutable upload prerequisites. If an identity field differs unexpectedly,
stop: do not upload a package and do not use **+ New item**.

Also review the public publisher identity before each submission. The display
name is an account-level choice and must be intentionally approved as a
Mailshade-facing name rather than inherited accidentally from the login
account. Confirm the Dashboard shows the verified Official URL
`https://mailshade.org` and the public support contact
`support@mailshade.org`. Do not guess or silently change the legal/trader
identity: resolve any mismatch in the publisher-account settings before
submitting this item, while checking whether the account owns other items that
would be affected.

The expected result is that version `X.Y.Z` enters review on this same item.
The already-published version remains public until Google approves and
publishes the update.

## Listing fields versus package metadata

- A listing-only review can update the Full/Detailed description, localized
  detailed descriptions, screenshots, promotional tiles, category, privacy,
  and distribution. It does not update the extension Title or Short
  description.
- Title and Short description, including all localized variants, are resolved
  from `manifest.json` plus the packaged `_locales` catalogs. Verify them from
  the exact release ZIP; `docs/launch-status.md` is the source of truth for the
  currently public and submitted versions.

Do not duplicate the manifest-controlled Title or Short description in the
listing-only path. For a package update, verify them in the exact release ZIP
with `scripts/check-cws-metadata-contract.mjs`.

## Preconditions

- The release was cut with `pnpm release patch|minor|major`; the annotated tag
  is `vX.Y.Z`, `package.json` is `X.Y.Z`, and `CHANGELOG.md` contains
  `## [vX.Y.Z]`.
- The tag-triggered `.github/workflows/release.yml` run is green, including
  `pnpm verify:release`, packed-extension smoke tests, and
  `pnpm store:check`. Record its numeric Actions run ID; the manual publish
  workflow will reject artifacts from any other run or commit.
- The GitHub `production` environment has the source-deployment and CWS upload
  and publish secrets from `docs/release-pipeline.md`. The repository is private
  and the current GitHub plan does not provide the required-reviewer gate this
  flow would need, so `.github/workflows/cws-publish.yml` is an explicit
  `workflow_dispatch` human gate. In particular, `VPS_KNOWN_HOSTS` contains the
  pre-verified OpenSSH host-key line(s) used for strict corresponding-source
  publication, and `CWS_EXTENSION_ID` equals the fixed item ID above.
- Download and extract the Actions artifact
  `mailshade-vX.Y.Z-chrome`. Use its
  `.output/mailshade-X.Y.Z-chrome.zip`; do not replace it with the output of a
  later local build.
- Verify the enclosed package checksum from the extracted artifact root:

  ```sh
  cd .output
  shasum -a 256 -c SHA256SUMS
  ```

- Publish the corresponding
  `site/downloads/mailshade-vX.Y.Z-source.tar.gz` from the same tag and verify
  that `https://mailshade.org/source/` exposes it before the store update
  becomes public. Follow `docs/release-pipeline.md`.
- Use only the canonical submission sources:
  `docs/CWS-LISTING-PASTE.md` for dashboard field order,
  `marketing/store/store-listing.md` for listing prose,
  `marketing/store/privacy-practices.md` for data declarations, and
  `docs/permissions-justification.md` for permission text.
- The five 1280×800 screenshots and the listing icon exist under
  `marketing/store/` in the `vX.Y.Z` checkout. Keep existing store media
  unless the release intentionally updates it.

## Update procedure

1. Sign in to the Chrome Web Store Developer Dashboard as
   `[operator email withheld]` and open item
   `opdjbaphkkfkngiaafcdaommanebfamn` directly.
2. Repeat the fixed-identity check. Never select **+ New item** and never accept
   a different extension ID. Verify the approved public publisher display name,
   Official URL `https://mailshade.org`, and support address
   `support@mailshade.org`.
3. Choose the matching path: a listing-only update uses the dashboard submit
   button; a package + listing update uses the fail-closed release script after
   all dashboard tabs are saved. Do not mix the two submit paths.
4. On **Store listing**, paste the Dashboard-managed Detailed description in
   the exact form from `docs/CWS-LISTING-PASTE.md`. Do not copy historical text
   from this runbook and do not overwrite manifest-controlled Title/Short
   metadata in a listing-only update. Do not enumerate supported client brands
   in Store metadata; link to the current compatibility page at
   `https://mailshade.org/platform/`. Set category to `Make Chrome Yours` →
   `Privacy & Security`.
5. On **Graphic assets**, retain or upload only the files named in
   `docs/CWS-LISTING-PASTE.md`, including the 440×280 small promo tile and
   1400×560 marquee tile. If updating the promotional video, CWS expects its
   YouTube URL rather than the repository MP4 itself.
6. Add all nine localized listings and paste only their Detailed descriptions
   from `marketing/store/store-locales/_locales/`. Localized names and short
   descriptions are packaged in `src/public/_locales/` and become visible only
   with the next package update. After the applicable review is published,
   verify at least Russian, German, and Japanese public URLs; Overview must not
   remain English.
7. On **Privacy practices**:
   - Paste the single-purpose and permission fields from the paste guide and
     `docs/permissions-justification.md`.
   - Required extension permissions are `declarativeNetRequest`, `storage`,
     `alarms`, `scripting`, `contextMenus`, and `activeTab`.
   - All site access is optional: the seven webmail origins representing six
     clients, `https://api.polar.sh/*`,
     `https://auth.mailshade.org/*`, and the optional
     `https://mailshade.org/*` host grant for the checkout-success bridge. Its
     registered `/upgrade-success*` wildcard admits query strings only; both
     content and background enforce the exact `/upgrade-success` or
     `/upgrade-success/` path before activation.
   - Mark **YES** for Personally identifiable information,
     Financial/payment information, Authentication information, Personal
     communications, Location, Web history, User activity, and Website
     content. Mark only Health information **NO**. Local or in-memory handling
     still counts for this form.
   - Use the explanations in
     `marketing/store/privacy-practices.md`, including Chrome Sync, optional
     paid flows, and explicit opt-in Hawk crash reports from extension UI
     pages. Content scripts and the background service worker do not start
     Hawk; do not imply their coverage or describe Hawk reports as anonymous.
   - Tick all three Limited Use certifications and set the privacy policy URL
     to `https://mailshade.org/privacy`.
8. On **Distribution**, preserve the existing public item settings unless the
   release explicitly changes them: visibility `Public`, pricing `Free`,
   all regions, and contact `support@mailshade.org`. Paid Pro features and
   Polar pricing must remain disclosed in the listing copy.
9. Save every dashboard tab and review its diff.
10. For a listing-only update, choose **Submit for review** in the dashboard.
    For a package + listing update, do not click the dashboard submit button.
    The tag workflow first runs `--upload-only`, publishes an immutable receipt,
    and completes without calling publish. The CWS API cannot read the Dashboard
    listing/privacy fields, so the interval before manual dispatch is the
    required human verification point:

- Save and review Store listing, Privacy practices, and Distribution.
- Open **Package** and immediately confirm version `X.Y.Z` on the fixed item.
- Do not push another release tag and do not upload a package through the
  Dashboard or another API client. The CWS item has one mutable draft.
- Within 24 hours of upload, open Actions → **CWS publish** → **Run workflow**
  and enter:
  - `release_tag`: `vX.Y.Z`;
  - `release_run_id`: the numeric ID of the successful tag-triggered
    `release` run;
  - `dashboard_version`: `X.Y.Z`, as just observed in **Package**;
  - `confirmation`: `SUBMIT_EXISTING_CWS_ITEM`.

The manual workflow and tag workflow share one
`mailshade-production-release` concurrency group, so active upload/publish
jobs cannot overlap. The lock is not held after the tag workflow finishes
and therefore does not protect the idle Dashboard-review interval; the
no-other-upload rule above is mandatory.

The manual workflow checks the selected run, tag commit, version, artifact
names, ZIP checksum, logical package hash, and upload receipt before
`--publish-only`. This proves which tagged ZIP the release job uploaded and
prevents an accidental cross-run receipt. It does not prove a remote draft
hash: CWS does not expose the current unsubmitted ZIP hash. The immediate
Dashboard version check and exclusive-writer procedure cover that API gap.

Local recovery is not an alternative normal path. Use it only when all of
these conditions are recorded in the incident log: there is no valid
run-scoped upload receipt; the failed tag run demonstrably stopped before
calling the CWS upload API; and the Dashboard shows no unresolved draft for
`X.Y.Z`. If the upload call may have started, the status is ambiguous, or a
draft exists, stop and resolve that state instead of uploading again. When
all recovery preconditions are proven, use:

```sh
ZIP=.output/mailshade-X.Y.Z-chrome.zip
RECEIPT=.output/cws-upload-receipt.json
node --experimental-strip-types scripts/release/cws-submit.ts --dry-run "$ZIP"

set -a
source .env.local
set +a
node --experimental-strip-types scripts/release/cws-submit.ts \
  --upload-only --receipt "$RECEIPT" "$ZIP"

# Stop here, save/review Dashboard metadata, then explicitly continue:
node --experimental-strip-types scripts/release/cws-submit.ts \
  --publish-only --receipt "$RECEIPT" "$ZIP"
```

The script is fail-closed to
`opdjbaphkkfkngiaafcdaommanebfamn`; it must report the update as
`Pending review`. A matching `Staged` result is not considered submitted or
published by this workflow; stop and make a separate explicit
`STAGED_PUBLISH` decision. Then open **Package** and confirm manifest
version 3, package version `X.Y.Z`, and the fixed item ID.

11. Record evidence under
    `docs/operator-runbooks/_evidence/cws/submitted-X.Y.Z-YYYY-MM-DD.png`
    (gitignored): item ID, submitted version, review state, and timestamp.
12. Do not announce the new version as available until the public item reports
    `Published` at `X.Y.Z`.

## Verification

From the extracted Actions artifact:

```sh
test -f .output/mailshade-X.Y.Z-chrome.zip
(cd .output && shasum -a 256 -c SHA256SUMS)
test -f site/downloads/mailshade-vX.Y.Z-source.tar.gz
test -f site/downloads/mailshade-vX.Y.Z-source.tar.gz.sha256
```

Before upload and while review is pending:

```sh
node scripts/check-cws-publication.mjs --identity-only
curl -fsS -o /dev/null -w '%{http_code}\n' https://mailshade.org/privacy
curl -I https://mailshade.org/downloads/mailshade-vX.Y.Z-source.tar.gz
```

While review is pending, verify in the dashboard that the submitted package is
`X.Y.Z` on the fixed item and that the existing public release is still
available. After approval, run
`node scripts/check-cws-publication.mjs --expected-version X.Y.Z` before
completing the release handoff.

## Rejection or rollback

Do not mutate or rebuild the uploaded tag artifact. If Google requires a package
change, fix the repository, cut a new semantic version and immutable tag, wait
for its green Actions artifact, and submit that new package to the same item.
If only listing copy needs correction, update the canonical source first and
rerun `pnpm store:check` before changing the dashboard.

## Done when

The existing item `opdjbaphkkfkngiaafcdaommanebfamn` is public at
`X.Y.Z`; the dashboard declarations match the canonical listing, permissions,
and privacy files; and `/source/` serves the versioned corresponding-source
archive produced from the same immutable tag.
