#!/usr/bin/env bash
# Fixed Jenkins command: Docker-save (optionally bundled with corresponding
# source files) -> exact-service Compose -> health -> source publication.
# The provisioned launcher owns the shared host lock and a longer outer timeout.
# This file neither obtains access nor installs itself; never run it via SSH.
set -Eeuo pipefail
umask 077

fail() { printf 'mailshade-webhook: %s\n' "$*" >&2; exit 1; }
[[ $# == 3 ]] || fail 'expected: IMAGE_ARCHIVE ARTIFACT_SHA256 SOURCE_COMMIT'
artifact=$1
artifact_sha=$2
source_commit=$3
command_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
readonly MAILSHADE_AUTH_NGINX='/etc/nginx/mailshade/auth.mailshade.org.conf'
[[ "$artifact" = /* && -f "$artifact" && ! -L "$artifact" ]] || fail 'archive must be an absolute regular file'
[[ "$artifact_sha" =~ ^[0-9a-f]{64}$ ]] || fail 'invalid artifact SHA-256'
[[ "$source_commit" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid source commit'

for tool in tar; do
  command -v "$tool" >/dev/null || fail "required command unavailable: $tool"
done
hash_file() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}
[[ "$(hash_file "$artifact")" = "$artifact_sha" ]] || fail 'artifact hash mismatch'

# The same fixed Jenkins job also accepts a bounded static-only patch. Branch
# before inspecting/replacing billing containers or reading their configuration.
if [[ "$(tar -xOf "$artifact" deployment-scope.txt 2>/dev/null || true)" = seo-only ]]; then
  source "$command_dir/source-publication.sh"
  publish_seo_artifact "$artifact" "$artifact_sha" "$source_commit"
  exit 0
fi
if [[ "$(tar -xOf "$artifact" deployment-scope.txt 2>/dev/null || true)" = source-only ]]; then
  source "$command_dir/source-publication.sh"
  work=$(mktemp -d "${artifact%/*}/.mailshade-source-XXXXXXXX")
  source_install_temp=''
  trap '[[ -z "$source_install_temp" ]] || rm -f -- "$source_install_temp"; rm -rf -- "$work"' EXIT
  cp "$artifact" "$work/input.tar"
  [[ "$(hash_file "$work/input.tar")" = "$artifact_sha" ]] || fail 'staged artifact hash mismatch'
  prepare_source_publication "$work/input.tar" "$work" source-only
  check_source_publication_conflicts "$work"
  publish_source_publication "$work"
  printf 'mailshade-webhook: result=source-only-verified source=%s\n' "$source_commit"
  exit 0
fi
for tool in docker jq curl timeout; do
  command -v "$tool" >/dev/null || fail "required command unavailable: $tool"
done

# This override is trusted launcher configuration (and the offline test fixture
# root), not an uploaded artifact field or a user-supplied Jenkins parameter.
deploy_dir=${MAILSHADE_WEBHOOK_DIR:-/opt/mailshade/apps/webhook}
[[ "$deploy_dir" = /* && -d "$deploy_dir" && ! -L "$deploy_dir" ]] || fail 'existing webhook directory required'
cd "$deploy_dir"
deploy_dir=$(pwd -P)
for file in docker-compose.deploy.yml .env.production data/founder-counter.json; do
  [[ -f "$file" && ! -L "$file" && -s "$file" ]] || fail "missing/nonregular existing file: $file"
done
[[ -d data && ! -L data ]] || fail 'existing data bind required'
# Image-only hookup: preserve the exact already-reviewed host Compose file.
[[ "$(hash_file docker-compose.deploy.yml)" = eab300ca4393f54b269e878f7b8de5cc9bb36faf37a415ef5347c1ca0e53a2cd ]] || fail 'existing Compose differs from reviewed image-only baseline'
jq -e 'type == "object"' data/founder-counter.json >/dev/null || fail 'existing ledger is not JSON'

work=$(mktemp -d "$deploy_dir/.jenkins-webhook-XXXXXXXX")
printf 'mailshade-webhook: evidence_dir=%s\n' "$work"
cleanup_payload() {
  rm -f -- "$work/input.tar" "$work/image.tar" "$work/runtime-env.json"
  rm -rf -- "$work/site" "$work/source-public"
}
trap 'cleanup_payload; rm -f -- "$work/billing.env" "$work/predecessor-billing.env"' EXIT
# Copy once, then validate/use those same bytes. Raw Docker-save input retains
# the existing parser. A combined release is a plain outer tar, never a change
# to Docker's format; only fixed source/billing files enter private work.
cp "$artifact" "$work/input.tar"
[[ "$(hash_file "$work/input.tar")" = "$artifact_sha" ]] || fail 'staged artifact hash mismatch'
tar -tf "$work/input.tar" > "$work/input-members.txt"
source_publication=0
if grep -Eq '^(image\.tar$|site/)' "$work/input-members.txt"; then
  # This installed project-owned helper is not read from the uploaded archive.
  source "$command_dir/source-publication.sh"
  prepare_source_publication "$work/input.tar" "$work"
  check_source_publication_conflicts "$work"
  source_publication=1
else
  mv "$work/input.tar" "$work/image.tar"
fi
# Nothing from the inner image archive is extracted onto the host; only named
# JSON metadata is read through tar, exactly as for the original raw-image path.
tar -tf "$work/image.tar" > "$work/archive-members.txt"
tar -xOf "$work/image.tar" manifest.json > "$work/manifest.json"
image_tag="mailshade/webhook:jenkins-$source_commit"
jq -e --arg tag "$image_tag" 'type == "array" and length == 1 and .[0].RepoTags == [$tag] and (.[0].Layers | type == "array")' "$work/manifest.json" >/dev/null || fail 'archive must contain only the exact Mailshade image tag'
config_path=$(jq -r '.[0].Config' "$work/manifest.json")
[[ "$config_path" =~ ^([0-9a-f]{64}\.json|blobs/sha256/[0-9a-f]{64})$ ]] || fail 'unexpected Docker image config path'
tar -xOf "$work/image.tar" "$config_path" > "$work/image-config.json"
config_sha=$(hash_file "$work/image-config.json")
[[ "$config_path" = "$config_sha.json" || "$config_path" = "blobs/sha256/$config_sha" ]] || fail 'image config hash mismatch'
jq -e --arg revision "$source_commit" '.os == "linux" and .architecture == "amd64" and .config.Labels["org.opencontainers.image.revision"] == $revision' "$work/image-config.json" >/dev/null || fail 'image platform/revision mismatch'
if grep -qx repositories "$work/archive-members.txt"; then
  tar -xOf "$work/image.tar" repositories > "$work/repositories.json"
  jq -e --arg tag "jenkins-$source_commit" 'keys == ["mailshade/webhook"] and (."mailshade/webhook" | keys) == [$tag]' "$work/repositories.json" >/dev/null || fail 'archive contains foreign legacy tags'
fi
image_id="sha256:$config_sha"
manifest_digest=
# Docker's containerd image store adds an index alongside manifest.json. Accept
# its single image only when BOTH representations bind the same tag/config/layers.
# No recursive index, multi-image importer or archive conversion is implemented.
if grep -qx index.json "$work/archive-members.txt"; then
  tar -xOf "$work/image.tar" index.json > "$work/index.json"
  jq -e --arg tag "$image_tag" --arg ref "jenkins-$source_commit" \
    '.schemaVersion == 2 and (.manifests | length) == 1 and
     (.manifests[0].mediaType == "application/vnd.docker.distribution.manifest.v2+json" or .manifests[0].mediaType == "application/vnd.oci.image.manifest.v1+json") and
     (.manifests[0].annotations["io.containerd.image.name"] == $tag or .manifests[0].annotations["io.containerd.image.name"] == ("docker.io/" + $tag)) and
     .manifests[0].annotations["org.opencontainers.image.ref.name"] == $ref' "$work/index.json" >/dev/null || fail 'Docker index contains an unexpected image/reference'
  manifest_digest=$(jq -r '.manifests[0].digest' "$work/index.json")
  [[ "$manifest_digest" =~ ^sha256:[0-9a-f]{64}$ ]] || fail 'invalid Docker manifest digest'
  tar -xOf "$work/image.tar" "blobs/sha256/${manifest_digest#sha256:}" > "$work/image-manifest.json"
  [[ "sha256:$(hash_file "$work/image-manifest.json")" = "$manifest_digest" ]] || fail 'Docker manifest digest mismatch'
  jq -e --arg config "$image_id" --slurpfile saved "$work/manifest.json" \
    '.schemaVersion == 2 and .config.digest == $config and
     ([.layers[].digest | sub("^sha256:"; "blobs/sha256/")] == $saved[0][0].Layers)' "$work/image-manifest.json" >/dev/null || fail 'Docker manifest disagrees with saved image'
fi

inspect_runtime() {
  timeout --signal=TERM --kill-after=5s 15s docker container inspect --format \
    '{{.Image}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "com.docker.compose.project.working_dir"}}' mailshade-webhook
}
read -r previous_image previous_state previous_health previous_project previous_service previous_dir <<< "$(inspect_runtime)"
[[ "$previous_image" =~ ^sha256:[0-9a-f]{64}$ && "$previous_state" = running && "$previous_health" = healthy && "$previous_project" = mailshade && "$previous_service" = mailshade-webhook && "$previous_dir" = "$deploy_dir" ]] || fail 'healthy exact Mailshade predecessor required'
mount=$(timeout --signal=TERM --kill-after=5s 15s docker container inspect --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Type}} {{.Source}} {{.RW}}{{end}}{{end}}' mailshade-webhook)
[[ "$mount" = "bind $deploy_dir/data true" ]] || fail 'unexpected own data attachment'
timeout --signal=TERM --kill-after=5s 15s docker container inspect --format '{{json (index .NetworkSettings.Ports "3001/tcp")}}' mailshade-webhook | jq -e '. == [{"HostIp":"127.0.0.1","HostPort":"3010"}]' >/dev/null || fail 'unexpected own port binding'
timeout --signal=TERM --kill-after=5s 15s docker image inspect "$previous_image" --format '{{.Id}}' > "$work/predecessor.image"
[[ "$(< "$work/predecessor.image")" = "$previous_image" ]] || fail 'predecessor image unavailable for rollback'

cp docker-compose.deploy.yml "$work/compose.yml"
candidate_env=''
predecessor_env=''
if [[ -f "$work/billing.env" ]]; then
  # Standard Compose env_file layering keeps the host Polar env untouched.
  # Capture only the predecessor's Lemon settings for the existing rollback.
  timeout --signal=TERM --kill-after=5s 15s docker container inspect \
    --format '{{json .Config.Env}}' mailshade-webhook > "$work/runtime-env.json"
  python3 - "$work" <<'PY'
import json
from pathlib import Path
import re
import sys

work = Path(sys.argv[1])
keys = {'LEMON_API_KEY', 'LEMON_STORE_ID', 'LEMON_WEBHOOK_SECRET',
        'LEMON_TEST_MODE', 'LEMON_CHECKOUT_ENABLED'}
keys.update(f'LEMON_{plan}_{kind}_ID' for plan in ('MONTHLY', 'ANNUAL', 'LIFETIME', 'FOUNDERS')
            for kind in ('PRODUCT', 'VARIANT'))
try:
    settings = {}
    for line in (work / 'billing.env').read_text(encoding='ascii').splitlines():
        key, separator, value = line.partition('=')
        if not separator or key not in keys or key in settings or not re.fullmatch(r'[A-Za-z0-9._-]+', value):
            raise ValueError('invalid or duplicate Lemon setting')
        settings[key] = value
    if set(settings) != keys or settings['LEMON_STORE_ID'] != '493219':
        raise ValueError('complete Mailshade-only Lemon configuration required')
    if settings['LEMON_TEST_MODE'] != 'false' or settings['LEMON_CHECKOUT_ENABLED'] != 'true':
        raise ValueError('live checkout configuration required')
    if not 100 <= len(settings['LEMON_API_KEY']) <= 8192 or not re.fullmatch(r'[0-9a-f]{40}', settings['LEMON_WEBHOOK_SECRET']):
        raise ValueError('invalid Lemon credentials')
    if any(not re.fullmatch(r'[1-9][0-9]*', value) for key, value in settings.items() if key.endswith('_ID')):
        raise ValueError('invalid Lemon catalog ID')
    previous = []
    runtime = json.loads((work / 'runtime-env.json').read_text())
    if not isinstance(runtime, list) or not all(isinstance(line, str) for line in runtime):
        raise ValueError('invalid predecessor environment')
    for line in runtime:
        key, separator, value = line.partition('=')
        if key not in keys:
            continue
        if not separator or not re.fullmatch(r'[A-Za-z0-9._-]*', value):
            raise ValueError('invalid predecessor Lemon setting')
        previous.append(line)
    (work / 'predecessor-billing.env').write_text('\n'.join(previous) + ('\n' if previous else ''), encoding='ascii')
except (OSError, ValueError, UnicodeError) as error:
    print(f'mailshade-webhook: {error}', file=sys.stderr)
    sys.exit(1)
finally:
    (work / 'runtime-env.json').unlink(missing_ok=True)
PY
  chmod 0600 "$work/billing.env" "$work/predecessor-billing.env"
  candidate_env="$work/billing.env"
  [[ ! -s "$work/predecessor-billing.env" ]] || predecessor_env="$work/predecessor-billing.env"
fi
write_override() {
  printf 'services:\n  mailshade-webhook:\n    image: %s\n    mem_limit: 256m\n    memswap_limit: 384m\n' "$1" > "$2"
  [[ -z ${3:-} ]] || printf '    env_file:\n      - "%s"\n' "$3" >> "$2"
}
write_override "$image_id" "$work/candidate.yml" "$candidate_env"
write_override "$previous_image" "$work/predecessor.yml" "$predecessor_env"
compose_up() {
  timeout --signal=TERM --kill-after=10s 120s docker compose --project-directory "$deploy_dir" \
    -p mailshade -f "$work/compose.yml" -f "$1" \
    up --no-deps --no-build --pull never --wait --wait-timeout 60 --timeout 20 mailshade-webhook
}
ready() {
  local actual state health project service cwd
  read -r actual state health project service cwd <<< "$(inspect_runtime)"
  [[ "$actual" = "$1" && "$state" = running && "$health" = healthy && "$project" = mailshade && "$service" = mailshade-webhook && "$cwd" = "$deploy_dir" ]] || return 1
  curl --fail --silent --show-error --connect-timeout 3 --max-time 10 http://127.0.0.1:3010/healthz | jq -e '.status == "ok"' >/dev/null || return 1
  # Existing provider-free endpoint reads the persisted ledger; no billing POST.
  curl --fail --silent --show-error --connect-timeout 3 --max-time 10 http://127.0.0.1:3010/polar/founder-quota | jq -e '[.used, .limit, .remaining] | all(type == "number" and . >= 0)' >/dev/null
}
ready "$previous_image" || fail 'predecessor readiness failed; no replacement attempted'

replace_started=0
source_publication_started=0
nginx_changed=0
publish_billing_routes() {
  local source="$command_dir/../../infra/nginx/auth.mailshade.org.conf"
  [[ -f "$source" && ! -L "$source" && -f "$MAILSHADE_AUTH_NGINX" && ! -L "$MAILSHADE_AUTH_NGINX" ]] || fail 'regular own auth vhost required'
  cmp -s "$source" "$MAILSHADE_AUTH_NGINX" && return 0
  cp -p "$MAILSHADE_AUTH_NGINX" "$work/predecessor-auth-nginx.conf"
  nginx_changed=1
  # Copy into the existing file to preserve its project owner and mode.
  cat "$source" > "$MAILSHADE_AUTH_NGINX"
  timeout --signal=TERM --kill-after=5s 15s nginx -t
  timeout --signal=TERM --kill-after=5s 15s nginx -s reload
  nginx_changed=0
  printf 'mailshade-webhook: billing-routes=installed\n'
}
finish() {
  local result=$?
  trap - EXIT
  # Finish the already-bounded rollback on repeated termination signals. The
  # launcher's outer deadline must leave room for this cleanup window.
  trap '' INT TERM
  cleanup_payload
  if [[ $nginx_changed == 1 ]]; then
    if ! cp -p "$work/predecessor-auth-nginx.conf" "$MAILSHADE_AUTH_NGINX" ||
      ! timeout --signal=TERM --kill-after=5s 15s nginx -t ||
      ! timeout --signal=TERM --kill-after=5s 15s nginx -s reload; then
      printf 'mailshade-webhook: result=recovery-required own auth vhost restore failed evidence_dir=%s\n' "$work" >&2
      exit 71
    fi
    printf 'mailshade-webhook: own auth vhost restored after failed routing change\n' >&2
  fi
  if [[ $result == 0 ]]; then
    return
  fi
  if [[ $source_publication_started == 1 ]]; then
    if [[ -n ${source_install_temp:-} ]]; then rm -f -- "$source_install_temp" || true; fi
    printf 'mailshade-webhook: result=source-publication-failed healthy_image=%s evidence_dir=%s; source files may be partially installed; image retained, no automatic rollback or resubmission\n' "$loaded" "$work" >&2
    exit 72
  fi
  if [[ $replace_started == 0 ]]; then
    rm -f -- "$work/billing.env" "$work/predecessor-billing.env"
    printf 'mailshade-webhook: result=failed-before-replace evidence_dir=%s\n' "$work" >&2
    exit "$result"
  fi
  printf 'mailshade-webhook: replacement failed; restoring predecessor=%s\n' "$previous_image" >&2
  if compose_up "$work/predecessor.yml" && ready "$previous_image"; then
    rm -f -- "$work/billing.env"
    printf 'mailshade-webhook: result=failed-rolled-back predecessor=%s evidence_dir=%s\n' "$previous_image" "$work" >&2
    exit 70
  fi
  printf 'mailshade-webhook: result=recovery-required evidence_dir=%s; inspect own Jenkins log before any new launch\n' "$work" >&2
  exit 71
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf 'mailshade-webhook: stage=load source=%s artifact=%s image=%s\n' "$source_commit" "$artifact_sha" "$image_id"
timeout --signal=TERM --kill-after=10s 180s docker image load --input "$work/image.tar"
loaded=$(timeout --signal=TERM --kill-after=5s 15s docker image inspect "$image_tag" --format '{{.Id}}')
[[ "$loaded" = "$image_id" || ( -n "$manifest_digest" && "$loaded" = "$manifest_digest" ) ]] || fail 'loaded image differs from the verified archive digests'
# Classic stores use the config ID; containerd stores can expose the manifest
# ID. Both allowed digests above refer to the same verified archive/config.
write_override "$loaded" "$work/candidate.yml" "$candidate_env"
printf 'mailshade-webhook: stage=replace predecessor=%s\n' "$previous_image"
replace_started=1
compose_up "$work/candidate.yml"
ready "$loaded" || fail 'candidate readiness/image check failed'
if [[ $source_publication == 1 ]]; then
  # Image replacement has been accepted. A later static-file/public-readback
  # failure is reported separately and must not roll this healthy image back.
  source_publication_started=1
  [[ -z "$candidate_env" ]] || publish_billing_routes
  publish_source_publication "$work"
fi
printf 'mailshade-webhook: result=success source=%s artifact=%s image=%s config=%s predecessor=%s evidence_dir=%s\n' "$source_commit" "$artifact_sha" "$loaded" "$image_id" "$previous_image" "$work"
