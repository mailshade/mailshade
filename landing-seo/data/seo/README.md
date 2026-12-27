# Programmatic SEO data

Each page is one JSON file. `scripts/seo-merge.mjs` reads every JSON,
validates it, and codegens TypeScript arrays into
`src/lib/<kind>-pages.generated.ts`. Routes import the public arrays
from `src/lib/<kind>-pages.ts`, which spread the generated ones.

## Layout

- `compare/` — pages at `/compare/<slug>/` (Mailshade vs a rival)
- `guide/` — pages at `/guide/<slug>/` (how-to)
- `platform/` — pages at `/platform/<slug>/` (per email-client)

One JSON = one page.

## File names

`NNN-<slug>.json`, where `NNN` is a 3-digit ordering prefix (convenience
only, no SEO impact). `<slug>` duplicates the JSON's `slug` field.
Example: `001-mailshade-for-gmail.json`.

## Schema

Field types and limits are defined in `src/lib/pages.ts` (the
`BasePage` / `ComparePage` / `GuidePage` / `PlatformPage` interfaces) and
enforced by `scripts/seo-merge.mjs`.

Hard rules (checked by `seo-merge.mjs`):

- `slug` — kebab-case latin, ≤60 chars, unique per kind
- `title` 40–65 chars
- `description` 130–165 chars
- `h1` ≤70 chars
- `lead` 500–1800 chars, one paragraph
- `body` HTML string, ≥200 chars
- `faq` 4–8 items
- compare pages also require `vsName`, `lastModified`, and a fail-closed
  `audit` record with:
  - `reviewedAt` and `testedAt` (`null` while testing is pending)
  - pinned `productVersions` with matching source URLs
  - a public methodology URL and summary; once a raw result is attached, its
    locked methodology `id` and `sha256`
  - an explicit `result.status`: `pending`, `inconclusive`, or `verified`
  - `copySha256`, which must match every rendered free-form comparison string
    except the structured outcome field, plus the independently reviewed digest
    for that slug in `compare-copy-locks.json`; any prose edit therefore fails
    until both locks are deliberately reviewed and updated
  - primary `sources`, claim-level `evidence`, and a conflict disclosure
  - `verified` and `inconclusive` results require a test date, the exact
    artifact `sha256`, and an HTTPS `rawResultsUrl` under
    `/benchmarks/email-tracker-blockers/`; that URL must resolve to a tracked
    local file whose date and full product/version cohort match the page. Its
    ranking-corpus, methodology and cross-product report-schema id/hash must
    match the repository locks, and its candidate/reference roster must equal
    the generated report's reviewed cohort
  - the public artifact must be byte-identical to the canonical
    `benchmarks/email-tracker-blockers/results/reports/cross-product.report.json`;
    the benchmark gate regenerates that report from all raw observations and
    semantic artifacts before SEO accepts it
  - non-pending status is derived from the checked raw report, not accepted on
    the page's assertion alone; comparative outcome prose is forbidden in
    free-form fields. An eligible winner is rendered only through the exact
    machine-derived `audit.result.outcomeClaim` template, which binds winner,
    version, date, aggregate score and method id. The winner must have
    `hardFailureFree: true` with an empty `hardFailures` array
  - `pending` results must not attach raw results or imply a winner
- platform pages also require `clientName` (e.g. "Gmail", "Outlook", "Superhuman")

## Commands (pnpm)

```bash
pnpm seo:validate   # validate JSON, write nothing
pnpm seo:merge      # regenerate *-pages.generated.ts from JSON
pnpm build          # Next build (prebuild auto-runs seo:merge)
```

## Generated TypeScript: committed artifact

`src/lib/<kind>-pages.generated.ts` is a **committed artifact**, not a
build-time-only file. It is tracked in git and must stay in sync with
`data/seo/**`.

**Rule: any commit that changes a `data/seo/**`JSON must run`pnpm seo:merge`and stage the regenerated`\*-pages.generated.ts` in the
same commit.\*\*

Why committed (not gitignored): the generated files are imported by
`src/lib/<kind>-pages.ts`, so `next dev` and `tsc` need them present on a
fresh checkout. Only `prebuild` runs `seo:merge` — there is no `predev`
or `pretypecheck` hook — so gitignoring them would break local dev and
typecheck. `seo-merge.mjs` is byte-idempotent (no build clock, no git
mtime), so re-running it produces a zero diff when `data/seo` is
unchanged; the tracked file therefore never churns on its own.

## Progress

`USED-KEYWORDS.md` tracks which slugs/keywords are taken. Append to it
on every new page so the agent never duplicates work.
