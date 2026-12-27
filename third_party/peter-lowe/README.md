# Peter Lowe ad-server snapshot

Mailshade Shield uses the pinned `notrackers=1` Adblock Plus-format snapshot
named in `scripts/generate-inbox-ad-rules.mjs`. The source publishes a manually
reviewed domain list and explicitly permits combining and republishing it.

- Homepage: https://pgl.yoyo.org/adservers/
- Inclusion policy: https://pgl.yoyo.org/adservers/policy.php
- Snapshot date: 2026-08-17
- Canonical domain-set SHA-256:
  `bedf5632895dc626703f25565055dc29c89cc16a828e6b755183364b817990b9`
- Transform: domain entries become network-only Chrome DNR block rules scoped
  to one supported webmail initiator per packaged ruleset. Main-frame
  navigation is deliberately excluded.

The source response echoes query parameters in a comment whose order differs
between HTTP clients. The repository therefore retains a deterministic,
sorted snapshot and pins the canonical domain set rather than unstable comment
bytes. Runtime code never downloads or interprets remote filter data.
