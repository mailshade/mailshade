<!-- markdownlint-disable MD013 MD034 MD060 -->

# Marketing-burst launch copy

Templates the operator copy-pastes on **approval day** — after Chrome Web Store
moves the listing from `In review` to `Published`. Campaign-specific URLs stay
as placeholders; the source-archive listing URL is fixed at
`https://mailshade.org/source/`. The operator runs one find-replace pass before
publishing.

This directory is the runtime artifact of `docs/operator-runbooks/chrome-web-store-submit.md`
step "approval-day marketing burst" and is driven by the
`marketing/launch/launch-day-schedule.md` minute-by-minute timeline.

> Not to be confused with `docs/operator-runbooks/beta-recruitment.md`, which
> uses the community-validation pitch from `docs/10-launch-checklist.md §3`
> after a public release (or for a clearly labelled immutable candidate).
> These files are the one-time public-launch pitches — they say "Mailshade is
> live" and include the install link.

## Files in this directory

| File                                               | Channel               | When            | Cap         |
| -------------------------------------------------- | --------------------- | --------------- | ----------- |
| [`show-hn.md`](show-hn.md)                         | Hacker News (Show HN) | T+0 (00:01 PST) | 1 post      |
| [`twitter-thread.md`](twitter-thread.md)           | Twitter/X thread      | T+1h            | 8–12 tweets |
| [`reddit-privacy.md`](reddit-privacy.md)           | `/r/privacy`          | T+2h00          | 1 post      |
| [`reddit-selfhosted.md`](reddit-selfhosted.md)     | `/r/selfhosted`       | T+2h05          | 1 post      |
| [`reddit-degoogle.md`](reddit-degoogle.md)         | `/r/degoogle`         | T+2h10          | 1 post      |
| [`reddit-chrome.md`](reddit-chrome.md)             | `/r/chrome`           | T+2h15          | 1 post      |
| [`launch-day-schedule.md`](launch-day-schedule.md) | timeline + rollback   | reference doc   | n/a         |

## Find-replace checklist — run BEFORE publishing

Every template uses these five literal placeholders. The operator does one
find-replace pass (Cmd+E in most editors, or a `sed` invocation) and then runs
the verifier below.

| Placeholder           | Expected value                                                                        | Source                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `{{install_url}}`     | `https://chromewebstore.google.com/detail/mailshade/opdjbaphkkfkngiaafcdaommanebfamn` | Exact published identity verified by `node scripts/check-cws-publication.mjs`          |
| `{{review_url}}`      | `{{install_url}}/reviews`                                                             | Derived from `{{install_url}}`                                                         |
| `{{founders_url}}`    | Polar deep link for the Founders Lifetime tier                                        | `docs/polar-products.md` — `https://buy.polar.sh/mailshade-founders-lifetime`          |
| `{{discord_url}}`     | Optional permanent Discord invite                                                     | `docs/operator-runbooks/discord-setup.md`; remove the whole Discord clause when unused |
| `{{operator_handle}}` | Operator's Twitter/X handle (e.g. `mailshade_app` or personal handle)                 | `docs/operator-runbooks/account-handles.md`                                            |

## Verify the find-replace was complete

After running the find-replace pass, this one-liner MUST return zero matches.
If it prints anything, do NOT publish — a placeholder is still in the copy.

```sh
grep -nE '{{[a-z_]+}}' marketing/launch/*.md
# expect: no output, exit 1 from grep (no matches)
```

## What this directory deliberately does NOT contain

- **Substituted campaign URLs.** The templates keep placeholders even though
  the expected CWS identity is fixed above; no real Polar
  links, no real optional Discord invite, no real Twitter handle. Templates with baked
  URLs go stale the moment a URL changes; the placeholder model defers that
  risk to a single 30-second find-replace pass at publish time.
- **A GitHub repository promise.** User-facing source links point to the
  versioned archives and checksums currently listed at
  `https://mailshade.org/source/`. Before describing an archive as
  corresponding source, the operator must verify that its version matches the
  installed public package. Feedback goes to `support@mailshade.org` or the
  configured community channel.
- **Community-validation copy.** That lives in
  `docs/10-launch-checklist.md §3` and is invoked by
  `docs/operator-runbooks/beta-recruitment.md`. It is a post-public feedback
  flow (or an explicitly labelled candidate flow), not a submit gate.
- **Subreddit-rule walkthroughs.** Each subreddit's posting etiquette is
  documented at the top of the per-subreddit file (best post time, AutoModerator
  gotchas) — full rule walkthroughs belong in `docs/operator-runbooks/`.

## See also

- [`launch-day-schedule.md`](launch-day-schedule.md) — minute-by-minute timeline and rollback playbook.
- `docs/operator-runbooks/chrome-web-store-submit.md` — the runbook this directory plugs into.
- `docs/phase3-launch-playbook.md` — phase 3 operator playbook (parent doc).
- `docs/hotfix-playbook.md` — what to do if a critical bug surfaces in the first 24h.
