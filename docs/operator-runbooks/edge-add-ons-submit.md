<!-- markdownlint-disable MD013 MD034 -->

# Microsoft Edge Add-ons submission — Mailshade release update

Operator-facing runbook for submitting the same checksum-verified Chromium
package to Microsoft Edge Add-ons after the Chrome update enters review. The
Edge program has no registration fee, but Microsoft does not promise a fixed
certification time. The current Partner Center flow also differs materially
from CWS: extension name and short description come from the manifest,
description is capped at 10,000 characters, and privacy declarations are on a
dedicated page. Reference:
<https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>.

## Preconditions

- Download the `mailshade-vX.Y.Z-chrome` artifact from the successful immutable-tag release workflow. Verify `.output/SHA256SUMS`, record the Chrome zip hash, and use that exact file for both stores. **Do not rebuild locally between submissions.**
- A Microsoft account that is the primary owner of a Partner Center account
  enrolled in the Microsoft Edge program. Registration is free. Individual
  and company accounts are supported; company verification can take from a
  few days to a few weeks. Follow the current Microsoft registration guide:
  <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/create-dev-account>.
- The exact Chrome artifact has been smoke-tested in Microsoft Edge. If it
  fails in Edge, fix the repository and cut a new version/tag; never alter or
  repack the already checksummed ZIP.
- Listing assets: `marketing/store/icon-300.png` (the current form recommends
  300×300 and accepts at least 128×128), the five 1280×800 screenshots, the
  canonical listing/privacy/permission files, and an optional YouTube video
  URL. The repository MP4 is not itself a Partner Center video URL.

## Steps

1. Open <https://partner.microsoft.com/dashboard/microsoftedge/>. Sign in with the operator's Microsoft account. If this is the first session, accept the Edge Add-ons developer agreement (one-time click-through, no fee).
2. Open the existing Mailshade item (or **+ New extension** only if Mailshade has never been submitted to Edge). Upload the exact `.output/mailshade-X.Y.Z-chrome.zip` from the tag workflow artifact. Wait for the upload + manifest parse.
3. **Availability** tab:
   - **Markets** — `All available markets` unless legal counsel has restricted.
   - **Visibility** — `Public`, unless an intentional release decision says
     otherwise. `Hidden` removes search/browse discovery but preserves a
     direct listing URL.
4. **Properties** tab:
   - **Category** — choose `Productivity` if offered by the current form; do
     not invent a sub-category that the dashboard does not show.
   - **Website** — `https://mailshade.org`.
   - **Support contact** — `support@mailshade.org` (live thanks to `dns-and-email-forwarding.md`).
5. **Store listings** tab → English (United States):
   - **Extension name** and **Short description** are read-only values from
     the uploaded manifest. Verify they identify Mailshade and accurately
     describe the release. If not, fix the manifest and cut a new immutable
     version; do not try to override them in Partner Center.
   - **Description** — paste the canonical Full description from
     `marketing/store/store-listing.md`. It is currently below Edge's
     10,000-character maximum. If the canonical copy later exceeds the cap,
     define and review an explicit Edge variant in the repository before
     submission; do not improvise a dashboard-only claim.
   - **Extension logo** — upload `marketing/store/icon-300.png`. The current
     form requires one square logo per listed language, recommends 300×300,
     and accepts a minimum of 128×128.
   - **Screenshots** — upload the same five 1280×800 files from
     `marketing/store/screenshots/`. Edge currently allows up to six and also
     accepts 640×480.
   - **YouTube video URL** — optional. If used, paste the URL of the uploaded
     video and disable ads on it; do not paste `marketing/store/promo.mp4`.
   - **Search terms** — optional, at most seven terms and 21 words total,
     each term no more than 30 characters. Use:
     `email tracking`, `pixel blocker`, `email privacy`, `gmail`, `outlook`,
     `superhuman`, `mailshade`.
6. **Privacy** tab — complete the current dedicated privacy flow:
   - **Single Purpose** — paste the canonical sentence from
     `docs/CWS-LISTING-PASTE.md`.
   - **Permission justification** — fill each dashboard field from
     `docs/permissions-justification.md`. The required blocking permission is
     `declarativeNetRequest`: it provides implicit third-party block
     capability, while Mailshade creates initiator-scoped dynamic rules only
     after `chrome.permissions.contains` confirms the optional webmail grant.
   - **Remote code** — `No, I am not using remote code`. Mailshade is MV3 and
     executes only code packaged in the immutable ZIP.
   - **Data usage** — disclose every applicable category from
     `marketing/store/privacy-practices.md`, including local/in-memory
     handling, Chrome Sync, paid paths, and explicit-opt-in Hawk reports from
     extension UI pages. Content scripts and the background service worker do
     not start Hawk.
   - **Privacy policy** — `https://mailshade.org/privacy`.
   - Tick the required data-use certifications only after the declarations
     match the canonical files.
7. **Notes for certification** (free text, only the reviewer sees) — paste this reviewer orientation:
   > Mailshade blocks requests that match its source-reviewed tracking-pixel endpoint catalog on six separately opted-in webmail integrations and stores minimized detections in local IndexedDB. Dynamic rules are created only after the matching webmail grant exists and are scoped to that initiator. Chrome may sync preferences; paid actions use optional Polar/Mailshade-auth origins, and privacy-filtered crash reports from extension UI pages require explicit opt-in (content scripts and the background service worker do not start Hawk). To reproduce, grant Gmail access and open a controlled message containing a catalog-matched pixel plus its paired same-host benign image; the tracker request is blocked, the benign control loads, and the local indicator appears when Gmail exposes stable message identity.
8. Top-right **Submit for review**. Edge's pre-submit lint surfaces issues inline; address each. Click **Submit**.
9. Take a screenshot showing version `X.Y.Z`, timestamp, and the resulting state: **In review** for a first submission, or **In the store. Update in review** when an existing public item is being updated. Save it as `docs/operator-runbooks/_evidence/edge/submitted-X.Y.Z-<YYYY-MM-DD>.png` (gitignored). Paste the tag, zip SHA-256, and submission timestamp into the release tracker.

## Verification

```sh
# 1. Same immutable zip as CWS — verify the workflow checksum, then record it
(cd .output && shasum -a 256 -c SHA256SUMS)
shasum -a 256 .output/mailshade-X.Y.Z-chrome.zip

# 2. Listing copy fits Edge's stricter 10K long-description cap
awk '/^## Full description$/,/^## /{print}' marketing/store/store-listing.md | head -n -1 | wc -c
# If this is >10000, stop and add/review a repository-tracked Edge variant.

# 3. Privacy + ToS URLs are live (Edge bot will fetch at submit time)
curl -fsS -o /dev/null -w "privacy: %{http_code}\n" https://mailshade.org/privacy
curl -fsS -o /dev/null -w "terms:   %{http_code}\n" https://mailshade.org/terms
# expect: 200 + 200
```

- The Edge Partner Center dashboard at <https://partner.microsoft.com/dashboard/microsoftedge/> shows Mailshade version `X.Y.Z` with `In review` or `In the store. Update in review`, as appropriate, plus a submission timestamp.
- The sha256 of the zip uploaded to Edge equals the sha256 uploaded to Chrome (record both in the launch tracker so the audit trail is explicit).
- Every permission field shown by the current Privacy page matches the corresponding section in `docs/permissions-justification.md`.
- The screenshot from step 9 is saved locally under `_evidence/edge/`.
- The launch tracker checkbox `- [ ] Edge In review (timestamp)` is ticked with the submission timestamp pasted in.

## Done when

> Owning DoD: operator-action: Edge Add-ons developer account created and the same zip submitted
