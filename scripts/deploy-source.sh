#!/usr/bin/env bash
# Publish only Mailshade's corresponding-source page and append-only archives.
#
# Usage:
#   bash scripts/deploy-source.sh v1.2.3
#   bash scripts/deploy-source.sh --dry-run v1.2.3

set -euo pipefail

DRY_RUN=0
REF=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help)
      sed -n '2,7p' "$0"
      exit 0
      ;;
    v[0-9]*.[0-9]*.[0-9]*)
      if [ -n "$REF" ]; then
        echo "deploy-source: pass exactly one release tag" >&2
        exit 2
      fi
      REF="$arg"
      ;;
    *)
      echo "deploy-source: unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if [ -z "$REF" ]; then
  echo "deploy-source: immutable vX.Y.Z tag is required" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [ -f .env.local ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env.local
  set +a
fi

: "${VPS_USER:?VPS_USER not set}"
: "${VPS_DEPLOY_PATH:?VPS_DEPLOY_PATH not set}"
: "${VPS_DEPLOY_KEY:?VPS_DEPLOY_KEY not set}"

TARGET="${VPS_HOST:-${VPS_IP:-}}"
if [ -z "$TARGET" ]; then
  echo "deploy-source: VPS_HOST or VPS_IP must be set" >&2
  exit 2
fi

VERSION="${REF#v}"
ARCHIVE="site/downloads/mailshade-${REF}-source.tar.gz"
CHECKSUM="${ARCHIVE}.sha256"
CURRENT_ARCHIVE="site/downloads/mailshade-source.tar.gz"
CURRENT_CHECKSUM="${CURRENT_ARCHIVE}.sha256"

for required in site/source/index.html "$ARCHIVE" "$CHECKSUM" "$CURRENT_ARCHIVE" "$CURRENT_CHECKSUM"; do
  if [ ! -f "$required" ]; then
    echo "deploy-source: missing $required; run: pnpm build:source-archive -- $REF" >&2
    exit 3
  fi
done

EXPECTED_VERSION="$(git show "$REF:package.json" | node -e \
  "let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>process.stdout.write(JSON.parse(s).version))")"
if [ "$EXPECTED_VERSION" != "$VERSION" ]; then
  echo "deploy-source: $REF contains package version $EXPECTED_VERSION" >&2
  exit 3
fi

(cd site/downloads && shasum -a 256 -c "$(basename "$CHECKSUM")")
(cd site/downloads && shasum -a 256 -c "$(basename "$CURRENT_CHECKSUM")")

EXPECTED_DIGEST="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"
CURRENT_DIGEST="$(shasum -a 256 "$CURRENT_ARCHIVE" | awk '{print $1}')"
VERSIONED_DECLARED_DIGEST="$(awk 'NF {print tolower($1); exit}' "$CHECKSUM")"
CURRENT_DECLARED_DIGEST="$(awk 'NF {print tolower($1); exit}' "$CURRENT_CHECKSUM")"
VERSIONED_DECLARED_NAME="$(awk 'NF {print $2; exit}' "$CHECKSUM")"
CURRENT_DECLARED_NAME="$(awk 'NF {print $2; exit}' "$CURRENT_CHECKSUM")"
VERSIONED_DECLARED_NAME="${VERSIONED_DECLARED_NAME#\*}"
CURRENT_DECLARED_NAME="${CURRENT_DECLARED_NAME#\*}"

if [ "$EXPECTED_DIGEST" != "$CURRENT_DIGEST" ] || ! cmp -s "$ARCHIVE" "$CURRENT_ARCHIVE"; then
  echo "deploy-source: current archive alias is not byte-identical to $ARCHIVE" >&2
  exit 3
fi
if [ "$VERSIONED_DECLARED_DIGEST" != "$EXPECTED_DIGEST" ] \
  || [ "$CURRENT_DECLARED_DIGEST" != "$EXPECTED_DIGEST" ]; then
  echo "deploy-source: local checksum declarations do not match archive bytes" >&2
  exit 3
fi
if [ "$VERSIONED_DECLARED_NAME" != "$(basename "$ARCHIVE")" ] \
  || [ "$CURRENT_DECLARED_NAME" != "$(basename "$CURRENT_ARCHIVE")" ]; then
  echo "deploy-source: checksum declarations contain unexpected filenames" >&2
  exit 3
fi

if ! [[ "$VPS_USER" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "deploy-source: VPS_USER contains unsafe characters" >&2
  exit 2
fi
validate_target() {
  case "$1" in
    ''|*[!A-Za-z0-9._:\[\]-]*)
      echo "deploy-source: deployment host contains unsafe characters" >&2
      exit 2
      ;;
  esac
}
validate_target "$TARGET"
if ! [[ "$VPS_DEPLOY_PATH" =~ ^/[A-Za-z0-9._/-]+$ ]] \
  || [[ "$VPS_DEPLOY_PATH" == *"/../"* ]] \
  || [[ "$VPS_DEPLOY_PATH" == */.. ]]; then
  echo "deploy-source: VPS_DEPLOY_PATH must be a canonical absolute path" >&2
  exit 2
fi

KEY="${VPS_DEPLOY_KEY/#\~/$HOME}"
REMOTE="$VPS_USER@$TARGET"

if [ "$DRY_RUN" = "1" ]; then
  echo "deploy-source: [dry-run] release=$REF remote=${REMOTE}:${VPS_DEPLOY_PATH}/site"
  echo "deploy-source: [dry-run] would create source/ and downloads/"
  echo "deploy-source: [dry-run] would refuse a conflicting remote immutable archive/checksum"
  echo "deploy-source: [dry-run] would atomically refresh aliases only after immutable verification"
  echo "deploy-source: [dry-run] would verify public version $VERSION, digests, and alias identity"
  exit 0
fi

if [ ! -f "$KEY" ]; then
  echo "deploy-source: key not found at $KEY" >&2
  exit 3
fi

if [ -z "${VPS_KNOWN_HOSTS_FILE:-}" ]; then
  echo "deploy-source: VPS_KNOWN_HOSTS_FILE is required for pinned host verification" >&2
  exit 3
fi
KNOWN_HOSTS="${VPS_KNOWN_HOSTS_FILE/#\~/$HOME}"
if [ ! -s "$KNOWN_HOSTS" ]; then
  echo "deploy-source: known_hosts file not found or empty at $KNOWN_HOSTS" >&2
  exit 3
fi
SSH_OPTS=(
  -i "$KEY"
  -o BatchMode=yes
  -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$KNOWN_HOSTS"
)

if [ -n "${VPS_HOST:-}" ] \
  && ! { getent hosts "$VPS_HOST" >/dev/null 2>&1 || host "$VPS_HOST" >/dev/null 2>&1; }; then
  if [ -n "${VPS_IP:-}" ]; then
    TARGET="$VPS_IP"
    validate_target "$TARGET"
    REMOTE="$VPS_USER@$TARGET"
  else
    echo "deploy-source: VPS_HOST '$VPS_HOST' does not resolve and VPS_IP is not set" >&2
    exit 4
  fi
fi

STAGE_ID=".mailshade-source-stage-${REF}-$$-${RANDOM}"
REMOTE_STAGE="${VPS_DEPLOY_PATH}/${STAGE_ID}"
ssh "${SSH_OPTS[@]}" "$REMOTE" \
  "mkdir -p '${VPS_DEPLOY_PATH}/site/source' '${VPS_DEPLOY_PATH}/site/downloads' '${REMOTE_STAGE}'"

# Upload into a non-public staging directory. The remote transaction below
# installs a versioned file only when absent, accepts an exact repeat, and
# refuses any existing archive/checksum whose digest differs.
rsync -az -e "ssh ${SSH_OPTS[*]}" \
  "$ARCHIVE" "$CHECKSUM" "$CURRENT_ARCHIVE" "$CURRENT_CHECKSUM" \
  "${REMOTE}:${REMOTE_STAGE}/"

ssh "${SSH_OPTS[@]}" "$REMOTE" bash -s -- \
  "$VPS_DEPLOY_PATH" "$STAGE_ID" "$(basename "$ARCHIVE")" "$EXPECTED_DIGEST" <<'REMOTE_SCRIPT'
set -euo pipefail

deploy_path="$1"
stage_id="$2"
versioned_name="$3"
expected_digest="$4"
stage="$deploy_path/$stage_id"
downloads="$deploy_path/site/downloads"
lock="$deploy_path/.mailshade-source-deploy.lock"
current_name="mailshade-source.tar.gz"
lock_held=0

digest_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

declared_digest() {
  awk 'NF {print tolower($1); exit}' "$1"
}

declared_name() {
  awk 'NF {name=$2; sub(/^\*/, "", name); print name; exit}' "$1"
}

cleanup() {
  rm -rf "$stage"
  if [ "$lock_held" = "1" ]; then rmdir "$lock" 2>/dev/null || true; fi
}
trap cleanup EXIT

for staged in \
  "$stage/$versioned_name" "$stage/$versioned_name.sha256" \
  "$stage/$current_name" "$stage/$current_name.sha256"; do
  if [ -L "$staged" ] || [ ! -f "$staged" ]; then
    echo "deploy-source: invalid staged file $staged" >&2
    exit 41
  fi
done

if [ "$(digest_file "$stage/$versioned_name")" != "$expected_digest" ] \
  || [ "$(digest_file "$stage/$current_name")" != "$expected_digest" ] \
  || ! cmp -s "$stage/$versioned_name" "$stage/$current_name"; then
  echo "deploy-source: staged current alias is not byte-identical to $versioned_name" >&2
  exit 42
fi
if [ "$(declared_digest "$stage/$versioned_name.sha256")" != "$expected_digest" ] \
  || [ "$(declared_digest "$stage/$current_name.sha256")" != "$expected_digest" ] \
  || [ "$(declared_name "$stage/$versioned_name.sha256")" != "$versioned_name" ] \
  || [ "$(declared_name "$stage/$current_name.sha256")" != "$current_name" ]; then
  echo "deploy-source: staged checksum contract is invalid" >&2
  exit 42
fi

if ! mkdir "$lock" 2>/dev/null; then
  echo "deploy-source: another source deployment holds $lock" >&2
  exit 43
fi
lock_held=1
mkdir -p "$downloads"

verify_existing_immutable() {
  target="$downloads/$versioned_name"
  checksum="$target.sha256"
  if [ -e "$target" ] || [ -L "$target" ]; then
    if [ -L "$target" ] || [ ! -f "$target" ]; then
      echo "deploy-source: refusing non-regular immutable archive $target" >&2
      exit 44
    fi
    actual="$(digest_file "$target")"
    if [ "$actual" != "$expected_digest" ]; then
      echo "deploy-source: refusing to overwrite $versioned_name (remote=$actual local=$expected_digest)" >&2
      exit 45
    fi
  fi
  if [ -e "$checksum" ] || [ -L "$checksum" ]; then
    if [ -L "$checksum" ] || [ ! -f "$checksum" ]; then
      echo "deploy-source: refusing non-regular immutable checksum $checksum" >&2
      exit 44
    fi
    actual="$(declared_digest "$checksum")"
    if [ "$actual" != "$expected_digest" ] \
      || [ "$(declared_name "$checksum")" != "$versioned_name" ]; then
      echo "deploy-source: refusing to overwrite conflicting $versioned_name.sha256" >&2
      exit 45
    fi
  fi
}

install_atomic() {
  source_file="$1"
  target_file="$2"
  temporary="$target_file.tmp.$$"
  install -m 0644 "$source_file" "$temporary"
  mv -f "$temporary" "$target_file"
}

verify_existing_immutable
if [ ! -e "$downloads/$versioned_name" ] && [ ! -L "$downloads/$versioned_name" ]; then
  install_atomic "$stage/$versioned_name" "$downloads/$versioned_name"
fi
if [ ! -e "$downloads/$versioned_name.sha256" ] \
  && [ ! -L "$downloads/$versioned_name.sha256" ]; then
  install_atomic "$stage/$versioned_name.sha256" "$downloads/$versioned_name.sha256"
fi

# The mutable aliases are refreshed only after immutable files have passed the
# conflict check. Each rename is atomic on the deployment filesystem.
install_atomic "$stage/$current_name" "$downloads/$current_name"
install_atomic "$stage/$current_name.sha256" "$downloads/$current_name.sha256"

if ! cmp -s "$downloads/$versioned_name" "$downloads/$current_name" \
  || [ "$(digest_file "$downloads/$current_name")" != "$expected_digest" ] \
  || [ "$(declared_digest "$downloads/$current_name.sha256")" != "$expected_digest" ]; then
  echo "deploy-source: remote current alias verification failed" >&2
  exit 46
fi
REMOTE_SCRIPT

# source/ is a dedicated generated page and may be replaced as a directory.
# downloads/ is never synchronized with --delete and is mutated only by the
# guarded transaction above.
rsync -az --delete -e "ssh ${SSH_OPTS[*]}" \
  ./site/source/ "${REMOTE}:${VPS_DEPLOY_PATH}/site/source/"

PUBLIC_BASE="${PUBLIC_BASE_URL:-https://mailshade.org}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

verify_public_source() {
  curl -fsSL --max-time 20 "$PUBLIC_BASE/source/" | grep -Fq '/downloads/mailshade-source.tar.gz'
  curl -fsSL --max-time 30 \
    "$PUBLIC_BASE/downloads/mailshade-${REF}-source.tar.gz" \
    -o "$TMP_DIR/mailshade-${REF}-source.tar.gz"
  curl -fsSL --max-time 20 \
    "$PUBLIC_BASE/downloads/mailshade-${REF}-source.tar.gz.sha256" \
    -o "$TMP_DIR/mailshade-${REF}-source.tar.gz.sha256"
  curl -fsSL --max-time 30 \
    "$PUBLIC_BASE/downloads/mailshade-source.tar.gz" \
    -o "$TMP_DIR/mailshade-source.tar.gz"
  curl -fsSL --max-time 20 \
    "$PUBLIC_BASE/downloads/mailshade-source.tar.gz.sha256" \
    -o "$TMP_DIR/mailshade-source.tar.gz.sha256"
  versioned_public_digest="$(shasum -a 256 "$TMP_DIR/mailshade-${REF}-source.tar.gz" | awk '{print $1}')"
  current_public_digest="$(shasum -a 256 "$TMP_DIR/mailshade-source.tar.gz" | awk '{print $1}')"
  versioned_public_declared="$(awk 'NF {print tolower($1); exit}' "$TMP_DIR/mailshade-${REF}-source.tar.gz.sha256")"
  current_public_declared="$(awk 'NF {print tolower($1); exit}' "$TMP_DIR/mailshade-source.tar.gz.sha256")"
  [ "$versioned_public_digest" = "$EXPECTED_DIGEST" ]
  [ "$current_public_digest" = "$EXPECTED_DIGEST" ]
  [ "$versioned_public_declared" = "$EXPECTED_DIGEST" ]
  [ "$current_public_declared" = "$EXPECTED_DIGEST" ]
  cmp -s "$TMP_DIR/mailshade-${REF}-source.tar.gz" "$TMP_DIR/mailshade-source.tar.gz"
}

for attempt in 1 2 3 4 5 6; do
  if verify_public_source; then
    echo "deploy-source: published and verified $REF at $PUBLIC_BASE/source/"
    exit 0
  fi
  if [ "$attempt" -lt 6 ]; then
    sleep 5
  fi
done

echo "deploy-source: public verification failed for $REF" >&2
exit 5
