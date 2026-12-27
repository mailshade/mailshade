<!-- markdownlint-disable MD013 MD034 -->

# Discord server setup — Mailshade community

Operator-facing runbook for the optional Mailshade Discord community. It is not
a Chrome Web Store submission gate. The output is a server with four routing
channels and an invite URL recorded in `docs/community.md`.

## Preconditions

- Discord account exists, logged in at <https://discord.com/channels/@me>. Account email is the operator's `[operator email withheld]`.
- 2FA enabled on the Discord account (User Settings → My Account → Enable Two-Factor Auth). Discord requires server-owner 2FA before moderation actions like channel deletion / role permissions can run.
- A 512×512 PNG of the Mailshade logo at `marketing/store/icon-512.png` (or any branded square — the icon is cosmetic; if missing, skip step 4 and let Discord auto-generate a "M" placeholder, then re-upload after launch).
- 20 minutes.

## Steps

1. From <https://discord.com/channels/@me>, click the **+** icon in the server-list sidebar → **Create My Own** → **For me and my friends** (this defaults the server to a private invite-only model; we will widen by generating a custom invite in step 8).
2. Server name `Mailshade`. Skip the upload-icon prompt for now (return in step 4). Click **Create**. The server lands you on its default `#general` channel.
3. Server settings → **Overview**. Set **Server Region** to the closest to the operator (latency only — does not affect membership). Set **System Messages Channel** to `#general`. Set **AFK Channel** to `None` (no voice channels in the spec). Save.
4. Server settings → **Overview** → **Server Icon** → upload `marketing/store/icon-512.png`. Discord renders at 128×128 in the sidebar; the 512 source provides a clean retina downscale.
5. Create the **four text channels** per the roadmap deliverable. From the channel sidebar's `+` button next to **Text Channels** → create one channel at a time:
   - `general` — Topic `Welcome to Mailshade — say hi and meet other early users.`
   - `bug-reports` — Topic `Found a bug? Email support@mailshade.org; thread here for discussion.`
   - `feature-requests` — Topic `Have an idea? Post it here or email support@mailshade.org.`
   - `beta-testing` — Topic `Published-release and labelled-candidate validation.`

   The four channels are mandatory and must be named **exactly** `#general`, `#bug-reports`, `#feature-requests`, `#beta-testing` (matching the launch tracker checkboxes and the README links).

6. Post and pin the **sticky welcome / routing messages**. For each channel, post the message, then hover → `⋯` → **Pin Message** → confirm. Suggested copy:
   - **`#general`** (drafted welcome):

     > Welcome to Mailshade. Release-matched source and checksums: https://mailshade.org/source/. Help: support@mailshade.org. Bug? → `#bug-reports`. Idea? → `#feature-requests`. Testing a release? → `#beta-testing`.

   - **`#bug-reports`**:

     > Found a bug? Email support@mailshade.org with the Mailshade version, browser version, mail client, expected result, actual result, and minimal reproduction steps. You can discuss it here too. Do not post message bodies, full inbox URLs, license keys, or payment data.

   - **`#feature-requests`**:

     > Have an idea? Post the user problem and mail client here, or email support@mailshade.org. Implementation details are welcome but optional.

   - **`#beta-testing`**:

     > Testing a published release or labelled candidate? State the exact version, mail client, browser version, and one observed result. Candidate downloads must be the checksum-verified immutable artifact shared by the operator.

7. Set baseline **roles + permissions** so `@everyone` cannot mute / manage / delete other members. Server Settings → Roles → click `@everyone` → toggle OFF: Manage Channels, Manage Roles, Kick Members, Ban Members, Manage Messages, Mute Members. Leave ON: View Channels, Send Messages, Add Reactions, Read Message History. Save.
8. Generate the **never-expiring, unlimited-uses invite link**. Right-click on any channel → **Invite People** → bottom of dialog click **Edit invite link**. Set **Expire after** = `Never`, **Max number of uses** = `No limit`. Click **Generate New Link**. Copy the resulting URL (`https://discord.gg/<8-10-char-token>`) — this is the canonical Mailshade invite. **Generate exactly one** of these; if you generate more, each subsequent one cannot be revoked without invalidating earlier ones.
9. **Paste the invite link into `docs/community.md`** at the placeholder `<discord_invite>`. `docs/community.md` is authored by phase3-w1-t5 (community policy doc) — this runbook only tells you to perform the paste once that file exists; if t5 has not landed yet, record the link in the launch tracker issue body and paste it after t5 merges. After paste, run `git add docs/community.md && git commit -m "chore(community): paste production Discord invite"` (the file lives outside this runbook's allowed_paths, so the commit is the operator's, not the worker's).
10. Test the invite end-to-end: open the URL in a private window where you are **not** logged in. Discord should land you on a "Join Mailshade" prompt. Cancel (do **not** create a sock-puppet member); the goal is just to confirm the URL renders the join card and is not 404 / expired / member-cap-exceeded.
11. Record the four channel names + the invite URL in the launch tracker issue under `## Production accounts — Discord`.

## Verification

- The Discord server `Mailshade` exists in the operator's server-list sidebar with the M icon.
- Exactly four text channels exist with the names `#general`, `#bug-reports`, `#feature-requests`, `#beta-testing`. Verify by clicking the server settings → Channels.
- Each of the four channels has **exactly one pinned message**. Click the pin icon in each channel header; expect a single entry.
- The invite URL from step 8 (a) is non-empty (matches `^https://discord.gg/[A-Za-z0-9]{8,12}$`) and (b) opens a "Join Mailshade" card in a logged-out browser tab.
- The launch tracker checkbox `- [ ] Discord server live (invite saved to docs/community.md)` is ticked.

## Done when

> Owning DoD: operator-action: Discord server Mailshade created with channels #general, #bug-reports, #feature-requests, #beta-testing; invite link saved to docs/community.md
