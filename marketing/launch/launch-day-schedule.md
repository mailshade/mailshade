<!-- markdownlint-disable MD013 MD034 MD060 -->

# Launch-day schedule — T+0 minutes

The minute-by-minute timeline for the approval-day marketing burst. T+0 is
**00:01 PST** on the day after Chrome Web Store moves the listing from
`In review` to `Published`. Cross-reference: `docs/phase3-launch-playbook.md`
(parent doc), `docs/operator-runbooks/chrome-web-store-submit.md`
(immediately preceding runbook), `docs/operator-runbooks/README.md`
(operator-runbook index).

## Preconditions

Do NOT execute the timeline below until every box on this list is ticked.
The schedule assumes all five are already true at T-1h.

- **CWS status is `Published`.** Run the public identity check with the exact
  approved version and confirm the same version in the existing dashboard item.
  If it still reads `Pending review`, abort the schedule without rebuilding or
  submitting anything.
- **Recorded release handoff is green.** Use the immutable release and CWS
  publish run IDs from `docs/launch-status.md`; do not rerun preflight against a
  newer checkout after a multi-day store review.
- **The current launch tracker has no unresolved pre-approval gate.** Historical
  roadmap checkboxes and optional programs are not approval-day blockers.
- **Corresponding source is public.** `https://mailshade.org/source/` exposes the release-matched archive and SHA-256 for the packed version. The campaign does not depend on a public GitHub repository.
- **The required find-replace values in `marketing/launch/README.md` are known.** Operator has the install URL, Polar Founders link, review URL, and Twitter handle in a scratchpad. Add the optional Discord invite only when that channel is configured; otherwise remove each complete Discord clause.

## Timeline

Times are **PST** on launch day. Adjust for the operator's local zone with
the offset from `docs/operator-runbooks/account-handles.md` step "operator
timezone".

|          T+ | Action                                                                    | Template                                                                     | Verification                                                                                                                                                                 |
| ----------: | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T-30min** | Run find-replace pass on every file in `marketing/launch/`                | n/a                                                                          | `grep -nE '\{\{[a-z_]+\}\}' marketing/launch/*.md` returns ZERO matches before any post is published.                                                                        |
| **T-15min** | Verify corresponding source for the public version                        | `docs/release-pipeline.md`                                                   | Open `https://mailshade.org/source/` in a private window; the release archive and SHA-256 for the packed version are visible and download successfully.                      |
|  **T-5min** | Verify the deployed hero still uses the exact published `{{install_url}}` | `node scripts/check-cws-publication.mjs`, then the normal static deploy gate | `curl -sI https://mailshade.org` returns 200 and the page body contains the substituted canonical CWS URL.                                                                   |
|     **T+0** | Post **Show HN**                                                          | `marketing/launch/show-hn.md`                                                | The post appears at <https://news.ycombinator.com/show> within 2 minutes. Search by your `{{operator_handle}}` HN account. If `[flagged]` or `[dead]` appears, see rollback. |
|  **T+5min** | Hand-write the first reply on the Show HN post                            | n/a (live)                                                                   | The HN thread has ≥ 1 author comment — HN auto-throttles silent posts.                                                                                                       |
|    **T+1h** | Post **Twitter/X thread**                                                 | `marketing/launch/twitter-thread.md`                                         | Open <https://twitter.com/{{operator_handle}}> in a private window — all 12 tweets appear as a single thread.                                                                |
|  **T+2h00** | Post to `/r/privacy`                                                      | `marketing/launch/reddit-privacy.md`                                         | Open the post URL in a private window — body renders, post is NOT `[removed]`, link-flair is set to `software` or equivalent.                                                |
|  **T+2h05** | Post to `/r/selfhosted`                                                   | `marketing/launch/reddit-selfhosted.md`                                      | Same: private-window check, NOT `[removed]`, link-flair set.                                                                                                                 |
|  **T+2h10** | Post to `/r/degoogle`                                                     | `marketing/launch/reddit-degoogle.md`                                        | Same. Stagger of ≥ 5 minutes between Reddit posts avoids the cross-post spam-filter heuristic.                                                                               |
|  **T+2h15** | Post to `/r/chrome`                                                       | `marketing/launch/reddit-chrome.md`                                          | Same. Four Reddit posts now live across four subs.                                                                                                                           |
|    **T+3h** | First comment-triage sweep                                                | n/a (live)                                                                   | Open HN, Twitter, all four Reddit posts in tabs — reply to every comment with < 4h dwell time. Tone notes are at the top of each `reddit-*.md`.                              |
|    **T+8h** | Second comment-triage sweep                                               | n/a (live)                                                                   | Same. The first 8 hours are where ranking is decided on HN and Reddit; ignored comments → post falls off.                                                                    |
|   **T+12h** | Polar dashboard check                                                     | `docs/operator-runbooks/polar-setup.md`                                      | <https://polar.sh/dashboard> — count Founders Lifetime orders. Below 5 at T+12h is a yellow flag (re-check the install URL); above 20 is on track.     |
|   **T+24h** | Daily review window opens — see `docs/post-launch-14d.md`                 | `docs/post-launch-14d.md`                                                    | Hand-off to the 14-day post-launch playbook. From here every metric is daily, not hourly.                                                                                    |

## Find-replace placeholders

The five placeholders that the `marketing/launch/*.md` templates use.
Run the find-replace once at T-30min — every value is known by then.

| Placeholder           | Expected value                                                                        | Source                                                                              |
| --------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `{{install_url}}`     | `https://chromewebstore.google.com/detail/mailshade/opdjbaphkkfkngiaafcdaommanebfamn` | Verify exact identity/publication with `node scripts/check-cws-publication.mjs`.    |
| `{{review_url}}`      | `{{install_url}}/reviews`                                                             | Derived from `{{install_url}}` — same URL with `/reviews` appended.                 |
| `{{founders_url}}`    | Polar deep link for the Founders Lifetime tier                                        | `docs/polar-products.md` — `https://buy.polar.sh/mailshade-founders-lifetime`.      |
| `{{discord_url}}`     | Optional permanent Discord invite                                                     | Use the configured invite or remove the complete Discord clause from each template. |
| `{{operator_handle}}` | Operator's Twitter/X handle                                                           | `docs/operator-runbooks/account-handles.md` — operator's chosen launch identity.    |

## Rollback / damage control

What to do when one of the four expected failure modes happens. Decision
trees, not paragraphs — the operator is reading this under time pressure.

### Show HN hits the front page (top 30)

- **Reply within 30 minutes of every new comment.** Velocity on HN is comment-driven; a silent author drops off page 1 within an hour.
- **Do NOT delete questions you cannot answer.** Say "I don't have data on that yet, will pull and reply." Then actually pull and reply.
- **Pin the second-best comment.** HN does not have a pin feature, but a thoughtful late-thread reply with concrete numbers will float up. Encourage it by replying substantively to whichever commenter raises the best objection.

### A critical bug surfaces in the first 24h

- **Stop the burst.** Do NOT post to subreddits that have not been posted to yet. Do NOT post additional Twitter threads.
- **Open** `docs/hotfix-playbook.md` and run the hotfix flow — `pnpm test`, the bug regression test, version bump, tag-driven receipt-bound CWS upload, Dashboard review plus **CWS publish** dispatch, Polar webhook re-test, smoke.
- **Comment under each live post** within 90 minutes: "We're tracking a bug in [feature]; fix is in progress, ETA [X hours]. Workaround: [Y]." Honesty preserves trust; silence destroys it.
- **Publish one canonical incident reference** through
  `support@mailshade.org` and the configured community channel so external
  reporters do not have to rely on a Reddit comment.

### Reddit AutoModerator flags a post as spam

- **Modmail the affected sub.** Once per sub, polite, one paragraph: "I posted [link] earlier today, it appears to have been removed by AutoModerator. I'm the author of the project. Is there a rule I missed?" Most subs reinstate within 12h.
- **Do NOT repost the same body within 6 hours.** Reddit's spam filter weights repeat-content heavily — a repost at T+30min after removal will earn a sitewide soft-ban for the operator's account.
- **Move the burst forward in the other three subs.** If `/r/privacy` is dead, the other three still need fresh content; do NOT wait on the appeal.

### Show HN gets flagged or marked `[dead]`

- **Do NOT resubmit.** A resubmit of a flagged Show HN earns an account-level shadow-throttle that takes weeks to clear.
- **Email <hn@ycombinator.com>.** One paragraph: post title, your account name, why you believe it should not have been flagged. Quoted response time is 24–48h; some posts are reinstated.
- **Continue with the Twitter and Reddit timeline.** HN is one channel of four; the burst does not block on it.

## See also

- [`show-hn.md`](show-hn.md) — Show HN post body and title.
- [`twitter-thread.md`](twitter-thread.md) — Twitter/X thread, 12 tweets.
- [`reddit-privacy.md`](reddit-privacy.md) — `/r/privacy` post.
- [`reddit-selfhosted.md`](reddit-selfhosted.md) — `/r/selfhosted` post.
- [`reddit-degoogle.md`](reddit-degoogle.md) — `/r/degoogle` post.
- [`reddit-chrome.md`](reddit-chrome.md) — `/r/chrome` post.
- `docs/post-launch-14d.md` — daily and weekly cadence for the 14 days after T+24h.
- `docs/hotfix-playbook.md` — what to do if a critical bug surfaces during or after the burst.
- `docs/operator-runbooks/chrome-web-store-submit.md` — the runbook that precedes this schedule.
- `docs/phase3-launch-playbook.md` — phase 3 parent operator playbook.
