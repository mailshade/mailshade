# Tracker rule and benchmark provenance

The reviewed v2 catalog is the source of truth for every packaged pixel rule,
vendor mapping, positive fixture and same-host benign control. It is generated
as `tracker-rules.v2.json` and records the exact source revisions and review
date used for the 2026-08-16 benchmark.

## Trocker

Mailshade's catalog incorporates the reviewed HubSpot/Sidekick hosts and the
representable open-tracker paths from Trocker
3.4.1's official list at commit
`c68d9f56f22155aaf4bf5b3114f8f23aca50d994`:

- <https://github.com/trockerapp/trocker/blob/c68d9f56f22155aaf4bf5b3114f8f23aca50d994/chrome/lists.js>
- <https://github.com/trockerapp/trocker/blob/c68d9f56f22155aaf4bf5b3114f8f23aca50d994/chrome/tests/samples.js>

URLs use synthetic opaque tokens and no live probe is sent. Trocker is
licensed under Apache License 2.0. Runtime code is not copied. Distribution
attribution is included in `src/public/THIRD_PARTY_NOTICES.txt`.

## EasyPrivacy

Additional literal email-open paths are adapted from the dedicated
`easyprivacy_general_emailtrackers.txt` list at commit
`02ddf9f47b8df5873ad3680d7f7fa5bd71f95446`:

- <https://github.com/easylist/easylist/blob/02ddf9f47b8df5873ad3680d7f7fa5bd71f95446/easyprivacy/easyprivacy_general_emailtrackers.txt>

Only globally useful domain/path patterns representable by Chrome DNR were
selected. Sender-specific retailer and organization paths, encoded generic
patterns, dead roots and broad corporate roots were excluded. A source-derived
synthetic probe can remain for an exact filter whose example hostname is not
currently addressable; such a probe is rule-conformance evidence only and is
never scored as observed tracker traffic.
EasyList/EasyPrivacy offers GPL-3.0-or-later or CC BY-SA 3.0-or-later. The
adapted literal patterns are attributed here and distributed under the
CC BY-SA 3.0 option; Mailshade also publishes the complete modified catalog in
source form.

## Disconnect and official documentation

Several entries are independently corroborated by Disconnect's tracker list at
commit `22c7d6166b6e30f7629ee1b49386855bb9b64a50`:

- <https://github.com/disconnectme/disconnect-tracking-protection/blob/22c7d6166b6e30f7629ee1b49386855bb9b64a50/services.json>

The pinned `services.json` SHA-256 is
`1d8b168c91d81303b64d7cccde2cb4e666a75bc87eae80870ac751542ea1feab`.
No Disconnect list data or runtime code is bundled.

HubSpot, GMass, Customer.io and SparkPost entries additionally cite current
primary vendor documentation in the generated catalog. The HubSpot source directly publishes
the hidden 1 by 1 image on `t.sidekickopen69.com/e1t/o/5/`; Mailshade keeps that
dedicated hostname route-scoped and pairs it with same-host route-sibling and
case-variant controls. SparkPost identifies `spgo.io` as a default engagement
tracking domain, and its firsthand support example distinguishes `/q/` opens;
Mailshade blocks only that route and leaves sibling routes and same-host assets
alone. MailerSend's official tracking guide documents the single-token
`<tenant>.click.mailersend.net/<unique-id>` link shape used by the link
interceptor. Source corroboration establishes the endpoint class; it does not
replace an independently sourced browser benchmark.
