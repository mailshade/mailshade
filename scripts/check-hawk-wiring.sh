#!/usr/bin/env bash
# Guard: every extension UI entrypoint and the background entrypoint declares
# its Hawk policy through initHawk(...). Content scripts are deliberately out
# of scope and must not initialize the SDK.
# The background call is an intentional no-op because the upstream SDK is
# window-only; keeping it explicit prevents accidental constructor use there.
# Fails fast in CI so future entrypoints cannot skip the wiring.
set -euo pipefail

cd "$(dirname "$0")/.."

fail=0
mains=$(find src/entrypoints -mindepth 2 -maxdepth 2 -name 'main.tsx' -type f | sort)
files="src/entrypoints/background.ts $mains"
content_files=$(find src/entrypoints -maxdepth 1 -type f \( -name 'content-*.ts' -o -name '*.content.ts' \) | sort)

for f in $files; do
  if [ ! -f "$f" ]; then
    echo "FAIL: $f not found (expected entrypoint)" >&2
    fail=1
    continue
  fi
  if ! grep -Eq 'initHawk\(' "$f"; then
    echo "FAIL: $f does not call initHawk(...)" >&2
    fail=1
  fi
done

for f in $content_files; do
  if grep -Eq 'initHawk\(' "$f"; then
    echo "FAIL: $f initializes Hawk, but content scripts are intentionally excluded" >&2
    fail=1
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "" >&2
  echo "Every entrypoint must call initHawk('<scope>') to declare its crash-report policy." >&2
  echo "See src/utils/hawk.ts and src/entrypoints/popup/main.tsx for the pattern." >&2
  exit 1
fi

echo "OK: $(echo "$files" | wc -w | tr -d ' ') UI/background entrypoints declare Hawk policy; $(echo "$content_files" | wc -w | tr -d ' ') content entrypoints exclude Hawk"
