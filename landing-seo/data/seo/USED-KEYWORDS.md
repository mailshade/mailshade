# Used keywords / slugs — progress tracker

Purpose: stop the agent from making two pages for the same primary
keyword or reusing a slug. This file + `git log` are the source of
truth for what's done. A keyword whose slug is not listed here is
pending.

Update format — after each generated page, append to the matching
section:

```
- <slug> (primary: "<exact primary keyword from the CSV>")
```

## compare — generated (data/seo/compare/*.json)

- mailshade-vs-ugly-email (primary: "mailshade vs ugly email")
- mailshade-vs-trocker (primary: "mailshade vs trocker")
- mailshade-vs-pixelblock (primary: "mailshade vs pixelblock")
- mailshade-vs-gblock (primary: "mailshade vs gblock")
- ugly-email-alternative (primary: "ugly email alternative")
- best-email-tracker-blocker (primary: "best email tracker blocker")
- email-tracker-blocker-open-source (primary: "email tracker blocker open source")

## guide — generated (data/seo/guide/*.json)

- how-to-block-email-tracking (primary: "how to block email tracking")
- how-to-tell-if-an-email-is-tracked (primary: "how to tell if an email is tracked")
- how-to-stop-read-receipts (primary: "how to stop read receipts in email")
- how-to-remove-tracking-pixels-in-gmail (primary: "how to remove tracking pixels in gmail")
- how-to-block-tracking-pixels-in-outlook (primary: "how to block tracking pixels in outlook")
- how-email-tracking-works (primary: "how does email tracking work")
- how-to-know-if-someone-read-your-email (primary: "how to know if someone read your email")
- how-to-block-click-tracking-links (primary: "how to block click tracking links")
- are-email-tracking-pixels-legal (primary: "are email tracking pixels legal")
- how-to-stop-sales-emails-tracking-you (primary: "how to stop sales emails tracking you")
- how-to-block-email-tracking-on-superhuman (primary: "how to block email tracking on superhuman")
- how-to-audit-an-email-tracker-blocker (primary: "how to audit email tracker blocker")

## platform — generated (data/seo/platform/*.json)

- email-tracker-blocker-for-gmail (primary: "email tracker blocker for gmail")
- email-tracker-blocker-for-outlook (primary: "email tracker blocker for outlook")
- email-tracker-blocker-for-superhuman (primary: "email tracker blocker for superhuman")
- email-tracker-blocker-for-office-365 (primary: "email tracker blocker for office 365")
- email-tracker-blocker-for-yahoo-mail (primary: "email tracker blocker for yahoo mail")
- email-tracker-blocker-for-protonmail (primary: "email tracker blocker for protonmail")

## ROADMAP status

All CSV rows now have their primary keyword listed above: compare 7/7,
guide 12/12, platform 6/6 — **25/25 pages generated**. ROADMAP complete.
