#!/usr/bin/env bash
# scripts/launch/webhook-tail.sh — phase3-w1-t6.
#
# SSH into the mailshade VPS and tail the webhook container's docker
# logs, filtered for Polar / webhook events. Operator-facing helper for
# investigating a failed Polar order (5xx), debugging a license-key
# generation issue, or watching a webhook deploy come online.
#
# Invocation examples:
#   bash scripts/launch/webhook-tail.sh                   # live tail, last 24h
#   bash scripts/launch/webhook-tail.sh --since 1h        # live tail, last 1h
#   bash scripts/launch/webhook-tail.sh --no-follow       # one-shot dump
#   bash scripts/launch/webhook-tail.sh --since 6h --no-follow > /tmp/wh.log
#   bash scripts/launch/webhook-tail.sh --help            # usage + exit 0
#
# Env-var prerequisites (read from .env.local — same source as scripts/deploy.sh):
#   VPS_HOST                 canonical hostname (falls back to VPS_IP if unresolved)
#   VPS_IP                   raw IPv4 fallback
#   VPS_USER                 project-scoped Linux user (e.g. "mailshade")
#   VPS_DEPLOY_KEY           path to project's ed25519 key (e.g. ~/.ssh/autodev_mailshade_rsa)
#   VPS_KNOWN_HOSTS_FILE     pinned known_hosts entries for VPS_HOST/VPS_IP
#   VPS_CONTAINER_PREFIX     compose project name (trailing _ stripped)
#
# Exit codes:
#   0   normal termination (operator Ctrl+C'd a follow, or --no-follow dump completed)
#   1   ssh connection failed OR docker logs returned non-zero on remote
#   2   misconfig (env missing, deploy key not loaded into ssh-agent, unknown flag)
#
# Security:
#   - The deploy key is loaded into ssh-agent by the operator (`ssh-add
#     ~/.ssh/autodev_mailshade_rsa`). This script will REFUSE to run if
#     the key is not loaded — it does NOT auto-load the key, because
#     doing so silently would mean the operator never notices when the
#     key is missing from the agent and may accept the wrong host key
#     on a misrouted ssh attempt.
#   - The Polar webhook secret (POLAR_WEBHOOK_SECRET) is NEVER read by
#     this script. The grep pattern operates on log content the
#     container has already emitted; the operator reads what scrolls.
#     Do NOT add the secret to the grep pattern.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

# ---------------------------------------------------------------------------
# Flag parsing
# ---------------------------------------------------------------------------

SINCE="24h"
FOLLOW=1
while [ "$#" -gt 0 ]; do
  case "$1" in
    --since)
      shift
      if [ "$#" -eq 0 ]; then
        echo "webhook-tail: --since requires a value (e.g. 1h, 30m, 24h)" >&2
        exit 2
      fi
      SINCE="$1"
      shift ;;
    --since=*)
      SINCE="${1#--since=}"
      shift ;;
    --no-follow)
      FOLLOW=0
      shift ;;
    -h|--help)
      cat <<'USAGE'
webhook-tail.sh — tail the mailshade webhook container (phase3-w1-t6)

USAGE:
  bash scripts/launch/webhook-tail.sh                  live tail, last 24h
  bash scripts/launch/webhook-tail.sh --since 1h       live tail, last 1h
  bash scripts/launch/webhook-tail.sh --no-follow      one-shot dump (since window)
  bash scripts/launch/webhook-tail.sh --help           usage + exit 0

FLAGS:
  --since <duration>   docker-logs --since value (e.g. 24h, 1h, 30m). Default 24h.
  --no-follow          omit `-f`; print since-window then exit.

PREREQ:
  - .env.local must set VPS_HOST, VPS_USER, VPS_DEPLOY_KEY,
    VPS_KNOWN_HOSTS_FILE, VPS_CONTAINER_PREFIX
    (same vars as scripts/deploy.sh).
  - The deploy key must be loaded into ssh-agent:
      ssh-add ~/.ssh/autodev_mailshade_rsa

EXITS:
  0  normal termination (operator Ctrl+C, or --no-follow dump completed)
  1  ssh / docker failure
  2  misconfig (env missing, deploy key not loaded, unknown flag)
USAGE
      exit 0 ;;
    *)
      echo "webhook-tail: unknown argument: $1" >&2
      echo "run with --help for usage." >&2
      exit 2 ;;
  esac
done

# ---------------------------------------------------------------------------
# Env preflight
# ---------------------------------------------------------------------------

if [ ! -f .env.local ]; then
  echo "webhook-tail: .env.local missing — copy .env.example and fill VPS_* vars" >&2
  exit 2
fi

# `set -a; source ... ; set +a` exports every variable defined in the
# sourced file so the subsequent ssh invocation inherits them. Same
# convention as scripts/deploy.sh.
set -a
# shellcheck disable=SC1091
source .env.local
set +a

: "${VPS_HOST:?webhook-tail: VPS_HOST not set in .env.local}"
: "${VPS_USER:?webhook-tail: VPS_USER not set in .env.local}"
: "${VPS_DEPLOY_KEY:?webhook-tail: VPS_DEPLOY_KEY not set in .env.local}"
: "${VPS_KNOWN_HOSTS_FILE:?webhook-tail: VPS_KNOWN_HOSTS_FILE not set in .env.local}"

# Expand leading ~ in the key path (bash does not expand it inside
# a quoted variable). Mirrors scripts/deploy.sh.
VPS_DEPLOY_KEY_EXPANDED="${VPS_DEPLOY_KEY/#\~/$HOME}"
VPS_KNOWN_HOSTS_EXPANDED="${VPS_KNOWN_HOSTS_FILE/#\~/$HOME}"

if [ ! -f "$VPS_DEPLOY_KEY_EXPANDED" ]; then
  echo "webhook-tail: VPS_DEPLOY_KEY not found at $VPS_DEPLOY_KEY_EXPANDED" >&2
  exit 2
fi
if [ ! -s "$VPS_KNOWN_HOSTS_EXPANDED" ]; then
  echo "webhook-tail: pinned known_hosts file not found or empty at $VPS_KNOWN_HOSTS_EXPANDED" >&2
  exit 2
fi

# ssh-agent check. The agent stores the public-key fingerprint as the
# basename of the loaded key file. We grep for the basename (e.g.
# `autodev_mailshade_rsa`) so the check is path-independent.
KEY_BASENAME="$(basename "$VPS_DEPLOY_KEY_EXPANDED")"
if ! ssh-add -l 2>/dev/null | grep -Fq "$KEY_BASENAME"; then
  echo "webhook-tail: deploy key not loaded — run ssh-add ~/.ssh/autodev_mailshade_rsa" >&2
  exit 2
fi

# ---------------------------------------------------------------------------
# Container resolution
# ---------------------------------------------------------------------------

CONTAINER_PREFIX="${VPS_CONTAINER_PREFIX:-mailshade}"
# Strip trailing _ if the env var was written compose-style (e.g.
# `mailshade_`). Same normalisation as scripts/deploy.sh.
CONTAINER_PREFIX="${CONTAINER_PREFIX%_}"
CONTAINER="${CONTAINER_PREFIX}-webhook"

# ---------------------------------------------------------------------------
# Build the remote docker-logs invocation
# ---------------------------------------------------------------------------

DOCKER_FLAGS="--since $SINCE"
if [ "$FOLLOW" = 1 ]; then
  DOCKER_FLAGS="$DOCKER_FLAGS -f"
fi

# The grep pattern catches `polar.<event>` shapes (polar.order.created,
# polar.subscription.updated, etc.) AND a generic `webhook.` namespace
# the operator may emit for license-key-generation traces. We use
# --line-buffered so live tails stream line-by-line through grep
# instead of waiting for grep's stdio buffer (4 KiB) to fill — that's
# the difference between "logs appear within 100ms" and "logs appear
# every 30s in chunks". --color=never keeps the output pipeable.
REMOTE_CMD="docker logs $DOCKER_FLAGS $CONTAINER 2>&1 | grep -E '(polar\\.|webhook\\.)' --line-buffered --color=never"

SSH_OPTS="-i $VPS_DEPLOY_KEY_EXPANDED -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$VPS_KNOWN_HOSTS_EXPANDED"

echo "webhook-tail: container=$CONTAINER, since=$SINCE, follow=$([ "$FOLLOW" = 1 ] && echo yes || echo no)" >&2
echo "webhook-tail: ssh $VPS_USER@$VPS_HOST -- $REMOTE_CMD" >&2

# shellcheck disable=SC2086  # SSH_OPTS intentionally word-split
exec ssh $SSH_OPTS "$VPS_USER@$VPS_HOST" "$REMOTE_CMD"
