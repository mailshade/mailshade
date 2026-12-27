# Mailshade Shield — Chrome Web Store candidate preflight

**Status:** `HOLD`. This is a repository-side audit of an unreleased candidate,
not evidence of a saved, submitted, approved, or public Chrome Web Store change.

**Policy checked:** 2026-08-23.

## Current official policy sources

- [Chrome Web Store quality guidelines](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines)
- [Single-purpose FAQ](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq/)
- [Listing requirements](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements)
- [Privacy-field guidance](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
- [Spam policy FAQ](https://developer.chrome.com/docs/webstore/program-policies/spam-faq)

## Repository result

- The candidate purpose remains limited to protecting supported webmail
  inboxes. Optional ad blocking affects only those same explicitly enabled
  inbox origins and is off by default.
- Shield adds no permission and no all-sites access. The candidate DNR,
  storage, optional-host, single-purpose, and network-only limitation text is
  identical between `permissions-justification.md` and
  `CWS-LISTING-PASTE.md`; `pnpm check:cws-metadata` enforces that contract.
- The Shield detailed description, all ten dashboard locales, CWS privacy
  declaration, and public-policy source are synchronized locally. The
  deterministic metadata linter passed with zero errors; its 18 warnings were
  reviewed as natural-language repetition or localized `1 000` formatting,
  not keyword stuffing or a missing commercial fact. A lint result is not
  evidence of store acceptance.
- `pnpm store:check` now requires the localized Shield safety limits in every
  dashboard locale. `pnpm check:cws-metadata` also fails if the listing,
  privacy declaration, or public-policy Markdown/HTML returns to stale
  tracking-only copy.

## Release blockers

- Use a version greater than current-public `1.1.0` and bind every disclosure
  to that exact signed package.
- Complete authenticated live-client coverage and the breakage matrix. Do not
  claim cosmetic removal: provider-native ad rows or placeholders may remain.
- After that coverage, cut the exact version greater than `1.1.0`, run the full
  release gate, deploy and verify the matching public Privacy Policy, and bind
  every disclosure to the immutable package and checksum.
- Do not paste the candidate copy as a listing-only change for public `1.1.0`.
  After the package upload, visually inspect and save every Developer Dashboard
  tab before the one authorized submission on the existing item.
