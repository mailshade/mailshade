#!/usr/bin/env bash
# Private functions for webhook-foreground.sh; never a separately launched job.
# The unchanged Jenkins launcher holds the existing shared host lock.
# Reuses deploy-source.sh's fixed-file validation and per-file install semantics.
# There is no five-file atomic transaction or automatic static rollback.
[[ ${BASH_SOURCE[0]} != "$0" ]] || { echo 'source-publication: source this private helper through the existing command' >&2; exit 2; }
readonly MAILSHADE_SOURCE_SITE_ROOT='/opt/mailshade/site'
readonly MAILSHADE_SOURCE_PUBLIC_BASE='https://mailshade.org'
readonly MAILSHADE_SOURCE_VERSIONED='mailshade-v1.2.5-source.tar.gz'
readonly MAILSHADE_SOURCE_CURRENT='mailshade-source.tar.gz'

publish_seo_artifact() {
  python3 - "$1" "$2" "$3" "$MAILSHADE_SOURCE_SITE_ROOT" <<'PY_SEO'
import hashlib
import os
from pathlib import Path
import re
import stat
import sys
import tarfile

SEO_PREFIXES = ("site/guide/", "site/platform/", "site/compare/", "site/_next/", "site/og/")

def publish_seo(artifact, checksum, commit, root, *, check_only=False):
    """Publish a bounded SEO patch; assets first, no deletion or service changes."""
    import io
    import signal
    import tempfile

    def ensure(ok, message):
        if not ok:
            raise ValueError(message)

    artifact, root = Path(artifact), Path(root)
    ensure(re.fullmatch(r"[0-9a-f]{64}", checksum) and re.fullmatch(r"[0-9a-f]{40}", commit),
           "invalid SEO artifact identity")
    ensure(artifact.is_file() and not artifact.is_symlink() and artifact.stat().st_size <= 64 * 1024**2,
           "SEO artifact must be a regular file no larger than 64 MiB")
    raw = artifact.read_bytes()
    ensure(hashlib.sha256(raw).hexdigest() == checksum, "SEO artifact SHA256 mismatch")
    files, total = {}, 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:*") as archive:
        for member in archive:
            name = member.name
            ensure(len(files) < 10000 and len(name) <= 512 and name not in files
                   and member.isfile() and not member.issparse() and "\\" not in name
                   and all(p and not p.startswith(".") for p in name.split("/"))
                   and all(ord(c) >= 32 and ord(c) != 127 for c in name),
                   "unsafe or duplicate SEO archive entry")
            ensure(name in ("deployment-scope.txt", "source-commit.txt")
                   or name.startswith(SEO_PREFIXES), "file outside fixed SEO sections")
            total += member.size
            ensure(0 <= member.size <= 16 * 1024**2 and total <= 128 * 1024**2,
                   "SEO payload exceeds size limit")
            with archive.extractfile(member) as stream:
                data = stream.read(member.size + 1)
            ensure(len(data) == member.size, "truncated SEO file")
            files[name] = data
    for name in files:
        ensure(not any(str(parent) in files for parent in Path(name).parents),
               "SEO archive file is a parent of another file")
    ensure(files.pop("deployment-scope.txt", None) == b"seo-only\n", "invalid SEO scope")
    ensure(files.pop("source-commit.txt", None) == (commit + "\n").encode(), "SEO source mismatch")
    ensure(files and any(name.endswith(".html") for name in files), "SEO payload has no page")
    if check_only:
        return len(files)
    ensure(root.is_dir() and not root.is_symlink() and root.resolve() == root,
           "existing fixed SEO document root required")
    previous, previous_size = {}, 0
    for name in files:
        target = root / name.split("/", 1)[1]
        for parent in (target, *target.parents):
            if parent == root:
                break
            ensure(not parent.is_symlink(), "symlink in SEO target")
            if parent != target:
                ensure(not parent.exists() or parent.is_dir(), "non-directory SEO parent")
        ensure(not target.exists() or target.is_file(), "SEO target is not a regular file")
        if target.exists():
            meta = target.stat()
            previous_size += meta.st_size
            ensure(meta.st_size <= 16 * 1024**2 and previous_size <= 128 * 1024**2,
                   "existing SEO files exceed rollback memory limit")
            previous[target] = (target.read_bytes(), meta)
        else:
            previous[target] = None

    def replace(target, data, meta=None):
        missing = []
        parent = target.parent
        while not parent.exists():
            missing.append(parent)
            parent = parent.parent
        for directory in reversed(missing):
            directory.mkdir(mode=0o755)
            directory.chmod(0o755)
        fd, temp = tempfile.mkstemp(prefix=".seo-", dir=target.parent)
        try:
            with os.fdopen(fd, "wb") as output:
                output.write(data)
                output.flush()
                os.fsync(output.fileno())
                os.fchmod(output.fileno(), stat.S_IMODE(meta.st_mode) if meta else 0o644)
                if meta and os.geteuid() == 0:
                    os.fchown(output.fileno(), meta.st_uid, meta.st_gid)
            os.replace(temp, target)
        finally:
            Path(temp).unlink(missing_ok=True)

    def interrupted(signum, _frame):
        raise InterruptedError("SEO publication interrupted")
    handlers = {sig: signal.signal(sig, interrupted) for sig in (signal.SIGTERM, signal.SIGINT)}
    installed = []
    try:
        for name in sorted(files, key=lambda name: (name.endswith(".html"), name)):
            target = root / name.split("/", 1)[1]
            old = previous[target]
            installed.append(target)
            replace(target, files[name], old[1] if old else None)
        ensure(all((root / name.split("/", 1)[1]).read_bytes() == data for name, data in files.items()),
               "SEO installed bytes differ")
    except BaseException:
        for sig in handlers:
            signal.signal(sig, signal.SIG_IGN)
        for target in reversed(installed):
            old = previous[target]
            if old is None:
                target.unlink(missing_ok=True)
            else:
                replace(target, *old)
        raise
    finally:
        for sig, handler in handlers.items():
            signal.signal(sig, handler)
    return len(files)

try:
    count = publish_seo(*sys.argv[1:])
    print(f"mailshade-webhook: seo-only=verified files={count} source={sys.argv[3]}")
except Exception as error:
    print(f"mailshade-webhook: SEO publication failed: {error}", file=sys.stderr)
    sys.exit(1)
PY_SEO
}

prepare_source_publication() {
  local input="$1" stage="$2" mode="${3:-combined}"
  command -v python3 >/dev/null || fail 'combined release requires standard Python 3'
  source_digest="$(python3 - "$input" "$stage" "$mode" "$source_commit" "$MAILSHADE_SOURCE_VERSIONED" <<'PY'
import hashlib
from pathlib import Path
import re
import sys
import tarfile

artifact, stage = map(Path, sys.argv[1:3])
mode, commit, versioned = sys.argv[3:]
current = 'mailshade-source.tar.gz'
limits = {
    'site/source/index.html': 1024 * 1024,
    f'site/downloads/{versioned}': 64 * 1024 * 1024,
    f'site/downloads/{versioned}.sha256': 4096,
    f'site/downloads/{current}': 64 * 1024 * 1024,
    f'site/downloads/{current}.sha256': 4096,
}
if mode == 'source-only':
    limits.update({'deployment-scope.txt': 12, 'source-commit.txt': 41})
    required = set(limits)
else:
    limits['image.tar'] = 512 * 1024 * 1024
    required = set(limits)
    # Fixed files of a combined billing release, never accepted for source-only.
    limits.update({name: 1024 * 1024 for name in (
        'site/index.html', 'site/upgrade-success/index.html', 'site/assets/upgrade-success.js',
        'site/privacy/index.html', 'site/terms/index.html', 'site/refund/index.html',
    )})
    limits['billing.env'] = 16384
try:
    if not 0 < artifact.stat().st_size <= 640 * 1024 * 1024:
        raise ValueError('combined artifact exceeds the 640 MiB limit')
    with artifact.open('rb') as raw, tarfile.open(fileobj=raw, mode='r:') as archive:
        members = {}
        for member in archive:
            if member.name not in limits or member.name in members:
                raise ValueError('unexpected or duplicate combined archive member')
            if member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE):
                raise ValueError('combined archive requires regular files without links')
            if archive.pax_headers or member.pax_headers or member.issparse():
                raise ValueError('extended/sparse entries are not accepted')
            if member.offset_data != member.offset + 512:
                raise ValueError('extended archive headers are not accepted')
            if not 0 < member.size <= limits[member.name]:
                raise ValueError('combined archive member size is invalid')
            members[member.name] = member
        if not required.issubset(members):
            raise ValueError('archive must contain all required release files')
        raw.seek(archive.offset)
        while True:
            tail = raw.read(1024 * 1024)
            if not tail:
                break
            if any(tail):
                raise ValueError('unexpected trailing archive data')
        for name, member in members.items():
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, target.open('xb') as output:
                remaining = member.size
                while remaining:
                    chunk = source.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError('truncated combined archive member')
                    output.write(chunk)
                    remaining -= len(chunk)
    if mode == 'source-only':
        if (stage / 'deployment-scope.txt').read_bytes() != b'source-only\n':
            raise ValueError('invalid source-only scope')
        if (stage / 'source-commit.txt').read_bytes() != (commit + '\n').encode('ascii'):
            raise ValueError('source-only commit mismatch')
    downloads = stage / 'site/downloads'
    versioned_bytes = (downloads / versioned).read_bytes()
    if versioned_bytes != (downloads / current).read_bytes():
        raise ValueError('source alias differs from the versioned archive')
    digest = hashlib.sha256(versioned_bytes).hexdigest()
    for name in (versioned, current):
        declaration = (downloads / f'{name}.sha256').read_text(encoding='ascii')
        if not re.fullmatch(re.escape(digest) + r' [ *]' + re.escape(name) + r'\n?', declaration):
            raise ValueError('source checksum must declare the exact digest and filename')
    if b'/downloads/mailshade-source.tar.gz' not in (stage / 'site/source/index.html').read_bytes():
        raise ValueError('source page is missing the stable archive link')
    print(digest)
except (OSError, ValueError, UnicodeError, tarfile.TarError) as error:
    print(f'mailshade-webhook: invalid combined release: {error}', file=sys.stderr)
    sys.exit(1)
PY
)" || fail 'combined source validation failed before Docker replacement'
}

check_source_publication_conflicts() {
  local stage="$1" directory="$MAILSHADE_SOURCE_SITE_ROOT" target checksum name
  while [[ "$directory" != / ]]; do
    [[ -d "$directory" && ! -L "$directory" ]] || fail 'unsafe or missing fixed source site root'
    directory=$(dirname "$directory")
  done
  for directory in "$MAILSHADE_SOURCE_SITE_ROOT/source" "$MAILSHADE_SOURCE_SITE_ROOT/downloads"; do
    if [[ -e "$directory" || -L "$directory" ]]; then
      [[ -d "$directory" && ! -L "$directory" ]] || fail 'unsafe source publication directory'
    fi
  done
  for name in index.html upgrade-success/index.html assets/upgrade-success.js privacy/index.html terms/index.html refund/index.html; do
    [[ -f "$stage/site/$name" ]] || continue
    directory="$MAILSHADE_SOURCE_SITE_ROOT/$(dirname "$name")"
    [[ -d "$directory" && ! -L "$directory" ]] || fail 'unsafe or missing billing page directory'
    target="$MAILSHADE_SOURCE_SITE_ROOT/$name"
    [[ ! -e "$target" && ! -L "$target" ]] || [[ -f "$target" && ! -L "$target" ]] || fail 'unsafe billing page target'
  done
  for target in "$MAILSHADE_SOURCE_SITE_ROOT/source/index.html" \
    "$MAILSHADE_SOURCE_SITE_ROOT/downloads/$MAILSHADE_SOURCE_VERSIONED" \
    "$MAILSHADE_SOURCE_SITE_ROOT/downloads/$MAILSHADE_SOURCE_VERSIONED.sha256" \
    "$MAILSHADE_SOURCE_SITE_ROOT/downloads/$MAILSHADE_SOURCE_CURRENT" \
    "$MAILSHADE_SOURCE_SITE_ROOT/downloads/$MAILSHADE_SOURCE_CURRENT.sha256"; do
    if [[ -e "$target" || -L "$target" ]]; then
      [[ -f "$target" && ! -L "$target" ]] || fail 'refusing non-regular source target'
    fi
  done
  target="$MAILSHADE_SOURCE_SITE_ROOT/downloads/$MAILSHADE_SOURCE_VERSIONED"
  checksum="$target.sha256"
  if [[ -e "$target" ]] && [[ "$(hash_file "$target")" != "$source_digest" ]]; then
    fail 'immutable versioned source archive conflicts; no Docker replacement attempted'
  fi
  if [[ -e "$checksum" ]] && ! cmp -s "$stage/site/downloads/$MAILSHADE_SOURCE_VERSIONED.sha256" "$checksum"; then
    fail 'immutable versioned source checksum conflicts; no Docker replacement attempted'
  fi
}

install_source_file() {
  source_install_temp=$(mktemp "$2.tmp.XXXXXX")
  install -m 0644 "$1" "$source_install_temp"
  mv -f -- "$source_install_temp" "$2"
  source_install_temp=''
}

publish_source_publication() {
  local stage="$1" downloads="$MAILSHADE_SOURCE_SITE_ROOT/downloads" name
  printf 'mailshade-webhook: stage=source-publication archive=%s source_sha256=%s\n' "$MAILSHADE_SOURCE_VERSIONED" "$source_digest"
  mkdir -p -m 0755 "$MAILSHADE_SOURCE_SITE_ROOT/source" "$downloads"
  for name in "$MAILSHADE_SOURCE_VERSIONED" "$MAILSHADE_SOURCE_VERSIONED.sha256"; do
    if [[ ! -e "$downloads/$name" ]]; then install_source_file "$stage/site/downloads/$name" "$downloads/$name"; fi
  done
  for name in "$MAILSHADE_SOURCE_CURRENT" "$MAILSHADE_SOURCE_CURRENT.sha256"; do
    install_source_file "$stage/site/downloads/$name" "$downloads/$name"
  done
  install_source_file "$stage/site/source/index.html" "$MAILSHADE_SOURCE_SITE_ROOT/source/index.html"
  for name in index.html upgrade-success/index.html assets/upgrade-success.js privacy/index.html terms/index.html refund/index.html; do
    [[ -f "$stage/site/$name" ]] || continue
    install_source_file "$stage/site/$name" "$MAILSHADE_SOURCE_SITE_ROOT/$name"
  done
  cmp -s "$downloads/$MAILSHADE_SOURCE_VERSIONED" "$downloads/$MAILSHADE_SOURCE_CURRENT"
  [[ "$(hash_file "$downloads/$MAILSHADE_SOURCE_CURRENT")" = "$source_digest" ]]
  cmp -s "$stage/site/downloads/$MAILSHADE_SOURCE_CURRENT.sha256" "$downloads/$MAILSHADE_SOURCE_CURRENT.sha256"

  # Single bounded readback: five GETs, at most 110 seconds total. Independent
  # owner acceptance follows the existing job; no retry/scheduler is added.
  mkdir "$stage/source-public"
  curl -fsSL --proto '=https' --proto-redir '=https' --max-time 20 --max-filesize 1048576 \
    "$MAILSHADE_SOURCE_PUBLIC_BASE/source/" -o "$stage/source-public/index.html"
  cmp -s "$stage/site/source/index.html" "$stage/source-public/index.html"
  for name in "$MAILSHADE_SOURCE_VERSIONED" "$MAILSHADE_SOURCE_CURRENT"; do
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 30 --max-filesize 67108864 \
      "$MAILSHADE_SOURCE_PUBLIC_BASE/downloads/$name" -o "$stage/source-public/$name"
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 15 --max-filesize 4096 \
      "$MAILSHADE_SOURCE_PUBLIC_BASE/downloads/$name.sha256" -o "$stage/source-public/$name.sha256"
    [[ "$(hash_file "$stage/source-public/$name")" = "$source_digest" ]]
    cmp -s "$stage/site/downloads/$name.sha256" "$stage/source-public/$name.sha256"
  done
  cmp -s "$stage/source-public/$MAILSHADE_SOURCE_VERSIONED" "$stage/source-public/$MAILSHADE_SOURCE_CURRENT"
  for name in index.html upgrade-success/index.html assets/upgrade-success.js privacy/index.html terms/index.html refund/index.html; do
    [[ -f "$stage/site/$name" ]] || continue
    mkdir -p "$stage/source-public/$(dirname "$name")"
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 10 --max-filesize 1048576 \
      "$MAILSHADE_SOURCE_PUBLIC_BASE/${name%index.html}" -o "$stage/source-public/$name"
    cmp -s "$stage/site/$name" "$stage/source-public/$name"
  done
  printf 'mailshade-webhook: source-publication=verified source_sha256=%s\n' "$source_digest"
}
