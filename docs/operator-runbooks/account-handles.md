<!-- markdownlint-disable MD013 MD034 MD031 -->

# Account handle reservation — @mailshade on GitHub, Twitter/X, npm

Operator-facing runbook. Run this **before** the trademark filing if possible, **definitely before** the marketing burst. The goal: claim the `@mailshade` handle on three platforms so links in the store listing, README, Show HN post, and Twitter thread all resolve to the same brand. **If any one of the three is already taken**, this runbook also tells you the fork point (rename the brand or pick a variant).

## Preconditions

- An email address dedicated to the operator role of Mailshade (per `.dev-profile/developer.md` this is `[operator email withheld]`).
- A phone number for SMS verification (Twitter requires it; GitHub will ask if any anti-abuse heuristic trips).
- A GitHub account that can create the free `mailshade` organization. The
  operational repository may remain private; public release source is served
  independently at `https://mailshade.org/source/`.
- 20 minutes.
- The domains `mailshade.com` and `mailshade.app` are already in the operator's Namecheap cart or owned (cross-link `dns-and-email-forwarding.md`); having domains in hand before the handle scan means you can shop a brand variant in a single sitting if `@mailshade` is taken on one platform.

## Steps

1. **Pre-flight availability scan, do not commit yet.** Open three tabs:
   - <https://github.com/mailshade> — if the page shows `404 — This is not the web page you are looking for`, the GitHub username is **available**. Any account / org page rendering means it is taken.
   - <https://twitter.com/mailshade> — same logic. A `This account doesn't exist` page = available.
   - <https://www.npmjs.com/~mailshade> — `not found` = available for user handle; also check <https://www.npmjs.com/org/mailshade> for the org reservation.
2. **Decision gate.** If any one of the three is taken on a name that looks active (recent commits / tweets / packages), **STOP**. Either negotiate with the owner (long-shot) or pick a variant — `mailshade-app`, `mailshade-io`, `usemailshade`, `getmailshade`. Re-run step 1 against the variant. Update the launch-tracker issue body to record the chosen handle if it differs from `@mailshade`. Do **NOT** proceed if one platform diverges from the other two — the brand must be consistent across all three.
3. Reserve **GitHub organization** at <https://github.com/organizations/new>. Pick the **Free** plan. Organization name `mailshade`. Contact email `[operator email withheld]`. The org defaults to "My personal account" as the owner — leave it. Skip the "invite teammates" prompt. Verify the org renders at <https://github.com/mailshade>.
4. Reserve **Twitter/X handle** at <https://twitter.com/i/flow/signup>. Sign up with `[operator email withheld]`. When asked to pick a username, enter `mailshade`. If Twitter suggests alternates, that means `mailshade` is taken — go back to step 2. Complete phone-number SMS verification. Skip onboarding flows (do not pick interests, do not follow accounts) — the goal is reserving, not engaging. Profile picture and bio come later as part of the marketing burst playbook (`marketing/launch/launch-day-schedule.md`, authored by phase3-w1-t5).
5. Reserve **npm scope**. Create the user account at <https://www.npmjs.com/signup> using `[operator email withheld]`; pick username `mailshade-bot` (the user account is **not** the org; npm requires a distinct human-user account that owns org memberships). Then create the org:
   ```sh
   npm login                 # one-time, pastes a token into ~/.npmrc
   npm org create mailshade  # creates the @mailshade scope, free for OSS packages
   ```
   Confirm the org exists at <https://www.npmjs.com/org/mailshade>.
6. **2FA on all three immediately**, before adding any content. GitHub: Settings → Password and authentication → Enable 2FA (TOTP via Authy / 1Password). Twitter: Settings and privacy → Security and account access → Security → Two-factor authentication → Authentication app. npm: Account → Two-factor authentication → enable. Save the recovery codes to the password manager. Skipping 2FA on a brand handle before launch is the #1 way to lose it.
7. **GitHub-only:** keep the existing operational repository private unless a
   separate, reviewed publication decision is made. Do not create a duplicate
   public release repository or describe GitHub as the source-distribution
   contract. Each shipped package links instead to the matching AGPL-3.0 source
   archive and checksum at <https://mailshade.org/source/>.
8. **Twitter-only:** lock the account until launch day. Settings → Privacy → Audience and tagging → enable **Protect your posts**. Re-open it as part of the launch-burst playbook on approval day — until then a public empty account just leaks brand info to scrapers.
9. **npm-only:** publish a stub package to lock the name. From a scratch directory:
   ```sh
   mkdir mailshade-stub && cd mailshade-stub
   npm init -y
   # edit package.json: "name": "@mailshade/stub", "version": "0.0.0",
   #                    "private": false, "description": "Placeholder."
   npm publish --access public
   ```
   This prevents a name-squatter from publishing `@mailshade/foo` between now and the first real Mailshade package release.
10. Record the three handle URLs in the launch tracker issue under `## Accounts & Legal — Handles`:
    - <https://github.com/mailshade>
    - <https://twitter.com/mailshade>
    - <https://www.npmjs.com/org/mailshade>

## Verification

- All three URLs resolve to a logged-out viewer as `mailshade`-owned pages (not 404, not "user does not exist").
- 2FA recovery codes from step 6 are saved to the password manager — confirm by opening 1Password / Bitwarden vault.
- `npm view @mailshade/stub` from any machine returns the stub package JSON without error.
- If an operational repository is used, `gh repo view mailshade/mailshade`
  succeeds for the operator's authenticated CLI. A logged-out 404 is expected
  while that repository remains private and does not affect the public source
  page.
- The launch tracker checkbox `- [ ] @mailshade reserved on GitHub / Twitter / npm` is ticked.

## Done when

> Owning DoD: operator-action: GitHub organisation @mailshade, Twitter/X @mailshade, npm @mailshade handles reserved
