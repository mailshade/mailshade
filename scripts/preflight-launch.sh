#!/usr/bin/env bash
# scripts/preflight-launch.sh — phase3-w1-t3 launch preflight runner.
#
# One command the operator runs the MORNING of Chrome Web Store / Edge
# Add-ons submission. Exits 0 ONLY when every machine-verifiable
# submission gate is green. Composes the existing
# scripts/post-deploy-smoke.sh (which covers nginx + webhook + lighthouse
# against the live VPS) with NEW checks specific to store submission:
#   - the chrome zip is built, is a valid MV3 zip, within bundle budget,
#   - the 5 CWS screenshots exist at exactly 1280×800 PNG and are <1 MB,
#   - the store-listing copy is within CWS character limits,
#   - an optional promo video, when present, is a valid-sized upload source,
#   - the 10 _locales/<lang>/messages.json files are complete.
#
# The script is intentionally numbered 1..11. The order mirrors the
# launch-readiness gate chain — you can't ship a zip that fails bundle
# size, you can't submit a listing whose copy is over the CWS limit, and
# you can't submit screenshots that aren't the exact pixel size CWS
# requires.
#
# Usage:
#   bash scripts/preflight-launch.sh                  # full preflight
#   bash scripts/preflight-launch.sh --dry-run        # static-only (skip
#                                                      # build/zip/smoke)
#   bash scripts/preflight-launch.sh --help           # show usage and exit 0
#
# Output:
#   stdout: numbered "step N: <label> ... PASS|FAIL|SKIP" lines, suitable
#           for piping into the launch-tracker issue.
#   stderr: a one-line summary "X/N PASS, Y FAIL, Z SKIP" + the failing
#           step numbers. Empty if every step passed.
#
# Exit codes: 0 = every step PASS (or SKIP in --dry-run for the build /
# zip / smoke steps). 1 = at least one step FAIL.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

# ---------------------------------------------------------------------------
# Flag parsing
# ---------------------------------------------------------------------------

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help)
      cat <<'USAGE'
scripts/preflight-launch.sh — launch preflight (phase3-w1-t3)

USAGE:
  bash scripts/preflight-launch.sh                  full preflight
  bash scripts/preflight-launch.sh --dry-run        static-only (skip build/zip/smoke)
  bash scripts/preflight-launch.sh --help           print this block and exit

WHEN TO RUN: morning of Chrome Web Store / Edge Add-ons submission.
EXITS: 0 iff every numbered step PASSED. See docs/preflight-launch.md
       for what each step checks and who fixes a failure.
USAGE
      exit 0 ;;
    *)
      echo "preflight-launch.sh: unknown argument: $arg" >&2
      exit 2 ;;
  esac
done

# ---------------------------------------------------------------------------
# Per-step bookkeeping
# ---------------------------------------------------------------------------

STEP_NO=0
FAIL_COUNT=0
SKIP_COUNT=0
FAIL_STEPS=()

run_step() {
  local label="$1"
  shift
  STEP_NO=$((STEP_NO + 1))
  echo ""
  echo "step ${STEP_NO}: ${label}"
  local rc=0
  if "$@"; then
    echo "    PASS"
  else
    rc=$?
    echo "    FAIL (exit ${rc})"
    FAIL_COUNT=$((FAIL_COUNT + 1))
    FAIL_STEPS+=("${STEP_NO}")
  fi
}

skip_step() {
  local label="$1" reason="$2"
  STEP_NO=$((STEP_NO + 1))
  SKIP_COUNT=$((SKIP_COUNT + 1))
  echo ""
  echo "step ${STEP_NO}: ${label}"
  echo "    SKIP — ${reason}"
}

# ---------------------------------------------------------------------------
# Helpers (steps 5, 9, 10 use bespoke node one-liners)
# ---------------------------------------------------------------------------

verify_chrome_zip() {
  local version
  version="$(node -p "require('./package.json').version")"
  local zip=".output/mailshade-${version}-chrome.zip"
  if [ ! -f "$zip" ]; then
    echo "    missing: $zip (run \`pnpm zip\` first)"
    return 1
  fi
  local size_bytes
  size_bytes=$(stat -f%z "$zip" 2>/dev/null || stat -c%s "$zip" 2>/dev/null || echo 0)
  echo "    $zip ($size_bytes bytes)"
  # Pull manifest.json out of the zip without writing to disk; the
  # manifest field "manifest_version" MUST be 3 and the store-facing name /
  # description MUST resolve through the packaged locale catalog.
  if ! command -v unzip >/dev/null 2>&1; then
    echo "    unzip not on PATH — cannot probe manifest"
    return 1
  fi
  local manifest_json
  manifest_json=$(unzip -p "$zip" manifest.json 2>/dev/null || true)
  if [ -z "$manifest_json" ]; then
    echo "    zip does not contain manifest.json at top level"
    return 1
  fi
  if ! node -e '
    const m = JSON.parse(process.argv[1]);
    if (m.manifest_version !== 3) {
      console.error("    manifest_version="+m.manifest_version+" (expected 3)");
      process.exit(1);
    }
    if (m.name !== "__MSG_extName__") {
      console.error("    name=\""+m.name+"\" (expected \"__MSG_extName__\")");
      process.exit(1);
    }
    if (m.description !== "__MSG_extDescription__") {
      console.error(
        "    description=\""+m.description+"\" (expected \"__MSG_extDescription__\")",
      );
      process.exit(1);
    }
    console.log(
      "    manifest_version=3 name=\"__MSG_extName__\" description=\"__MSG_extDescription__\" version="+m.version,
    );
  ' "$manifest_json"; then
    return 1
  fi
  if ! node scripts/check-cws-metadata-contract.mjs \
    --zip "$zip" \
    --report .output/preflight-cws-metadata-contract.json; then
    return 1
  fi
}

# Read PNG width/height from the IHDR chunk (offset 16-23, big-endian
# uint32 pairs) without imagemagick / sips. The CWS submission spec
# requires EXACTLY 1280×800 for the 5 desktop screenshots and ≤ 1 MB
# per file.
verify_store_screenshots() {
  local dir="marketing/store/screenshots"
  if [ ! -d "$dir" ]; then
    echo "    missing: $dir/"
    return 1
  fi
  local count
  count=$(ls "$dir"/*.png 2>/dev/null | wc -l | tr -d ' ')
  if [ "$count" -ne 5 ]; then
    echo "    found $count PNG(s), expected 5 — capture via \`pnpm store:capture\` or docs/operator-runbooks/chrome-web-store-submit.md §Screenshots"
    return 1
  fi
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const dir = "marketing/store/screenshots";
    const files = fs.readdirSync(dir).filter(f => f.endsWith(".png")).sort();
    const REQ_W = 1280, REQ_H = 800, MAX_BYTES = 1024 * 1024;
    const fails = [];
    for (const f of files) {
      const p = path.join(dir, f);
      const stat = fs.statSync(p);
      const fd = fs.openSync(p, "r");
      const buf = Buffer.alloc(24);
      fs.readSync(fd, buf, 0, 24, 0);
      fs.closeSync(fd);
      // PNG signature: 89 50 4E 47 0D 0A 1A 0A
      if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4E || buf[3] !== 0x47) {
        fails.push(f+": not a PNG (bad signature)");
        continue;
      }
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w !== REQ_W || h !== REQ_H) {
        fails.push(f+": "+w+"×"+h+" (expected "+REQ_W+"×"+REQ_H+")");
      }
      if (stat.size > MAX_BYTES) {
        fails.push(f+": "+stat.size+" bytes (max "+MAX_BYTES+")");
      }
    }
    if (fails.length) {
      for (const x of fails) console.error("    "+x);
      process.exit(1);
    }
    console.log("    5/5 PNG, all 1280×800, all < 1 MB");
  '
}

verify_promo_video() {
  local video="marketing/store/promo.mp4"
  if [ ! -f "$video" ]; then
    echo "    optional asset absent: $video"
    return 1
  fi
  local size_bytes
  size_bytes=$(stat -f%z "$video" 2>/dev/null || stat -c%s "$video" 2>/dev/null || echo 0)
  # Chrome Web Store caps promo video at 30 MB.
  if [ "$size_bytes" -gt 31457280 ]; then
    echo "    $video is $size_bytes bytes (max 31457280 = 30 MB)"
    return 1
  fi
  echo "    $video ($size_bytes bytes)"
}

# ---------------------------------------------------------------------------
# Step index (grep -E '^step [0-9]+:' confirms count = 11). Each label
# below mirrors what run_step echoes to stdout when the step is invoked.
# ---------------------------------------------------------------------------
: <<'STEPS_INDEX'
step 1:  pnpm install --frozen-lockfile
step 2:  pnpm format:check && pnpm lint && pnpm compile && pnpm test
step 3:  pnpm build && pnpm zip
step 4:  node scripts/check-bundle-size.mjs
step 5:  .output/mailshade-<version>-chrome.zip manifest + locale contract
step 6:  node scripts/check-extension-zip.mjs (zip-load smoke — SW boot + errors=0)
step 7:  node scripts/check-i18n.mjs
step 8:  node scripts/check-store-listing.mjs
step 9:  marketing/store/screenshots audit (5 × 1280×800 PNG, < 1 MB)
step 10: marketing/store/promo.mp4 audit (≤ 30 MB)
step 11: bash scripts/post-deploy-smoke.sh
STEPS_INDEX

echo "=== preflight-launch ==="
echo "repo:    $REPO_ROOT"
echo "started: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "mode:    $([ "$DRY_RUN" = 1 ] && echo 'dry-run (skipping build/zip/smoke)' || echo 'full')"

# step 1: pnpm install --frozen-lockfile — guarantees pnpm-lock.yaml
# matches what CI / the release pipeline uses.
run_step "pnpm install --frozen-lockfile" pnpm install --frozen-lockfile

# step 2: pnpm format:check && lint && compile && test — the static
# gate chain enforced by every PR + the release pipeline.
run_step "pnpm format:check && pnpm lint && pnpm compile && pnpm test" \
  bash -c "pnpm format:check && pnpm lint && pnpm compile && pnpm test"

# step 3: pnpm build && pnpm zip — produces .output/chrome-mv3/ and the
# uploadable .output/mailshade-<version>-chrome.zip. Skipped in
# --dry-run; static checks below still run against the .output/ on disk.
if [ "$DRY_RUN" = 1 ]; then
  skip_step "pnpm build && pnpm zip" "--dry-run"
else
  run_step "pnpm build && pnpm zip" bash -c "pnpm build && pnpm zip"
fi

# step 4: node scripts/check-bundle-size.mjs — content ≤ 80 KB each,
# popup ≤ 150 KB, report ≤ 280 KB (raw bytes against the .output dir).
run_step "node scripts/check-bundle-size.mjs" node scripts/check-bundle-size.mjs

# step 5: .output/mailshade-<version>-chrome.zip manifest + locale contract.
# Validates the actual zip artifact (not just the build dir) the operator is
# about to upload: MV3 placeholders, packaged English locale resolution, and
# canonical Dashboard copy alignment.
if [ "$DRY_RUN" = 1 ]; then
  skip_step ".output/mailshade-<version>-chrome.zip manifest + locale contract" \
    "--dry-run (zip not regenerated)"
else
  run_step ".output/mailshade-<version>-chrome.zip manifest + locale contract" verify_chrome_zip
fi

# step 6: node scripts/check-extension-zip.mjs — zip-load smoke.
# Extracts the built .zip into a tmpdir, loads it into Chromium via
# launchPersistentContext, waits for the SW to boot, reads errors from
# chrome://extensions, and checks for [trackerDb] errors on mail.google.com.
# Catches the class of launch bugs that slip through unit tests (chrome API
# mocked) and Playwright e2e (--load-extension=.output bypasses zip packaging):
#   - missing web_accessible_resources (vendors.json)
#   - settings/permissions not reconciled on boot
#   - concurrent registerContentScripts race (Duplicate script ID)
# Skipped in --dry-run because it requires a built zip + a headed Chromium.
if [ "$DRY_RUN" = 1 ]; then
  skip_step "node scripts/check-extension-zip.mjs (zip-load smoke — SW boot + errors=0)" \
    "--dry-run (requires built zip + Chromium)"
else
  run_step "node scripts/check-extension-zip.mjs (zip-load smoke — SW boot + errors=0)" \
    node scripts/check-extension-zip.mjs
fi

# step 7: node scripts/check-i18n.mjs — every t('key') reference resolves
# in all 10 locales; no unused keys; placeholders preserved.
run_step "node scripts/check-i18n.mjs" node scripts/check-i18n.mjs

# step 8: node scripts/check-store-listing.mjs — title ≤ 75 / short ≤ 132
# / long ≤ 16000 chars; privacy-practices table present; pricing block.
run_step "node scripts/check-store-listing.mjs" node scripts/check-store-listing.mjs

# step 9: screenshot audit — 5 PNGs at exactly 1280×800, each < 1 MB.
run_step "marketing/store/screenshots audit (5 × 1280×800 PNG, < 1 MB)" \
  verify_store_screenshots

# step 10: optional promo video audit — when present, enforce the 30 MB cap.
# CWS accepts a YouTube URL and does not require a promotional video, so an
# absent repository upload candidate is a SKIP in both modes.
if [ ! -f marketing/store/promo.mp4 ]; then
  skip_step "marketing/store/promo.mp4 audit (≤ 30 MB)" \
    "optional upload candidate absent"
else
  run_step "marketing/store/promo.mp4 audit (≤ 30 MB)" verify_promo_video
fi

# step 11: live VPS health probe — composes scripts/post-deploy-smoke.sh
# (landing, legal pages, auth /healthz, webhook signature round-trip,
# container health, lighthouse). Skipped in --dry-run because it hits
# the live VPS.
if [ "$DRY_RUN" = 1 ]; then
  skip_step "bash scripts/post-deploy-smoke.sh" "--dry-run (no live VPS probe)"
else
  run_step "bash scripts/post-deploy-smoke.sh" bash scripts/post-deploy-smoke.sh
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------

PASS_COUNT=$(( STEP_NO - FAIL_COUNT - SKIP_COUNT ))

echo ""
echo "=== summary ==="
echo "passed:  $PASS_COUNT"
echo "failed:  $FAIL_COUNT"
echo "skipped: $SKIP_COUNT"
echo "total:   $STEP_NO"
echo "finished: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [ "$FAIL_COUNT" -gt 0 ]; then
  echo ""
  echo "FAIL: ${PASS_COUNT}/${STEP_NO} PASS, ${FAIL_COUNT} FAIL, ${SKIP_COUNT} SKIP (failing steps: ${FAIL_STEPS[*]})" >&2
  exit 1
fi

echo ""
echo "PASS — all submission-gate checks green."
