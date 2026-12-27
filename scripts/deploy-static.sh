#!/usr/bin/env bash
# scripts/deploy-static.sh — publish ONLY the static site/ tree to the VPS.
#
# Surgical alternative to scripts/deploy.sh (which is a full-stack push that
# also rebuilds + restarts the billing webhook container). For SEO/content
# publishing we only touch the nginx doc root, so the live billing container
# is never disturbed. Used as the deploy hook by landing-seo/seo-publish.mjs.
#
# Reads VPS_* creds from .env.local at the repo root (gitignored).
#
# Usage:
#   bash scripts/deploy-static.sh            # rsync site/ → prod
#   bash scripts/deploy-static.sh --dry-run  # show what would transfer

set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [ -f .env.local ]; then
  set -a; . ./.env.local; set +a
fi

: "${VPS_USER:?VPS_USER not set (expected in .env.local)}"
: "${VPS_DEPLOY_KEY:?VPS_DEPLOY_KEY not set (expected in .env.local)}"
: "${VPS_DEPLOY_PATH:?VPS_DEPLOY_PATH not set (expected in .env.local)}"

KEY="${VPS_DEPLOY_KEY/#\~/$HOME}"
KNOWN_HOSTS="${VPS_KNOWN_HOSTS_FILE:-}"
KNOWN_HOSTS="${KNOWN_HOSTS/#\~/$HOME}"
if [ "$DRY" != "1" ]; then
  [ -f "$KEY" ] || { echo "deploy-static.sh: key not found at $KEY" >&2; exit 3; }
  [ -n "$KNOWN_HOSTS" ] && [ -s "$KNOWN_HOSTS" ] || {
    echo "deploy-static.sh: VPS_KNOWN_HOSTS_FILE must point to a non-empty pinned known_hosts file" >&2
    exit 3
  }
fi

# Every static publish preserves the production install CTA. Verify that it
# still resolves to Mailshade's exact, publicly installable CWS item before
# touching the remote doc root.
if [ "$DRY" = "1" ]; then
  echo "+ node scripts/check-cws-publication.mjs --identity-only"
else
  node scripts/check-cws-publication.mjs --identity-only
fi

# Resolve endpoint: prefer VPS_HOST, fall back to VPS_IP (mirrors deploy.sh).
TARGET="${VPS_HOST:-}"
if [ "$DRY" != "1" ] && { [ -z "$TARGET" ] || ! { getent hosts "$TARGET" >/dev/null 2>&1 || host "$TARGET" >/dev/null 2>&1; }; }; then
  TARGET="${VPS_IP:?neither VPS_HOST resolvable nor VPS_IP set}"
fi
TARGET="${TARGET:-${VPS_IP:-<VPS_HOST>}}"

REMOTE="$VPS_USER@$TARGET"
SSH_OPTS="-i $KEY -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${KNOWN_HOSTS:-<VPS_KNOWN_HOSTS_FILE>}"

RSYNC=(rsync -az --delete -e "ssh $SSH_OPTS"
  --exclude=.git --exclude=node_modules --exclude=.output --exclude=dist --exclude=legal/ --exclude=downloads/
  ./site/ "${REMOTE}:${VPS_DEPLOY_PATH}/site/")

if [ "$DRY" = "1" ]; then
  echo "==> [dry-run] would: ${RSYNC[*]}"
  exit 0
fi

echo "==> deploy-static: rsync site/ → ${REMOTE}:${VPS_DEPLOY_PATH}/site/"
"${RSYNC[@]}"
echo "==> done. Static files served directly by nginx (no reload needed)."
