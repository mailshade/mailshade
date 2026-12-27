<!-- markdownlint-disable MD013 MD034 -->

# Community validation — five confirmed installs within 14 days

Operator runbook for validating a published Mailshade release, or an explicitly
labelled candidate for the next release, with real users. The current target is
at least five install confirmations through any chosen community channel within
14 days of the public release. This is a post-publication product signal, not a
Chrome Web Store submission gate. Discord is optional.

## Preconditions

- For a public-release cohort,
  `node scripts/check-cws-publication.mjs --expected-version X.Y.Z`
  confirms the existing item `opdjbaphkkfkngiaafcdaommanebfamn`, its public
  version, and the visible **Add to Chrome** action.
- For a candidate cohort, use the exact checksum-verified ZIP produced by the
  immutable tag workflow. Label it with its version and pre-release status; do
  not rebuild or replace an identically versioned ZIP after sharing it.
- Choose at least one feedback channel: CWS support/Q&A,
  `support@mailshade.org`, Discord, or direct replies on a community post. Do
  not require a user to join Discord merely to report a result.
- The product pitch in `docs/10-launch-checklist.md` section 3 has been updated
  with the target version and feedback URL.
- Create a local tracker at
  `docs/operator-runbooks/_local/community-validation.md` (gitignored), or an
  equivalent private sheet.

## Steps

1. Record the exact cohort target in the tracker: public CWS version or
   candidate tag, ZIP SHA-256 when applicable, start date, end date, and chosen
   feedback channel(s).
2. Update only the placeholders in the section 3 pitch:
   `{{version}}`, `{{install_url}}`, and `{{feedback_url}}`. Keep the six-client,
   privacy, Free/Pro, and outbound-path claims unchanged unless their canonical
   sources changed first.
3. Before posting, read the current rules of each chosen community. Adapt the
   introduction and required disclosure to that venue, but do not add
   competitor, popularity, maintenance, review-time, or privacy claims that are
   absent from the canonical pitch.
4. Create these tracker columns:
   - `handle_or_reference`
   - `channel`
   - `version`
   - `mail_client`
   - `date_first_contact`
   - `install_confirmed_at`
   - `result_or_issue_url`
5. Publish the pitch through the chosen channels. For a public release, use the
   fixed CWS item URL. For a candidate, share the immutable artifact plus its
   SHA-256 and explicit sideload instructions; never present a candidate as the
   current store build.
6. Count a confirmation only after the user states that the exact version was
   installed. Record the mail client and at least one observed result, such as:
   the client-specific permission prompt appeared only after enablement, the
   extension loaded without an error, or a controlled known-domain test was
   blocked and represented locally.
7. Turn reproducible failures into a private operator case with version, client, browser
   version, expected result, actual result, and reproduction steps. Do not put
   message bodies, full inbox URLs, license keys, or private correspondence in
   the case.
8. At day 14, record the number of confirmed installs and link the supporting
   tracker rows. The target is at least five. A lower result is documented as a
   recruitment/product-feedback outcome; it does not retroactively block the
   published item or a package submission.

## Verification

For a public cohort:

```sh
node scripts/check-cws-publication.mjs --expected-version X.Y.Z
# expect: exact item id, Published, and the cohort's public version
```

For a candidate cohort:

```sh
(cd .output && shasum -a 256 -c SHA256SUMS)
unzip -p .output/mailshade-X.Y.Z-chrome.zip manifest.json \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const m=JSON.parse(s);console.log(m.name,m.version,m.manifest_version)})"
# expect: Mailshade X.Y.Z 3
```

- Every counted confirmation identifies the tested version and mail client.
- Reproducible failures have a private operator-tracker reference.
- The day-14 total is recorded even when it is below five.
- No checklist or runbook treats this post-public target as a store-submit
  prerequisite.

## Done when

> Owning DoD: operator-action: At least 5 versioned install confirmations recorded through any available community channel within 14 days of going live; Discord is optional and this is not a submit gate
