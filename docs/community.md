<!-- markdownlint-disable MD013 MD034 -->

# Mailshade community and support

Canonical user-facing channel policy. Mailshade does not currently promise a
public GitHub repository, issue tracker, or Discussions board. Corresponding
release source is published at `https://mailshade.org/source/`; user reports go
to `support@mailshade.org`, a configured Discord server, or the Chrome Web
Store review/support surface.

## Channels

| Channel                          | Address                                       | Purpose                                                                                                                 | Owner            | Response target                           |
| -------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------- |
| Corresponding source             | <https://mailshade.org/source/>               | Release-matched source archive, `LICENSE`, and SHA-256 checksum. This is a download/audit surface, not a support queue. | Release operator | Published with each store package         |
| Support email                    | `support@mailshade.org`                       | Bugs, setup help, and feature suggestions. This is the stable public support entry point.                               | Operator         | Best effort within 24h on weekdays        |
| Privacy email                    | `privacy@mailshade.org`                       | Privacy-policy questions and data-rights requests.                                                                      | Operator         | Statutory deadline; aim for 7 days        |
| Security email                   | `security@mailshade.org`                      | Private security disclosures.                                                                                           | Operator         | First acknowledgement within 72h          |
| General email                    | `hello@mailshade.org`                         | Press, partnerships, and questions that do not fit another channel.                                                     | Operator         | Best effort within 72h                    |
| DMCA email                       | `dmca@mailshade.org`                          | Copyright notices.                                                                                                      | Operator         | Handle under the applicable legal process |
| Discord                          | `<discord_invite>` when configured            | Optional real-time feedback and community discussion.                                                                   | Operator         | Best effort within 24h on weekdays        |
| Chrome Web Store reviews/support | Fixed item `opdjbaphkkfkngiaafcdaommanebfamn` | Public product feedback and publisher replies.                                                                          | Operator         | Review daily during the first 14 days     |

The five email aliases are configured as forwarders per
`docs/operator-runbooks/dns-and-email-forwarding.md`. Do not publish an
additional support address until its inbox and owner are defined.

## Optional Discord layout

If Discord is used, the operator runbook creates four channels:

- `#general`
- `#bug-reports`
- `#feature-requests`
- `#beta-testing`

Pin one routing message in each channel.

### `#general`

> Welcome to Mailshade. For release-matched source and checksums, see https://mailshade.org/source/. For help, email support@mailshade.org or use the channels here. Please do not post message bodies, full inbox URLs, license keys, or payment details.

### `#bug-reports`

> Found a bug? Email support@mailshade.org with the Mailshade version, browser version, mail client, expected result, actual result, and minimal reproduction steps. You can discuss it in a thread here, but email is the durable support queue. Do not include private message content or credentials.

### `#feature-requests`

> Have an idea? Post it in this channel or email support@mailshade.org. Include the mail client and the user problem; implementation prescriptions are optional.

### `#beta-testing`

> Testing a published release or labelled candidate? State the exact version, mail client, browser version, and one observed result. Candidate downloads must come from the checksum-verified immutable artifact shared by the operator.

## CWS-review reply playbook

Personalise placeholders before posting. Keep replies short, do not request
private data publicly, and route follow-up to `support@mailshade.org` or the
configured Discord invite.

### 5★ review

> Thank you for the 5★ review, {{reviewer_name}}. We are glad Mailshade is useful. Release-matched source and checksums are at https://mailshade.org/source/; feedback is welcome at support@mailshade.org. — the Mailshade team

### 4★ review

> Thank you for the 4★ review, {{reviewer_name}}. If you can share what would make it five, please email support@mailshade.org with your mail client and Mailshade version. — the Mailshade team

### 3★ review

> Thanks for the honest review, {{reviewer_name}}. We would like to understand {{paraphrase_of_complaint}}. Please email support@mailshade.org with the Mailshade version, browser version, mail client, and minimal reproduction steps. Do not send message bodies or license keys. — the Mailshade team

### 2★ review

> Sorry the experience has not been good, {{reviewer_name}}. Please email support@mailshade.org with the Mailshade version, browser version, mail client, expected result, and actual result so we can reproduce it. — the Mailshade team

### 1★ review

> We are sorry Mailshade did not work for you, {{reviewer_name}}. Please email support@mailshade.org with the Mailshade version, browser version, mail client, and any visible error. If the failure is reproducible, it will be assessed through the hotfix playbook. — the Mailshade team

### Spam or abusive review

Do not engage publicly. Flag it in the Chrome Web Store developer dashboard and
record the review URL and reason in the private operator tracker.

## Bug-report → operator-tracker handoff

Reports can arrive by email, Discord, CWS review, or social reply. The operator
copies each reproducible report into the private tracker selected for release
operations. That tracker can be a private repository issue, helpdesk ticket, or
local case log; it is not advertised as a public user dependency.

Record:

```text
Title: <short symptom>
Status: triage | reproduced | fixed | not-reproducible | duplicate
Source: <support email | Discord | CWS review | social reply>
Mailshade version: <X.Y.Z>
Browser + version: <value>
Mail client: <value>
Expected: <value>
Actual: <value>
Reproduction: <minimal steps>
Operator notes: <result and follow-up reference>
```

Reply to the reporter through the same public channel or support email with a
case reference and any safe workaround. Never copy message bodies, full inbox
URLs, license keys, payment data, or private correspondence into a public
thread.

## See also

- [`operator-runbooks/discord-setup.md`](operator-runbooks/discord-setup.md)
- [`operator-runbooks/beta-recruitment.md`](operator-runbooks/beta-recruitment.md)
- [`post-launch-14d.md`](post-launch-14d.md)
- [`hotfix-playbook.md`](hotfix-playbook.md)
- [`../marketing/launch/launch-day-schedule.md`](../marketing/launch/launch-day-schedule.md)
