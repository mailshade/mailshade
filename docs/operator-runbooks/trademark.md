<!-- markdownlint-disable MD013 MD034 -->

# Trademark search and filing — Mailshade (USPTO classes 9 + 42)

Operator-facing runbook. Run this **once**, before corresponding source is published and before any paid marketing. The goal: confirm the **MAILSHADE** word mark is clean in the two classes Mailshade actually trades in (downloadable software + SaaS), then file a TEAS Plus application so the word mark is reserved while review runs (median ~9 months).

## Preconditions

- A USPTO account exists at <https://account.uspto.gov> (free, ~3 min, email verification).
- A credit card with **$700 + ~$50 buffer** in available headroom (TEAS Plus is **$350/class** × 2 classes; budget for the USPTO fee bump that may apply by filing day).
- Business entity is **NOT required** yet — you can file as a natural person ("Individual") and assign the mark to the LLC after `business-entity.md` completes. Simpler though if the LLC already exists; if so, run `business-entity.md` first.
- A current logo is **NOT required** — file the **standard character (word mark)** first; the design mark can be added later as a separate application.
- 30 minutes uninterrupted.

## Steps

1. Open <https://tmsearch.uspto.gov> in a fresh tab. Use the **"Basic Word Mark Search (New User)"** option.
2. Search exact term: `MAILSHADE`. Read every result row. **Red flags:** any **LIVE** registration in Nice class **9** (downloadable software) or **42** (SaaS / software-as-a-service / hosted software) for any goods/services overlapping email, privacy, browser extension, or anti-tracking. **Yellow flags:** LIVE registrations in adjacent classes (35, 38, 45) or DEAD registrations in 9/42 from < 3 years ago.
3. Run a **phonetic / fuzzy** pass: search `*shade`, `mail*`, `mail shade`, `mailshad*`. Same red/yellow rules. Screenshot the result-count page for each search — save under `docs/operator-runbooks/_evidence/trademark/<YYYY-MM-DD>-<query>.png` (gitignored; this directory is operator-local).
4. Search the **same five queries** at <https://www.tmdn.org/tmview/> (TMview — global registry covering EUIPO, UKIPO, JPO, KIPO, IPI, etc.). Cross-jurisdiction conflicts will block international expansion later even if USPTO is clean.
5. **Decision gate.** If any red flag appears, STOP — escalate to a trademark attorney (LegalZoom or a local IP boutique, typical consult $200–500) before filing. If clean, continue.
6. Open <https://teas.uspto.gov> → "Initial application forms" → **TEAS Plus**. TEAS Plus ($350/class) requires drawing from the USPTO ID Manual at <https://idm-tmng.uspto.gov> — pre-pick the IDs in step 7 to avoid filing-form back-tracks.
7. Pick the ID Manual entries (verbatim):
   - **Class 9** — `Downloadable computer software for managing email tracking pixels, blocking advertising, and protecting user privacy`.
   - **Class 42** — `Software as a service (SAAS) services featuring software for blocking email tracking pixels, blocking advertising, and protecting user privacy`.
8. Fill the TEAS Plus form: Mark = `MAILSHADE` (standard character, no styling). Owner = either yourself (Individual) or the LLC (if `business-entity.md` already ran). Filing basis = **Section 1(a) use in commerce** if the extension is already in the Chrome Web Store, otherwise **Section 1(b) intent to use** (cheaper, no specimen required at filing — you submit a Statement of Use later for $100/class once published).
9. Specimen of use (Section 1(a) only): upload a screenshot of the **published CWS listing** showing the `MAILSHADE` name on a product page. The screenshot from `chrome-web-store-submit.md` step 8 (right after submission status flips to **Published**) satisfies this. If you are filing 1(b) (intent to use), skip this step.
10. Pay $350 × 2 = $700 by card. Download the filing receipt PDF — save as `docs/operator-runbooks/_evidence/trademark/uspto-receipt-<serial>.pdf` (gitignored). Note the **serial number** (8 digits, format `97xxxxxx`).
11. Record the serial number, filing date, classes, and basis in the `## Trademark` row of the launch tracker issue (template authored in `phase3-w1-t1`).

## Verification

- USPTO confirmation email arrives within 10 minutes; subject line contains `Serial No. 97xxxxxx`.
- The serial number is queryable in TSDR within 24h: <https://tsdr.uspto.gov/#caseNumber=97xxxxxx&caseType=SERIAL_NO&searchType=statusSearch> — status should read `New Application` or `Application filed`.
- TMview (step 4) shows zero LIVE conflicting registrations for `MAILSHADE` in classes 9/42 globally; if a conflict appears post-filing the application will still proceed but you will receive an Office Action ~3-6 months later.
- The launch tracker checkbox `- [ ] Trademark searched + filed (serial <N>)` is ticked in the GitHub issue with the serial pasted in.

## Done when

> Owning DoD: operator-action: USPTO trademark search for Mailshade in class 9 + class 42 completed and, if clean, application filed (~$350)
