# Claude pre-external test brief for Mailshade 1.2.1

This brief is the in-house pass that must happen before any paid external
testing order. It does not authorize publishing, paid services, account
creation, external messages, or a leadership claim.

## Target identity

Use only the release-candidate worktree below:

```text
checkout=/Users/local-user/development/mailshade-1.2.1
expected_version=1.2.1
expected_head=<fill after the candidate is committed>
expected_zip_sha256=<fill after the candidate is built>
```

Before testing, record the absolute checkout, `git rev-parse HEAD`, package
version, `git status --short`, candidate ZIP SHA-256, browser version, OS, and
Trocker version/package identity. Stop if the Mailshade tree is dirty or any
identity differs from the frozen candidate.

Mailshade and current-public Trocker must run separately in fresh isolated
profiles under the same conditions. Never enable both extensions together.

## First: verify the known 1.2.1 fixes

Report PASS, FAIL, or NOT TESTED for every item:

1. Repeated unchanged popup refreshes preserve the focused DOM node and do not
   repeatedly announce unchanged live regions.
2. Error, success, allowlist, and safe-link toasts meet WCAG AA text contrast
   in light and dark themes.
3. Danger, success, warning, and clean-state semantic colors are present in the
   packed extension.
4. Accent CTA text meets WCAG AA in both themes.
5. The in-message warning modal and banner remain readable in the supported
   dark-color mechanism; record the exact mechanism instead of claiming that
   arbitrary provider themes were detected.
6. Trial or paid entitlement expiry does not destroy retained history on the
   first popup/report/export action. Verify the grace boundary, export during
   grace, eventual pruning boundary, and upgrade-before-prune behavior.
7. Popup copy describes its 24-hour sender sample as today's data, stays
   scrollable at 360 x 540 in long locales, and preserves focus after an
   unchanged poll.
8. Domain and sender forms submit with Enter, expose associated labels and
   validation errors, and retain a visible keyboard focus indicator.
9. Confirmation dialogs isolate the background, restore focus to the opener,
   and respect both the explicit reduced-motion setting and the operating
   system reduced-motion preference.
10. The link-warning dialog remains usable with long URLs and a short
    viewport, contains provider keyboard shortcuts, and waits for a successful
    global-domain allowance save instead of closing optimistically.
11. Periodic inbox scans pause while the document is hidden and resume once
    when it becomes visible; no duplicate visibility listener or scan loop is
    left behind.
12. User-visible count phrases use the active locale's plural categories, the
    Russian upgrade action means moving to Pro, and the Founders quota is
    consistently the canonical 1,000 seats.
13. Confirmed-event UI says detected/confirmed rather than treating a DOM
    observation alone as proof that a browser network request was blocked.

## What the external tester was going to verify

Test as much of this section as the available environment genuinely supports.
Do not replace an authenticated real-client result with a fixture result.

1. Chrome Web Store style installation and the real native
   permission/onboarding flow.
2. Authenticated Gmail, Outlook/Microsoft 365, Yahoo Mail, and Proton Mail.
   Superhuman is excluded and nothing paid may be purchased.
3. A direct tracking pixel and a Gmail-proxy tracking pixel, each compared in
   extension-disabled control and extension-enabled treatment. Retain Network
   evidence and, where possible, the controlled endpoint request log.
4. Ordinary images, logos, avatars, a tiny benign image, and same-vendor benign
   content as false-positive controls.
5. Ordinary safe links, known tracking redirects, nested redirects, a
   lookalike host, and a `userinfo@host` URL. Record the warning, displayed
   destination, actual navigation decision, and whether the original tracking
   URL was contacted.
6. Mailshade Shield network-ad blocking in every available client, plus
   breakage checks for reading, composing, replying, search, attachments, and
   ordinary links. A remaining provider-native placeholder is not by itself a
   network-blocking failure.
7. Required and optional permissions, absence of `<all_urls>`, client-by-client
   grant/revocation, and sanitized unexpected-outbound-traffic capture.
8. Per-message indication, local history, retention boundaries, filtering, and
   inspectable JSON/CSV export after real events.
9. The same scenarios against current-public Trocker in a separate fresh
   profile, using the same messages, URLs, controls, timing, and browser build.

## Authentication boundary

Do not create accounts, type or capture credentials, solve CAPTCHA, enter a
phone number, buy a subscription, or import a personal mailbox. If an already
authorized synthetic test account is not manually made available, mark that
client and every dependent scenario `NOT TESTED`.

Fixtures and local-origin pages may prove implementation behavior, but their
result must be labelled `FIXTURE`, not authenticated-client evidence.

## Required report

Produce one row per product, client, and scenario with:

- PASS, FAIL, or NOT TESTED;
- environment and exact extension identity;
- steps and expected/actual result;
- screenshot or short video for visible behavior;
- Network/endpoint evidence for request-blocking claims;
- reproducible defect steps;
- evidence scope: `PACKED`, `FIXTURE`, or `AUTHENTICATED LIVE`.

End with a bounded comparison: where Mailshade is better, where Trocker is
better, where they are equal, and what remains unknown. `NOT TESTED` is never a
PASS. Do not declare Mailshade the winner while a hard failure or material
missing-evidence row remains.
