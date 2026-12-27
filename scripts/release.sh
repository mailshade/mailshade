#!/usr/bin/env bash
#
# Cut a Mailshade release locally.
#
#   bash scripts/release.sh patch        # 0.1.0 → 0.1.1
#   bash scripts/release.sh minor        # 0.1.0 → 0.2.0
#   bash scripts/release.sh major        # 0.1.0 → 1.0.0
#
# Refuses to run on a dirty tree (so the resulting commit is reproducible).
# Bumps package.json version (WXT auto-syncs the built manifest.json),
# regenerates CHANGELOG.md from conventional commits since the previous tag,
# runs every extension/webhook/landing/store/E2E/packed-zip quality gate,
# commits the bump + changelog, and creates an annotated tag locally.
#
# The script does NOT push — the operator does that. Pushing the tag triggers
# .github/workflows/release.yml, which builds + zips + uploads the artifact.
#
# Transactional: a failure after the bump — including tag creation or source
# archive generation — removes the local tag/commit and restores both release
# files, so the branch never lands in a half-bumped state.
#
# See docs/release-pipeline.md for the dry-run / undo recipe.

set -euo pipefail

BUMP="${1:-}"
case "$BUMP" in
  patch|minor|major) ;;
  *)
    echo "release: usage — bash scripts/release.sh patch|minor|major" >&2
    exit 1
    ;;
esac

# Hard-fail on dirty tree; the bump commit must be over a known-good HEAD.
DIRTY="$(git status --porcelain)"
if [[ -n "$DIRTY" ]]; then
  echo "release: refusing to run — working tree is dirty. Commit or stash first." >&2
  echo "release: dirty entries:" >&2
  echo "$DIRTY" >&2
  exit 2
fi

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
START_HEAD="$(git rev-parse HEAD)"

restore_release_start() {
  git reset --mixed "$START_HEAD" >/dev/null 2>&1 || true
  git restore --source="$START_HEAD" --worktree -- .
}

CURRENT="$(node -p "require('./package.json').version")"
NEXT="$(node -e "
const v = require('./package.json').version.split('.').map(Number);
const bump = process.argv[1];
if (bump === 'major')      { v[0]++; v[1] = 0; v[2] = 0; }
else if (bump === 'minor') {         v[1]++; v[2] = 0; }
else                       {                  v[2]++; }
process.stdout.write(v.join('.'));
" "$BUMP")"

LAST_TAG="$(git describe --tags --abbrev=0 2>/dev/null || true)"

# Refuse before installs, version edits, or commits. A failed tag command must
# never make rollback delete a tag that predated this release attempt.
if git rev-parse --verify --quiet "refs/tags/v$NEXT" >/dev/null; then
  echo "release: refusing to run — local tag v$NEXT already exists" >&2
  exit 3
fi

echo "release: installing all locked runtimes"
pnpm install --frozen-lockfile
pnpm --dir apps/webhook install --frozen-lockfile
pnpm --dir landing-seo install --frozen-lockfile
if [[ "$(uname -s)" == "Linux" ]]; then
  pnpm exec playwright install --with-deps chromium
else
  pnpm exec playwright install chromium
fi

echo "release: bump $CURRENT → $NEXT ($BUMP)"
if [[ -n "$LAST_TAG" ]]; then
  echo "release: since $LAST_TAG"
else
  echo "release: no prior tag — logging full history"
fi

# Step 1 — bump package.json.
npm version --no-git-tag-version --allow-same-version "$NEXT" >/dev/null

# Step 2 — regenerate CHANGELOG.md. Roll back the bump if this fails.
if ! node scripts/build-changelog.mjs \
       --since="$LAST_TAG" \
       --to=HEAD \
       --version="v$NEXT"; then
  echo "release: build-changelog failed — reverting release files" >&2
  restore_release_start
  exit 3
fi

# Step 3 — prove that the exact version about to be tagged is releasable. The
# packed smoke reads package.json, so this intentionally runs after the bump.
verify_cmd=(pnpm verify:release)
if [[ "$(uname -s)" == "Linux" && -z "${DISPLAY:-}" ]]; then
  if ! command -v xvfb-run >/dev/null 2>&1; then
    echo "release: Linux without DISPLAY requires xvfb-run for extension E2E" >&2
    restore_release_start
    exit 4
  fi
  verify_cmd=(xvfb-run -a pnpm verify:release)
fi
if ! "${verify_cmd[@]}"; then
  echo "release: verification failed — restoring tracked worktree" >&2
  restore_release_start
  exit 4
fi

# Quality gates are validators, not generators in the release worktree. If a
# generator changed a tracked file, the source commit was not reproducible;
# restore the clean start and require that generated output be committed first.
UNEXPECTED_TRACKED="$(git diff --name-only -- . ':(exclude)package.json' ':(exclude)CHANGELOG.md')"
if [[ -n "$UNEXPECTED_TRACKED" ]]; then
  echo "release: verification modified tracked files; commit generated output first:" >&2
  echo "$UNEXPECTED_TRACKED" >&2
  restore_release_start
  exit 4
fi

# Step 4 — commit + annotated tag.
if ! git add package.json CHANGELOG.md; then
  echo "release: git add failed — restoring tracked worktree and index" >&2
  restore_release_start
  exit 5
fi
if ! git commit -m "chore(release): v$NEXT"; then
  echo "release: git commit failed — restoring tracked worktree and index" >&2
  restore_release_start
  exit 6
fi
TAG_CREATED=0
rollback_release_commit() {
  if [[ "$TAG_CREATED" == "1" ]]; then
    git tag -d "v$NEXT" >/dev/null 2>&1 || true
  fi
  restore_release_start
}

if ! git tag -a "v$NEXT" -m "Release v$NEXT"; then
  echo "release: git tag failed — rolling back release commit" >&2
  rollback_release_commit
  exit 7
fi
TAG_CREATED=1

# Produce the self-hosted AGPL source archive from the same immutable tag.
if ! pnpm build:source-archive -- "v$NEXT"; then
  echo "release: source archive failed — rolling back tag and release commit" >&2
  rollback_release_commit
  exit 8
fi

echo
echo "release: ✓ v$NEXT committed and tagged locally."
echo "release: next steps (operator):"
echo "  git push origin main"
echo "  git push origin v$NEXT"
echo "release: pushing the tag triggers .github/workflows/release.yml"
echo "release:   which reruns all gates and uploads the packed extension,"
echo "release:   checksums, and versioned corresponding-source archives"
echo "release:   as artifact mailshade-v$NEXT-chrome (retention 90d)."
echo "release: undo locally (before push):"
echo "  git tag -d v$NEXT"
echo "  git reset --mixed HEAD~1 && git checkout -- package.json CHANGELOG.md"
