#!/usr/bin/env bash
# scripts/deploy.sh — ship mailshade to the VPS.
#
# Sources .env.local (gitignored, holds VPS_* + POLAR_* creds) and:
#   1. Resolves the VPS endpoint (VPS_HOST → falls back to VPS_IP).
#   2. rsyncs site/, apps/webhook/, infra/ to the VPS deploy root.
#   3. Generates apps/webhook/.env.production on the VPS from .env.local
#      values so the container starts with the right secrets without
#      committing them.
#   4. Installs the nginx vhosts under /etc/nginx/$VPS_USER/ and
#      `sudo nginx -t && sudo nginx -s reload`.
#   5. docker compose up -d --build for apps/webhook/, then polls
#      `docker ps` until the container reports `healthy` (≤60s) or
#      exits non-zero.
#
# Usage:
#   scripts/deploy.sh             # really ship
#   scripts/deploy.sh --dry-run   # print rsync/ssh commands, exit 0
#
# Playbook refs: .dev-profile/playbooks/vps-deploy.md §6, docs/deploy.md.

set -euo pipefail

# Server-side mode for a fixed Jenkins job. Dispatch before loading local
# credentials or entering the historical SSH/site/Nginx workflow below.
if [ "${1:-}" = "--webhook-artifact" ]; then
  shift
  exec /bin/bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy/webhook-foreground.sh" "$@"
fi

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help)
      cat <<'USAGE'
Usage: scripts/deploy.sh [--dry-run]

Ships site/, apps/webhook/, infra/ to the VPS over rsync+ssh, then
re-ups the docker compose stack for apps/webhook/ and reloads nginx.
Credentials are read from .env.local at the repo root.

Options:
  --dry-run    Print the rsync/ssh commands that would run, exit 0.
               No network calls, no remote side effects.
  -h, --help   Show this help.
USAGE
      exit 0 ;;
    *)
      echo "deploy.sh: unknown argument: $arg" >&2
      echo "see: scripts/deploy.sh --help" >&2
      exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [ -f .env.local ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env.local
  set +a
fi

: "${VPS_HOST:?VPS_HOST not set (expected in .env.local — see .dev-profile/playbooks/vps-deploy.md §4)}"
: "${VPS_USER:?VPS_USER not set (expected in .env.local)}"
: "${VPS_DEPLOY_KEY:?VPS_DEPLOY_KEY not set (expected in .env.local)}"
: "${VPS_DEPLOY_PATH:?VPS_DEPLOY_PATH not set (expected in .env.local)}"
: "${VPS_CONTAINER_PREFIX:?VPS_CONTAINER_PREFIX not set (expected in .env.local)}"

# Expand ~ in the key path (rsync/ssh don't tilde-expand env values).
VPS_DEPLOY_KEY_EXPANDED="${VPS_DEPLOY_KEY/#\~/$HOME}"
VPS_KNOWN_HOSTS_EXPANDED="${VPS_KNOWN_HOSTS_FILE:-}"
VPS_KNOWN_HOSTS_EXPANDED="${VPS_KNOWN_HOSTS_EXPANDED/#\~/$HOME}"
if [ "$DRY_RUN" != "1" ]; then
  if [ ! -f "$VPS_DEPLOY_KEY_EXPANDED" ]; then
    echo "deploy.sh: VPS_DEPLOY_KEY not found at $VPS_DEPLOY_KEY_EXPANDED" >&2
    exit 3
  fi
  if [ -z "$VPS_KNOWN_HOSTS_EXPANDED" ] || [ ! -s "$VPS_KNOWN_HOSTS_EXPANDED" ]; then
    echo "deploy.sh: VPS_KNOWN_HOSTS_FILE must point to a non-empty pinned known_hosts file" >&2
    exit 3
  fi
fi

# The public site contains an install CTA for one immutable CWS identity. Abort
# before the first remote mutation if that exact item is no longer publicly
# installable. Dry-run remains network-free and only prints the gate.
if [ "$DRY_RUN" = "1" ]; then
  echo "+ node scripts/check-cws-publication.mjs --identity-only"
else
  node scripts/check-cws-publication.mjs --identity-only
fi

# Resolve the VPS endpoint. VPS_HOST is the canonical name; if it doesn't
# resolve (e.g. internal DNS only), fall back to VPS_IP. Resolving here
# beats relying on ssh's "cannot resolve" error mid-deploy.
TARGET_HOST="$VPS_HOST"
if [ "$DRY_RUN" != "1" ]; then
  if ! getent hosts "$VPS_HOST" >/dev/null 2>&1 \
     && ! host "$VPS_HOST" >/dev/null 2>&1 \
     && ! ping -c1 -W1 "$VPS_HOST" >/dev/null 2>&1; then
    if [ -n "${VPS_IP:-}" ]; then
      echo "==> VPS_HOST ($VPS_HOST) did not resolve; falling back to VPS_IP ($VPS_IP)"
      TARGET_HOST="$VPS_IP"
    else
      echo "deploy.sh: VPS_HOST '$VPS_HOST' did not resolve and VPS_IP is not set" >&2
      exit 4
    fi
  fi
fi

REMOTE="$VPS_USER@$TARGET_HOST"
SSH_OPTS="-i $VPS_DEPLOY_KEY_EXPANDED -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${VPS_KNOWN_HOSTS_EXPANDED:-<VPS_KNOWN_HOSTS_FILE>}"

if [ "$DRY_RUN" = "1" ]; then
  echo "==> [dry-run] would deploy to ${REMOTE}:${VPS_DEPLOY_PATH} (container prefix ${VPS_CONTAINER_PREFIX})"
else
  echo "==> deploying to ${REMOTE}:${VPS_DEPLOY_PATH} (container prefix ${VPS_CONTAINER_PREFIX})"
fi

emit() { echo "+ $*"; }

# ----- 0. ensure remote parent dirs -----------------------------------
#
# rsync only creates the last component of a target; ${VPS_DEPLOY_PATH}/apps
# must exist before `rsync ./apps/webhook/ ...:.../apps/webhook/` works.
MKDIR_CMD="mkdir -p '${VPS_DEPLOY_PATH}/site' '${VPS_DEPLOY_PATH}/apps/webhook/data' '${VPS_DEPLOY_PATH}/infra/nginx'"
if [ "$DRY_RUN" = "1" ]; then
  emit "ssh ${SSH_OPTS} ${REMOTE} \"${MKDIR_CMD}\""
else
  # shellcheck disable=SC2086
  ssh ${SSH_OPTS} "$REMOTE" "$MKDIR_CMD"
fi

# Defaults to the immutable v<package.version> tag, never a newer HEAD that
# happens to retain the same package version. A dry run only reports these
# generators: it must not write downloads or tracked changelog HTML locally.
if [ "$DRY_RUN" = "1" ]; then
  emit "node scripts/build-source-archive.mjs"
  emit "node scripts/build-changelog-html.mjs"
else
  node scripts/build-source-archive.mjs
  node scripts/build-changelog-html.mjs
fi

# ----- 1. ship source trees -------------------------------------------
#
# site/legal/ holds the markdown sources for /privacy/, /terms/,
# /refund/ pages; only the rendered HTML under site/<name>/ should
# reach the doc root. --delete on the next deploy also wipes any
# previously-shipped copies. Defense-in-depth: nginx returns 404 on
# any .md request anyway (see infra/nginx/mailshade.org.conf).
#
# apps/webhook/: ship sources; the VPS builds the image via
# `docker compose up -d --build` (per playbook §9, avoid host-specific
# build artefacts). Exclude data/ so the production founder ledger is
# never overwritten by an empty dev tree.
for src in site apps/webhook infra; do
  extra_excludes=()
  case "$src" in
    site)         extra_excludes=("--exclude=legal/" "--exclude=downloads/") ;;
    apps/webhook) extra_excludes=("--exclude=data/" "--exclude=coverage/" "--exclude=.env.production" "--exclude=.env.local") ;;
  esac
  rsync_cmd=(
    rsync -az --delete
    -e "ssh ${SSH_OPTS}"
    "--exclude=.git" "--exclude=node_modules" "--exclude=.output" "--exclude=dist"
    "${extra_excludes[@]}"
    "./${src}/"
    "${REMOTE}:${VPS_DEPLOY_PATH}/${src}/"
  )
  if [ "$DRY_RUN" = "1" ] && [ -d "$src" ]; then
    emit "${rsync_cmd[*]}"
  elif [ "$DRY_RUN" = "1" ]; then
    echo "==> [dry-run] would skip rsync ${src}/ (not yet present in repo — earlier phase)"
  elif [ -d "$src" ]; then
    "${rsync_cmd[@]}"
  else
    echo "==> skip rsync ${src}/ (not yet present in repo — earlier phase)"
  fi
done

# Source archives are append-only: upload current aliases and this release's
# versioned files without --delete so older distributed versions stay
# available indefinitely.
source_rsync_cmd=(
  rsync -az
  -e "ssh ${SSH_OPTS}"
  "./site/downloads/"
  "${REMOTE}:${VPS_DEPLOY_PATH}/site/downloads/"
)
if [ "$DRY_RUN" = "1" ]; then
  emit "${source_rsync_cmd[*]}"
else
  "${source_rsync_cmd[@]}"
fi

# ----- 1b. build + ship the webhook image -----------------------------
#
# Why we ship a docker save tarball instead of letting `docker compose
# build` run on the VPS:
#
#   apps/webhook/Dockerfile uses `corepack enable && pnpm install
#   --frozen-lockfile`. corepack picks the latest pnpm (currently 11.x)
#   which fails any image build whose lockfile has packages with
#   un-approved install scripts (esbuild 0.21/0.28 ship one):
#       [ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: esbuild@0.21.5,...
#
#   The proper upstream fix is `pnpm.onlyBuiltDependencies: ["esbuild"]`
#   in apps/webhook/package.json — out of scope for the deploy task.
#   Until then, scripts/deploy/Dockerfile.webhook pins pnpm@10 so the
#   build completes; we build it locally, `docker save` to a gzipped
#   tar, rsync to the VPS, and `docker load` there. docker compose then
#   finds the image already loaded and skips its own build step.
WEBHOOK_IMAGE_TAG="mailshade/webhook:latest"
# Throwaway build output goes under /tmp so we don't pollute the repo
# tree (apps/webhook/.gitignore doesn't list a build dir and is
# forbidden_paths for this task). The TMPDIR fallback lets per-user
# scratch space win when the OS sets it (macOS default).
WEBHOOK_BUILD_DIR="${TMPDIR:-/tmp}/mailshade-deploy-$$"
WEBHOOK_TAR_PATH="$WEBHOOK_BUILD_DIR/mailshade-webhook.tar.gz"

if [ -d apps/webhook ]; then
  BUILD_CMD="docker build --platform=linux/amd64 -f scripts/deploy/Dockerfile.webhook -t '$WEBHOOK_IMAGE_TAG' apps/webhook/"
  SAVE_CMD="mkdir -p '$WEBHOOK_BUILD_DIR' && docker save '$WEBHOOK_IMAGE_TAG' | gzip > '$WEBHOOK_TAR_PATH'"
  RSYNC_TAR_CMD="rsync -az --partial -e \"ssh ${SSH_OPTS}\" '$WEBHOOK_TAR_PATH' ${REMOTE}:${VPS_DEPLOY_PATH}/apps/webhook/mailshade-webhook.tar.gz"

  if [ "$DRY_RUN" = "1" ]; then
    emit "$BUILD_CMD"
    emit "$SAVE_CMD"
    emit "$RSYNC_TAR_CMD"
  else
    echo "==> building $WEBHOOK_IMAGE_TAG (linux/amd64) via scripts/deploy/Dockerfile.webhook"
    eval "$BUILD_CMD"
    echo "==> docker save → $WEBHOOK_TAR_PATH"
    eval "$SAVE_CMD"
    echo "==> shipping tarball to ${REMOTE}:${VPS_DEPLOY_PATH}/apps/webhook/"
    eval "$RSYNC_TAR_CMD"
  fi
fi

# ----- 2. ship apps/webhook/.env.production ---------------------------
#
# Generated on-the-fly from .env.local values so secrets never get
# committed. Streams via ssh+cat (no temp file on dev disk) and lands
# at $VPS_DEPLOY_PATH/apps/webhook/.env.production with mode 600.
WEBHOOK_ENV_VARS=(
  "POLAR_WEBHOOK_SECRET"
  "POLAR_PRODUCT_FOUNDERS_ID"
  "POLAR_PRODUCT_LIFETIME_ID"
  "POLAR_PRODUCT_ANNUAL_ID"
  "POLAR_PRODUCT_MONTHLY_ID"
  "POLAR_ACCESS_TOKEN"
  "POLAR_ORG_ID"
  "POLAR_BENEFIT_LICENSE_KEYS_ID"
)
WEBHOOK_ENV_OPTIONAL_VARS=(
  "POLAR_API_BASE"
  "POLAR_CHECKOUT_SUCCESS_URL"
  "POLAR_PUBLIC_PORTAL_URL"
  "WEBHOOK_REPLAY_WINDOW_SECONDS"
  "FOUNDER_LIMIT"
)

if [ "$DRY_RUN" = "1" ]; then
  emit "ssh ${SSH_OPTS} ${REMOTE} 'umask 077 && cat > ${VPS_DEPLOY_PATH}/apps/webhook/.env.production' <<EOF"
  echo "    # generated by scripts/deploy.sh from .env.local on \$(hostname) at \$(date)"
  for v in "${WEBHOOK_ENV_VARS[@]}" "${WEBHOOK_ENV_OPTIONAL_VARS[@]}"; do
    echo "    ${v}=<from .env.local>"
  done
  echo "    PORT=3001"
  echo "    DATA_DIR=/app/data"
  echo "EOF"
else
  for v in "${WEBHOOK_ENV_VARS[@]}"; do
    if [ -z "${!v:-}" ]; then
      echo "deploy.sh: ${v} not set in .env.local — required for apps/webhook/.env.production" >&2
      exit 5
    fi
  done
  echo "==> shipping apps/webhook/.env.production (mode 600)"
  {
    echo "# generated by scripts/deploy.sh from .env.local — do not edit by hand"
    echo "# regenerate via: bash scripts/deploy.sh"
    echo "PORT=3001"
    # HOST=0.0.0.0 inside the container — required for Docker's host→container
    # port forwarding to reach the Hono listener. The image defaults to
    # 127.0.0.1 (apps/webhook/src/server.ts), which would isolate the listener
    # to the container's own loopback and produce nginx 502s.
    echo "HOST=0.0.0.0"
    echo "DATA_DIR=/app/data"
    for v in "${WEBHOOK_ENV_VARS[@]}"; do
      printf '%s=%s\n' "$v" "${!v}"
    done
    for v in "${WEBHOOK_ENV_OPTIONAL_VARS[@]}"; do
      if [ -n "${!v:-}" ]; then
        printf '%s=%s\n' "$v" "${!v}"
      fi
    done
  } | ssh ${SSH_OPTS} "$REMOTE" "umask 077 && cat > '${VPS_DEPLOY_PATH}/apps/webhook/.env.production' && chmod 600 '${VPS_DEPLOY_PATH}/apps/webhook/.env.production'"
fi

# ----- 2b. ship the deploy-time compose file --------------------------
#
# apps/webhook/docker-compose.yml is the *upstream* compose used for
# `pnpm dev` and the unit test harness (binds host port 3001). On the
# shared VPS 3001 is already taken by another tenant, so we override
# the port mapping by shipping a parallel compose file at
# apps/webhook/docker-compose.deploy.yml and pointing `docker compose
# -f` at it explicitly. See scripts/deploy/webhook-compose.yml for the
# rationale.
COMPOSE_DST="${VPS_DEPLOY_PATH}/apps/webhook/docker-compose.deploy.yml"
if [ "$DRY_RUN" = "1" ]; then
  emit "ssh ${SSH_OPTS} ${REMOTE} 'cat > ${COMPOSE_DST}' < scripts/deploy/webhook-compose.yml"
else
  echo "==> shipping docker-compose.deploy.yml"
  # shellcheck disable=SC2086
  ssh ${SSH_OPTS} "$REMOTE" "cat > '${COMPOSE_DST}'" < scripts/deploy/webhook-compose.yml
fi

# ----- 3. remote: install nginx vhosts + start webhook ---------------
#
# Vhost files land under /etc/nginx/$VPS_USER/ (owned by $VPS_USER per
# playbook §2; included by /etc/nginx/nginx.conf via the `include
# /etc/nginx/$VPS_USER/*.conf` line). nginx itself is reloaded under
# the project's hard-coded sudoers entry (only `nginx -t / -s reload`
# allowed — see playbook §2).
#
# apps/webhook/ docker-compose.yml uses the relative bind mount
# `./data:/app/data`, so the founder ledger lives at
# $VPS_DEPLOY_PATH/apps/webhook/data/founder-counter.json on the host
# and survives container restarts (covered by phase1-w3-t6).
REMOTE_SCRIPT=$(cat <<'EOF'
set -euo pipefail

DEPLOY_PATH="__DEPLOY_PATH__"
NGINX_DIR="__NGINX_DIR__"
PROJECT="__PROJECT__"
CONTAINER_NAME="mailshade-webhook"
HEALTH_DEADLINE=60   # seconds

cd "$DEPLOY_PATH"

# --- 3a. nginx vhosts ---
#
# Only sync auth.mailshade.org.conf explicitly — mailshade.org.conf is
# managed by an earlier phase + certbot edits (it adds the :443 SSL
# block and HTTP→HTTPS redirect in-place); blanket-rsyncing this dir
# from the repo would clobber certbot's work and break TLS. The
# auth.mailshade.org.conf in the repo already encodes the post-certbot
# state (:80 → :443 redirect + :443 server block with cert paths),
# so it can be safely re-rsynced on every deploy.
if [ -f infra/nginx/auth.mailshade.org.conf ]; then
  echo "==> installing auth.mailshade.org.conf → $NGINX_DIR/"
  cp infra/nginx/auth.mailshade.org.conf "$NGINX_DIR/auth.mailshade.org.conf"
fi
if [ -f infra/nginx/mailshade.org.conf ] && [ -f "$NGINX_DIR/mailshade.org.conf" ]; then
  echo "==> syncing mailshade.org.conf managed CSP block → $NGINX_DIR/"
  LANDING_CSP_BLOCK="$(awk '
    /# EmailOctopus powers the public newsletter form/ { print; getline; print; getline; print; exit }
  ' infra/nginx/mailshade.org.conf)"
  if [ -n "$LANDING_CSP_BLOCK" ]; then
    CSP_BLOCK="$LANDING_CSP_BLOCK" perl -0pi -e '
      BEGIN { $replacement = $ENV{"CSP_BLOCK"}; }
      s{    # (?:Strict CSP|EmailOctopus)[^\n]*\n(?:    # [^\n]*\n)?    add_header Content-Security-Policy "[^"]+" always;}{$replacement}s;
    ' "$NGINX_DIR/mailshade.org.conf"
  else
    echo "deploy.sh[remote]: could not find landing CSP block in infra/nginx/mailshade.org.conf" >&2
    exit 7
  fi
fi
echo "==> nginx -t (project-scoped sudoers)"
sudo nginx -t
sudo nginx -s reload

# --- 3b. apps/webhook/ stack ---
if [ -d apps/webhook ]; then
  cd apps/webhook
  if [ ! -f .env.production ]; then
    echo "deploy.sh[remote]: apps/webhook/.env.production missing — aborting" >&2
    exit 6
  fi
  if [ -f mailshade-webhook.tar.gz ]; then
    echo "==> docker load < mailshade-webhook.tar.gz"
    gunzip -c mailshade-webhook.tar.gz | docker load
    rm -f mailshade-webhook.tar.gz
  fi
  # The container runs as the `node` user (uid 1000) inside the image,
  # but the host bind-mount is owned by the deploy user (uid varies per
  # tenant). Without sudo we cannot chown directly — pipe through a
  # throwaway root container instead (the Docker daemon runs as root).
  # Idempotent: re-running just refreshes the ownership.
  mkdir -p data
  # node:22-alpine runs as root by default, which is what we need to
  # chown a host bind-mount. The mailshade/webhook image itself runs as
  # `node` (uid 1000) so it cannot chown its own mount.
  docker run --rm --user 0:0 -v "$PWD/data:/data" node:22-alpine chown -R 1000:1000 /data
  echo "==> docker compose up -d (apps/webhook/, project '$PROJECT')"
  # -f docker-compose.deploy.yml: deploy variant moves host port off the
  #   conflicting 3001 (see scripts/deploy/webhook-compose.yml).
  # --no-build: the image was loaded from the tarball above; we do NOT
  #   want compose to try to rebuild it from the Dockerfile (which fails
  #   under pnpm 11). --pull=never keeps it from racing to the registry.
  docker compose -p "$PROJECT" -f docker-compose.deploy.yml up -d --no-build --pull=never --remove-orphans
  cd "$DEPLOY_PATH"

  # --- 3c. wait for container `healthy` ---
  echo "==> waiting up to ${HEALTH_DEADLINE}s for $CONTAINER_NAME to report healthy"
  deadline=$(( $(date +%s) + HEALTH_DEADLINE ))
  while :; do
    status=$(docker ps --filter "name=$CONTAINER_NAME" --format '{{.Status}}' || true)
    if echo "$status" | grep -q 'healthy'; then
      echo "==> $CONTAINER_NAME: $status"
      break
    fi
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "deploy.sh[remote]: $CONTAINER_NAME did not become healthy in ${HEALTH_DEADLINE}s" >&2
      echo "==> last status: ${status:-<not running>}"
      docker compose -p "$PROJECT" logs --tail=80 || true
      exit 7
    fi
    sleep 3
  done
fi

# --- 3d. summary ---
docker ps --filter "name=$PROJECT" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
EOF
)

REMOTE_SCRIPT="${REMOTE_SCRIPT//__DEPLOY_PATH__/$VPS_DEPLOY_PATH}"
REMOTE_SCRIPT="${REMOTE_SCRIPT//__NGINX_DIR__//etc/nginx/$VPS_USER}"
# Strip the trailing _ from the container prefix so `docker compose -p`
# gets a clean project name (compose adds its own `-` between project
# and service). e.g. VPS_CONTAINER_PREFIX=mailshade_ → -p mailshade.
PROJECT_NAME="${VPS_CONTAINER_PREFIX%_}"
REMOTE_SCRIPT="${REMOTE_SCRIPT//__PROJECT__/$PROJECT_NAME}"

if [ "$DRY_RUN" = "1" ]; then
  emit "ssh ${SSH_OPTS} ${REMOTE} bash <<'REMOTE'"
  printf '%s\n' "$REMOTE_SCRIPT" | sed 's/^/    /'
  echo "REMOTE"
  echo ""
  echo "==> [dry-run] OK — no remote side effects."
  echo "==> [dry-run] stages:"
  echo "    1.  rsync site/ apps/webhook/ infra/ → ${REMOTE}:${VPS_DEPLOY_PATH}/"
  echo "    1b. docker build (linux/amd64) → docker save → rsync tarball"
  echo "    2.  ship apps/webhook/.env.production (mode 600) via ssh+cat"
  echo "    3.  remote: docker load < mailshade-webhook.tar.gz"
  echo "    4.  remote: install nginx vhosts → /etc/nginx/${VPS_USER}/, nginx -t + reload"
  echo "    5.  remote: docker compose up -d --no-build (apps/webhook/, project '${PROJECT_NAME}')"
  echo "    6.  remote: poll for 'healthy' (≤60s)"
  exit 0
fi

# shellcheck disable=SC2086
ssh ${SSH_OPTS} "${REMOTE}" bash <<<"$REMOTE_SCRIPT"
echo "==> deploy complete."
echo "==> verify with: curl -sS https://${MAILSHADE_AUTH_DOMAIN:-auth.mailshade.org}/healthz"
echo "==> verify with: bash scripts/test-webhook-fixture.sh"
