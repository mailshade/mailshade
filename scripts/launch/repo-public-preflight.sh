#!/usr/bin/env bash
# scripts/launch/repo-public-preflight.sh — phase3-w1-t3.
#
# Independent gate the operator runs RIGHT BEFORE publishing corresponding
# source or changing the GitHub repository visibility. Exits 0 only when all
# three passes are green:
#
#   (a) Secret scan: no apparent leaked secret VALUES in tracked source.
#       Baseline pattern is the BLOCKERS.md recipe
#         (POLAR_|VPS_|whsec_|sk_live_|password|api[_-]?key|HAWK_TOKEN|VITE_HAWK_TOKEN)
#       which matches both leaked values AND legitimate env-var-name
#       references / URL constants / regex scrubbers. To avoid silently
#       skipping the check (the failure-mode the task hint warns about)
#       we run the recipe verbatim, then classify each candidate line:
#         LEAK     — looks like `<NAME>=<value>` with a non-trivial value
#                    OR a bare known-prefix token (whsec_/sk_live_/polar_
#                    + ≥ 20 alphanumeric chars).
#         REFERENCE — env-var read (`process.env.X`, `import.meta.env.X`),
#                    URL constant (`https://…`), regex literal (`/.../`),
#                    or comment / markdown text. NOT a leak.
#       The script exits 1 iff at least one LEAK is found. In --verbose
#       mode it also prints the REFERENCE classification for audit.
#
#   (b) `.env*` ignore audit: for every `.env*` filename mailshade
#       supports (.env, .env.local, .env.production, .env.staging,
#       .env.development) AND every `.env*` file actually present on
#       disk, assert (i) the file is gitignored OR (ii) the file is the
#       tracked .env.example template or the exact hash-pinned root public
#       billing configuration. A tracked `.env.local` would be caught here
#       even if it slipped past the secret-scan.
#
#   (c) `.git/info/exclude` cross-check: warn if any path listed there
#       is ALSO tracked (means a developer tried to silently exclude a
#       file they already committed — typically a leak attempt patched
#       in the wrong place).
#
# Why this is its own script (not part of preflight-launch.sh):
#   - It runs at a different MOMENT (repo-public flip, not CWS submit).
#   - It can FAIL after every other launch gate is green and still be
#     the right call — going public with a leaked Polar webhook secret
#     is unrecoverable (rotation + history rewrite, NOT a `git rm`).
#
# Usage:
#   bash scripts/launch/repo-public-preflight.sh             secret + ignore audit
#   bash scripts/launch/repo-public-preflight.sh --dry-run   same as default
#                                                            (no expensive
#                                                             ops; --dry-run
#                                                             accepted for
#                                                             parity with
#                                                             preflight-launch.sh)
#   bash scripts/launch/repo-public-preflight.sh --verbose   also print
#                                                            REFERENCE
#                                                            classifications
#   bash scripts/launch/repo-public-preflight.sh --help      usage + exit 0
#
# Remediation when this script FAILS:
#   - LEAK in tracked source → ROTATE the leaked secret (revoke in the
#     provider dashboard, issue a fresh one, redeploy) AND rewrite git
#     history with `git filter-repo --path <file> --invert-paths` (NOT
#     `git rm --cached`, which leaves the blob in history and is still
#     visible to anyone who clones).
#   - Tracked `.env*` file → same as above (rotate + filter-repo).
#   - `.git/info/exclude` containing a tracked path → manually audit
#     why the path was excluded and whether the tracked content needs
#     scrubbing.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

# ---------------------------------------------------------------------------
# Flag parsing
# ---------------------------------------------------------------------------

VERBOSE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) ;; # no-op; this script is already static-only
    --verbose) VERBOSE=1 ;;
    -h|--help)
      cat <<'USAGE'
scripts/launch/repo-public-preflight.sh — corresponding-source publication gate

USAGE:
  bash scripts/launch/repo-public-preflight.sh             run all 3 passes
  bash scripts/launch/repo-public-preflight.sh --dry-run   same (no expensive ops)
  bash scripts/launch/repo-public-preflight.sh --verbose   also print non-leak audit lines
  bash scripts/launch/repo-public-preflight.sh --help      usage + exit 0

WHEN TO RUN: immediately before publishing corresponding source or changing
             the GitHub repository visibility.
EXITS: 0 iff secret-scan, .env* ignore audit, and .git/info/exclude
       cross-check all PASS. Any FAIL = do not publish yet.

REMEDIATION on FAIL: rotate the leaked credential AND rewrite git history
with `git filter-repo` (NOT `git rm --cached`). See script header.
USAGE
      exit 0 ;;
    *)
      echo "repo-public-preflight.sh: unknown argument: $arg" >&2
      exit 2 ;;
  esac
done

# ---------------------------------------------------------------------------
# Pass A — secret scan
# ---------------------------------------------------------------------------

# Broad recipe from BLOCKERS.md, plus the HAWK_TOKEN / VITE_HAWK_TOKEN
# extension from the task hint. Scoped to source-bearing directories;
# .env*, *.md.bak, and docs/permissions-justification.md are spec'd
# exemptions.
RECIPE_REGEX='(POLAR_|VPS_|whsec_|sk_live_|password|api[_-]?key|HAWK_TOKEN|VITE_HAWK_TOKEN)'
SCAN_PATHS=(src apps scripts docs site infra tests)
# Pathspec exclusions:
#   - .env*        — secret templates (.env.example explicitly lists names
#                    with empty values; never holds a real secret)
#   - *.md.bak     — explicit task-hint exemption
#   - docs/permissions-justification.md — task-hint exemption (lists
#                    permission strings verbatim)
#   - apps/**/.env.example  — same template logic for nested apps.
PATHSPECS=(
  ':!.env*'
  ':!*.md.bak'
  ':!docs/permissions-justification.md'
  # docs/preflight-launch.md documents the recipe regex itself and the
  # worked-examples synthetic-leak transcript per phase3-w1-t3 DoD #4.
  # It MUST quote literal `POLAR_…=value` / `whsec_…` / `sk_live_…`
  # shapes verbatim to demonstrate that Pass A catches them. Same
  # precedent as docs/permissions-justification.md above. The synthetic
  # demonstration is run against an untracked /tmp/fake-leak.test (not
  # against the doc itself), so excluding the doc does not weaken the
  # gate — real source under src/apps/scripts/site/infra/ + the rest of
  # docs/ is still scanned, and a real leak would still fire.
  ':!docs/preflight-launch.md'
  ':!apps/**/.env.example'
  ':!apps/**/.env*.example'
)

# Collect candidate lines. `|| true` because git grep exits 1 when no
# match is found, which set -e would otherwise treat as a fatal error.
candidates=$(git grep -nE "$RECIPE_REGEX" -- "${SCAN_PATHS[@]}" "${PATHSPECS[@]}" 2>/dev/null || true)

# Classify candidates with an inline node program. stdin = candidate
# lines, stdout = classification report, exit 1 if any LEAK present.
#
# A LEAK is any line that contains either:
#   1. A bare known-prefix token: whsec_/sk_live_/polar_ + ≥ 20
#      alphanumeric (no underscores) chars — real Stripe/Polar-shaped
#      secrets. Test fixtures use `whsec_test_…` which contains
#      underscores, so the `[A-Za-z0-9]{20,}` class naturally excludes
#      them without a separate fixture allowlist.
#   2. An assignment `<NAME>=<value>` where:
#        - <NAME> matches /KEY|SECRET|TOKEN|PASSWORD|PWD|api_key|HAWK_TOKEN/
#        - <value> is ≥ 4 chars of [A-Za-z0-9_+/.=:-]
#        - the line is NOT inside a sed/grep/regex-literal context
#          (those generate placeholder text that looks like assignments)
#        - <value> is NOT a TS type, placeholder word, or env-var read.
#
# Everything else (env-var reads, URL constants, regex scrubbers,
# documentation prose with `...` placeholders, README backticks, sed
# substitutions, grep regex examples) is a REFERENCE, not a leak.
export PREFLIGHT_VERBOSE="$VERBOSE"
classification=$(printf '%s' "$candidates" | node -e '
  const lines = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean);

  // Context filters — line is documentation/scripting context, not a
  // secret-bearing source line. Order matters only for performance.
  const SKIP_CONTEXT_RX = [
    /\.\.\./,                                      // ellipsis placeholder
    /<paste|<your|<replace|<token|<secret|<key/i,  // <angle-bracket> placeholders
    /\bsed\b/,                                     // sed substitutions
    /\bgrep\b/,                                    // grep regex examples
    /\bawk\b/,                                     // awk
    /\$\{[A-Za-z_][A-Za-z0-9_]*\s*[:!?=#%]/,       // bash param expansion ${VAR:-…}
    /\[\s*-[zn]\s+"?\$/,                           // bash test [ -z "$VAR" ]
    /=\s*\/[^\s\/].*\/[gimsuy]*[;,)\s]/,           // JS/TS regex literal in assignment
    /import\.meta\.env\./,                         // Vite env read
    /process\.env\./,                              // Node env read
    /:\/\//,                                       // URL
    /^\s*\/\//,                                    // JS/TS comment line
    /^\s*<!--/,                                    // HTML comment
  ];

  // Value filters — captured <value> is a non-secret token.
  const SKIP_VALUE_RX = [
    /^(string|number|boolean|object|any|unknown|null|undefined|void|true|false|Record|Promise|Array|Map|Set|never)\b/,
    /^(test|fake|example|placeholder|stub|dummy|none|empty)$/i,
    /^whsec_test_[A-Za-z0-9_]+$/,
    /^eyJ\.fake\.token$/,
    /^(?:env|ENV|process\.env|import\.meta\.env)\.[A-Za-z_][A-Za-z0-9_]*$/,
  ];

  const NAME_RX = /\b([A-Za-z_][A-Za-z0-9_]*?(?:KEY|SECRET|TOKEN|PASSWORD|PWD|password|secret|token|api_key|api-key|HAWK_TOKEN))\b\s*[:=]\s*(["\x27`]?)([A-Za-z0-9_+/.=:\\-]+)\2/;
  const BARE_RX = /\b(whsec|sk_live|polar)_[A-Za-z0-9]{20,}\b/;

  const leaks = [];
  const refs = [];

  for (const raw of lines) {
    const idx1 = raw.indexOf(":");
    const idx2 = raw.indexOf(":", idx1 + 1);
    if (idx1 < 0 || idx2 < 0) { refs.push({ raw, why: "no-prefix" }); continue; }
    const content = raw.slice(idx2 + 1);

    // 1. Context filter — does the surrounding line shape look like
    //    documentation, regex, or env-var read?
    let skipped = null;
    for (const rx of SKIP_CONTEXT_RX) if (rx.test(content)) { skipped = rx.source; break; }
    if (skipped) { refs.push({ raw, why: "context: " + skipped }); continue; }

    // 2. Bare known-prefix token — high-confidence leak signal.
    const bare = content.match(BARE_RX);
    if (bare) {
      leaks.push({ raw, why: "bare-prefix: " + bare[0] });
      continue;
    }

    // 3. Assignment pattern with non-trivial value.
    const m = content.match(NAME_RX);
    if (m) {
      const name = m[1];
      const value = m[3];
      let vskipped = null;
      for (const rx of SKIP_VALUE_RX) if (rx.test(value)) { vskipped = rx.source; break; }
      if (vskipped) { refs.push({ raw, why: "value: " + vskipped }); continue; }
      if (value.length < 4) { refs.push({ raw, why: "value-too-short" }); continue; }
      // Survived all filters — treat as LEAK.
      leaks.push({ raw, why: "assignment: " + name + "=" + value.slice(0, 16) + (value.length > 16 ? "…" : "") });
      continue;
    }

    refs.push({ raw, why: "no-leak-shape" });
  }

  console.log("LEAKS: " + leaks.length);
  for (const l of leaks) {
    console.log("  " + l.raw);
    console.log("    -> " + l.why);
  }
  console.log("REFERENCES: " + refs.length);
  if (process.env.PREFLIGHT_VERBOSE === "1") {
    for (const r of refs) {
      console.log("  REF " + r.raw);
      console.log("      -> " + r.why);
    }
  }

  process.exit(leaks.length > 0 ? 1 : 0);
' 2>&1) && a_exit=0 || a_exit=$?

echo "=== repo-public-preflight ==="
echo "repo:    $REPO_ROOT"
echo "started: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo ""
echo "--- pass A: secret-scan ---"
echo "recipe regex: $RECIPE_REGEX"
echo "scan paths:   ${SCAN_PATHS[*]}"
echo "candidates from recipe: $(printf '%s\n' "$candidates" | grep -c . || true)"
printf '%s\n' "$classification"
if [ "$a_exit" = 0 ]; then
  echo "PASS — no leaked secret values in tracked source."
else
  echo "FAIL — secret-scan flagged $(printf '%s' "$classification" | awk '/^LEAKS:/{print $2}') leak(s) above." >&2
  echo "remediation: rotate the leaked credential AND rewrite git history with \`git filter-repo\`." >&2
fi

# ---------------------------------------------------------------------------
# Pass B — .env* gitignore audit
# ---------------------------------------------------------------------------

echo ""
echo "--- pass B: .env* ignore audit ---"

env_names=(.env .env.local .env.production .env.staging .env.development)

add_env_name() {
  local candidate="$1"
  case "$candidate" in
    .env.example|*/.env.example|.env.*.example|*/.env.*.example) return ;;
  esac
  for existing in "${env_names[@]}"; do
    [ "$existing" = "$candidate" ] && return
  done
  env_names+=("$candidate")
}

# Fold in every tracked or on-disk `.env*` file at any repository depth.
# Nested app secrets are just as publishable as root secrets, while explicit
# `.env*.example` templates and the exact root public billing bytes are the
# only tracked exceptions; no filename-wide production-env exception exists.
while IFS= read -r f; do
  [ -n "$f" ] && add_env_name "$f"
done < <(git ls-files | awk -F/ '$NF ~ /^\.env/')

while IFS= read -r f; do
  add_env_name "${f#./}"
done < <(
  find . \
    \( -path './.git' -o -path './node_modules' -o -path './.output' -o -path './dist' \) -prune \
    -o -name '.env*' -type f -print 2>/dev/null
)

# These exact reviewed bytes contain only public billing coordinates and the selected provider.
# Changes (including comments) require a fresh review, not a VITE_* allowlist.
public_billing_env_sha256="521b4ccf5ddf0a8ee1000e0347f5a2de80a495a6dc18af8085683a4bfec10a8c"
b_exit=0
for name in "${env_names[@]}"; do
  ignored=0
  tracked=0
  if git check-ignore -q "$name" 2>/dev/null; then ignored=1; fi
  if git ls-files --error-unmatch "$name" >/dev/null 2>&1; then tracked=1; fi
  exists=0
  if [ -e "$name" ]; then exists=1; fi

  if [ "$name" = ".env.production" ] && { [ "$exists" = 1 ] || [ "$tracked" = 1 ]; }; then
    if [ -f "$name" ] && [ ! -L "$name" ] &&
       [ "$(shasum -a 256 "$name" | awk '{print $1}')" = "$public_billing_env_sha256" ] &&
       { [ "$tracked" = 0 ] ||
         [ "$(git show ":$name" | shasum -a 256 | awk '{print $1}')" = "$public_billing_env_sha256" ]; }; then
      echo "  $name: exact reviewed public billing configuration (ok)"
    else
      echo "  $name: does not match reviewed public billing bytes (working tree and index)" >&2
      b_exit=1
    fi
    continue
  fi

  if [ "$tracked" = 1 ] && [ "$name" != ".env.example" ]; then
    echo "  $name: TRACKED — must be removed from git history (rotate creds + filter-repo)" >&2
    b_exit=1
  elif [ "$exists" = 1 ] && [ "$ignored" = 0 ]; then
    echo "  $name: EXISTS but NOT gitignored — at risk of accidental commit" >&2
    b_exit=1
  elif [ "$ignored" = 1 ]; then
    echo "  $name: gitignored (ok)"
  elif [ "$exists" = 0 ]; then
    # Pattern not gitignored AND file not present. Low risk (nothing to
    # commit) but flag for awareness in verbose mode.
    [ "$VERBOSE" = 1 ] && echo "  $name: absent (no ignore rule, but nothing on disk)"
  fi
done

# De-dup the printed lines if `find` produced duplicates of the literal
# names already in the array — the per-name loop only acts once on each
# concrete filename via git check-ignore, so no functional dedupe needed.

if [ "$b_exit" = 0 ]; then
  echo "PASS — .env* files are gitignored, templates, or exact reviewed public billing bytes."
else
  echo "FAIL — see lines above; rotate any leaked creds and remove from git history." >&2
fi

# ---------------------------------------------------------------------------
# Pass C — .git/info/exclude cross-check
# ---------------------------------------------------------------------------

echo ""
echo "--- pass C: .git/info/exclude cross-check ---"

exclude_file=".git/info/exclude"
c_exit=0
if [ ! -f "$exclude_file" ]; then
  echo "  $exclude_file: absent (ok — no local-only ignore rules)"
else
  conflicting=""
  while IFS= read -r line; do
    # Skip comments and blank lines (the default git-shipped boilerplate).
    case "$line" in
      ''|\#*) continue ;;
    esac
    # Treat the line as a path pattern. If any tracked path matches,
    # the developer tried to silently exclude a file already in history.
    matches=$(git ls-files -- "$line" 2>/dev/null || true)
    if [ -n "$matches" ]; then
      conflicting="${conflicting}${line}: tracked path(s) match: $(printf '%s' "$matches" | tr '\n' ' ')"$'\n'
    fi
  done <"$exclude_file"
  if [ -n "$conflicting" ]; then
    printf '%s' "$conflicting" >&2
    echo "FAIL — local-only exclude rules conflict with tracked paths (above)." >&2
    c_exit=1
  else
    echo "  $exclude_file: no local-only excludes overlap tracked paths (ok)"
    echo "PASS — .git/info/exclude is consistent with the tracked file set."
  fi
fi

# ---------------------------------------------------------------------------
# Aggregate verdict
# ---------------------------------------------------------------------------

echo ""
echo "=== summary ==="
echo "pass A (secret-scan):                  $([ "$a_exit" = 0 ] && echo PASS || echo FAIL)"
echo "pass B (.env* ignore audit):           $([ "$b_exit" = 0 ] && echo PASS || echo FAIL)"
echo "pass C (.git/info/exclude cross-chk):  $([ "$c_exit" = 0 ] && echo PASS || echo FAIL)"
echo "finished: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [ "$a_exit" = 0 ] && [ "$b_exit" = 0 ] && [ "$c_exit" = 0 ]; then
  echo ""
  echo "PASS — source publication audit is green."
  exit 0
fi

echo ""
echo "FAIL — do not publish source yet. See per-pass remediation above." >&2
exit 1
