# Deploying mailshade — VPS + nginx + apps/webhook/

## Extension-only corresponding source — 1.2.5

The multilingual extension release does not change the billing service.
Reuse the existing own Jenkins job and its fixed command, existing bounded
source-file parser, immutable-version conflict check, atomic file installs and
five-file HTTPS readback. A `source-only` artifact contains the five source
files plus exact scope/source-commit markers, never an image, billing secret or
homepage/legal file. This is a small branch in the existing command before
Docker access, not a new deployment mechanism. The mature stock Jenkins and
standard-library choices above remain applicable. Publish corresponding source
from the same committed extension revision; COMMAND_COMMIT is recorded separately.
Local verification: 104 contract tests pass, one historical 1.2.3 artifact test
is skipped because that optional local artifact is absent; zero failures.
Shell syntax and diff whitespace checks pass.

Published 2026-10-28 through own Jenkins build #8: SUCCESS.
SOURCE_COMMIT: `9d621f3a7874e5660c9b6cc59f9ba0d76f2aafd0`.
COMMAND_COMMIT: `9b6b3e193c4b46b6258b184ed0550e740e98a42e`.
Artifact SHA-256: `8cdfa2711228da59b2d96c0fed1b68bcd13decc3ac9981ae5526c8b7a011311f`.
Versioned source SHA-256: `5c29cc35e8058cd984ad9a46e15dbe36d667fd4d32e214d937fb2bcbf29d8d65`.
Independent public HTTPS comparisons passed for all five source files; the
homepage/privacy/terms/refund hashes remained unchanged. Canonical auth
`/healthz` returns HTTP 200 and `status: ok` (the first probe mistakenly used
the nonexistent `/health` path and returned 404). No billing or webhook release
was performed. Selected artifact, predecessor source, Jenkins console and HTTP
result are retained in ~/Downloads with the mailshade-source-20261027 names.
The new extension ZIP is a separate CWS draft; source publication does not mean
that Chrome users have received 1.2.5.

## Static SEO publication through the existing Jenkins job — 2026-10-27

Use the existing own Jenkins job, unchanged common executor/lock and fixed
entrypoint. The ordinary artifact/digest/SOURCE_COMMIT/COMMAND_COMMIT inputs
remain separate. A tar with `deployment-scope.txt = seo-only\n`,
`source-commit.txt` and only the fixed SEO namespaces takes the static branch
before billing, Docker, database or nginx operations. No homepage/legal/source
archive replacement or deletion is included. Assets are installed before HTML;
each file uses atomic replacement, and an ordinary write failure restores the
selected predecessors. Keep the previous accepted local artifact for recovery.

Mature solution checked before implementation: stock
[Jenkins Remote API](https://www.jenkins.io/doc/book/using/remote-access-api/)
already supplies serialization and artifact delivery; Python's standard
[tarfile](https://docs.python.org/3/library/tarfile.html) and atomic file replacement
cover the finite local operation. Do not add Ansible, a deploy adapter, another
job or a queue. Whole-site rsync was not reused because these sites have split
ownership and it could replace unrelated newer billing/homepage files.
Read-only legacy SSH was unavailable on this workstation; that does not block
the authorized Jenkins path or independent public HTTP/browser checks.

The older direct SSH/Docker-group procedures below are historical, not a
fallback for this release.

Published 2026-10-27 through own Jenkins build #7: SUCCESS.
SOURCE_COMMIT = COMMAND_COMMIT: `6a3ef6c6eab5480418f31d1668de336f13b9d6ac`.
Artifact SHA-256: `082a009877b3968d648705c7fa45f9eefa2d23413772aef422ff1b7dbe517543`.
Independent HTTPS readback: 288/288 artifact files match exactly; the homepage
and legal pages (4 protected files) are byte-identical to the pre-release
snapshot. The existing auth health endpoint remains healthy. The SEO branch
did not enter Docker, billing, database or nginx mutation paths. This is static
publication proof, not a new payment end-to-end test or extension release.
Accepted artifact, selected Jenkins console and previous public-byte snapshot
are retained locally in ~/Downloads with the project-seo-20261027 names.

`scripts/deploy.sh` is the canonical one-command deploy for mailshade.
It ships the static landing (`site/`), the Polar webhook handler
(`apps/webhook/`), and the nginx vhosts (`infra/nginx/`) to the
project-scoped VPS slot described in
[`.dev-profile/playbooks/vps-deploy.md`](../.dev-profile/playbooks/vps-deploy.md).

This doc covers prerequisites, the first-deploy bootstrap (which
needs a one-shot certbot run that subsequent deploys do not), the
production smoke test, and the rollback procedure.

---

## Prerequisites

1. **VPS slot provisioned per the playbook.** Run
   `.dev-profile/playbooks/vps-deploy.md §1-§3` once per server. After
   that the workspace has:
   - a Linux user `mailshade` owning `/opt/mailshade/` and
     `/etc/nginx/mailshade/`,
   - a project-scoped sudoers entry (`nginx -t` / `nginx -s reload` /
     `certbot-mailshade` — and nothing else),
   - `/usr/local/bin/certbot-mailshade` with `-d mailshade.org -d
www.mailshade.org -d auth.mailshade.org` baked in.
2. **Local SSH key.** `~/.ssh/autodev_mailshade_rsa` (mode 0600). The
   public half is in the VPS user's `authorized_keys`.
3. **`.env.local`** at the repo root, with at minimum:

   ```bash
   VPS_HOST=server1.koviapps.com
   VPS_IP=159.198.66.186
   VPS_USER=mailshade
   VPS_DEPLOY_KEY=~/.ssh/autodev_mailshade_rsa
   VPS_DEPLOY_PATH=/opt/mailshade
   VPS_CONTAINER_PREFIX=mailshade_

   # required by apps/webhook/.env.production (deploy.sh aborts otherwise)
   POLAR_WEBHOOK_SECRET=whsec_...
   POLAR_PRODUCT_FOUNDERS_ID=...
   ```

   `.env.example` is the committed template; copy and fill in.

4. **Docker** on the dev machine — `scripts/deploy.sh` builds the
   webhook image locally for `linux/amd64` and ships it via
   `docker save | gzip`. macOS/arm hosts: Docker Desktop handles the
   cross-build via buildx out of the box.
5. **DNS already pointing to the VPS** for `mailshade.org`,
   `www.mailshade.org`, `auth.mailshade.org`. The certbot wrapper
   refuses to issue without HTTP-01 reachability.

---

## First deploy (TLS bootstrap)

There is a chicken-and-egg in the repo's `infra/nginx/auth.mailshade.org.conf`:
the committed file references
`/etc/letsencrypt/live/mailshade.org/fullchain.pem`, which doesn't
exist before certbot's first run. If you `scripts/deploy.sh` on a
fresh VPS slot, the remote `nginx -t` step will fail with
`BIO_new_file() ... cannot load certificate`.

To bootstrap once per slot:

1. **Drop a temporary HTTP-only auth vhost on the VPS** (the certbot
   `--nginx` plugin needs an existing vhost to attach the cert to):
   ```bash
   ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@<VPS_IP> \
     "cat > /etc/nginx/mailshade/auth.mailshade.org.conf" <<'NGINX'
   server {
       listen 80;
       listen [::]:80;
       server_name auth.mailshade.org;
       location ^~ /.well-known/acme-challenge/ { try_files $uri =404; }
       location / { return 200 "auth.mailshade.org provisioning\n"; }
   }
   NGINX
   ```
2. **Issue the cert** (idempotent — `--keep-until-expiring` means it
   only renews when the cert is within 30 days of expiry):
   ```bash
   ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@<VPS_IP> \
     'sudo /usr/local/bin/certbot-mailshade'
   ```
3. **Run the real deploy**:
   ```bash
   bash scripts/deploy.sh
   ```
   This overwrites the bootstrap stub with the committed
   `auth.mailshade.org.conf` (which is already TLS-ready), runs
   `nginx -t`, reloads, brings up the webhook container, and waits
   for `healthy`.

After step 3, every subsequent `bash scripts/deploy.sh` is a single
command — no certbot dance.

---

## What `scripts/deploy.sh` does

```
$ bash scripts/deploy.sh --dry-run
==> [dry-run] stages:
    1.  rsync site/ apps/webhook/ infra/ → mailshade@<VPS>:/opt/mailshade/
    1b. docker build (linux/amd64) → docker save → rsync tarball
    2.  ship apps/webhook/.env.production (mode 600) via ssh+cat
    3.  remote: docker load < mailshade-webhook.tar.gz
    4.  remote: install nginx vhosts → /etc/nginx/mailshade/, nginx -t + reload
    5.  remote: docker compose up -d --no-build (apps/webhook/, project 'mailshade')
    6.  remote: poll for 'healthy' (≤60s)
```

A few non-obvious details:

- **Image build.** `scripts/deploy/Dockerfile.webhook` pins
  `pnpm@10.16.1` to dodge pnpm 11's
  `ERR_PNPM_IGNORED_BUILDS` error on `esbuild`'s install scripts. Until
  `apps/webhook/package.json` grows a `pnpm.onlyBuiltDependencies`
  entry (the proper upstream fix), the canonical `apps/webhook/Dockerfile`
  is broken under pnpm 11. The deploy-time alternate Dockerfile keeps
  the pipeline green.
- **Host port 3010, not 3001.** Other tenants on the shared VPS already
  bind `127.0.0.1:3001`. `scripts/deploy/webhook-compose.yml` is a
  parallel compose file that re-maps the host port to 3010; the
  container still listens on 3001 internally. nginx proxies to 3010 to
  match. `apps/webhook/docker-compose.yml` (which uses 3001) is left
  alone so local `pnpm dev` keeps working.
- **`HOST=0.0.0.0` in `.env.production`.** The Hono process defaults
  to binding `127.0.0.1` inside the container, which would make
  Docker's host port mapping unreachable. The generated production
  env overrides it to `0.0.0.0` (still loopback-only on the host
  because the compose binds `127.0.0.1:3010`, never `0.0.0.0:3010`).
- **Bind-mount ownership.** The image runs as `node` (uid 1000), but
  the host `data/` directory is owned by the VPS user. Without
  `sudo chown` (the project sudoers won't grant it) the container
  can't write the founder ledger. deploy.sh runs a throwaway
  `--user 0` `node:22-alpine` container to chown the mount through
  Docker's root daemon — see the playbook §9 gotchas section.
- **Selective nginx sync.** `auth.mailshade.org.conf` ships every
  deploy (it's the file we're editing in this codebase).
  `mailshade.org.conf` is not blanket-copied because certbot edits it
  in-place to add the :443 block, and copying the repo's HTTP-only
  file would clobber TLS. Deploys do sync the managed CSP header block
  from `infra/nginx/mailshade.org.conf` into the live certbot-managed
  file, preserving the TLS server block.

The dry-run prints every shell command without executing anything;
use it whenever you're about to ship from a new machine.

---

## Production smoke test

Three quick checks against the deployed surface:

```bash
# 1. nginx + container alive
curl -sS https://auth.mailshade.org/healthz
# → {"status":"ok"}

# 2. founder counter readable
curl -sS https://auth.mailshade.org/polar/founder-quota
# → {"used":N,"limit":1000,"remaining":...}

# 3. signed webhook round-trip — generates a unique orderId, sends
#    order.created (+1), then refund.created (-1 via order_id, no
#    product_id). Net-zero against the founder ledger.
bash scripts/test-webhook-fixture.sh
# → PASS — https://auth.mailshade.org/polar/webhook responded 200 ...
```

`test-webhook-fixture.sh` reads `POLAR_WEBHOOK_SECRET` and
`POLAR_PRODUCT_FOUNDERS_ID` from `.env.local`. Override the target
with `WEBHOOK_URL=...` if you need to point at a staging
auth-mailshade-org variant.

---

## Post-deploy smoke (Week-4 DoD runner)

`scripts/post-deploy-smoke.sh` is the canonical re-runnable wrapper
around the three smoke checks above plus every other Week-4 DoD
endpoint. It is what CI calls after `scripts/deploy.sh` exits 0, and
what the launch-readiness checklist (`docs/launch-readiness.md` §6)
points humans at.

```bash
bash scripts/post-deploy-smoke.sh
# → 11 pass / 0 fail / 0 skip
```

What it asserts, in order:

1. `https://mailshade.org/` returns 200.
2. `https://mailshade.org/{privacy,terms,refund}` each return 200
   after `-L` (the URLs without trailing slash are 301→200, which is
   what every browser does).
3. `https://auth.mailshade.org/healthz` returns 200 with
   `{"status":"ok"}`.
4. `https://auth.mailshade.org/polar/founder-quota` returns 200 with
   integer `used`, `limit`, `remaining` fields.
5. A signed Polar fixture round-trip via `scripts/test-webhook-fixture.sh`
   (order.created → refund.created, net-zero ledger delta).
6. The remote container `mailshade-webhook` reports
   `Up … (healthy)` via SSH + `docker ps`.
7. Lighthouse against the live `https://mailshade.org/` (currently
   a tagged `SKIP` until `scripts/check-lighthouse.mjs` grows a
   `--url` flag — tracked under `BLOCKERS.md` → `## phase1-w4`).

Flags:

- `--skip-webhook` — read-only run (no Polar POST, no SSH). Useful
  from a CI machine without the deploy key.
- `--skip-lighthouse` — explicit skip of the live Lighthouse step.

Exit codes: 0 only if every non-skipped step passes. Non-zero is
treated by CI as a launch blocker.

The script reads `.env.local` for `VPS_*` + `POLAR_*` +
`MAILSHADE_AUTH_DOMAIN` and refuses to invoke `test-webhook-fixture.sh`
if those creds are absent (it logs SKIP in that case, not FAIL).

---

## Troubleshooting

### `nginx -t` fails with "cannot load certificate"

You're on a fresh VPS slot and certbot hasn't run yet. See "First
deploy" above.

### `nginx -t` fails with another syntax error

```bash
ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@<VPS_IP> \
  'cat /etc/nginx/mailshade/auth.mailshade.org.conf | head -120'
```

Compare against the committed `infra/nginx/auth.mailshade.org.conf`.
A common cause is a leftover certbot edit from before deploy.sh
became authoritative — re-rsync of the committed file should fix it.

### Container won't become `healthy` in 60s

```bash
ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@<VPS_IP> \
  'cd /opt/mailshade/apps/webhook && \
   docker compose -p mailshade -f docker-compose.deploy.yml logs --tail=80'
```

Common failures:

- `EACCES /app/data/founder-counter.json` — the chown step didn't
  run; `mkdir -p data && docker run --rm --user 0:0 -v "$PWD/data:/data"
node:22-alpine chown -R 1000:1000 /data` then restart the container.
- `POLAR_WEBHOOK_SECRET is required` — `.env.production` didn't ship.
  Confirm `cat apps/webhook/.env.production` on the VPS; re-run
  `bash scripts/deploy.sh`.
- `Bind for 127.0.0.1:3010 failed: port is already allocated` — pick
  a different host port in `scripts/deploy/webhook-compose.yml` (and
  update `infra/nginx/auth.mailshade.org.conf` to match).

### 502 Bad Gateway behind nginx but `docker ps` shows healthy

The Hono process is bound to the container's 127.0.0.1 — Docker's
port forwarding can't reach it. Confirm `.env.production` contains
`HOST=0.0.0.0`. Re-run `bash scripts/deploy.sh` to regenerate.

### Cert renewal

`certbot.timer` runs system-wide twice a day and auto-renews every
cert in `/etc/letsencrypt/live/`, regardless of which project's
wrapper issued it. To force a renewal:

```bash
ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@<VPS_IP> \
  'sudo /usr/local/bin/certbot-mailshade'
```

The wrapper is `--keep-until-expiring` so this is safe to call any
number of times.

---

## Rollback

The deploy is image-based, so rollback = `docker tag` an older image
back to `:latest` and re-up:

```bash
ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@<VPS_IP> bash <<'REMOTE'
set -euo pipefail
docker image ls mailshade/webhook --format '{{.Repository}}:{{.Tag}}  {{.CreatedAt}}'
# pick a known-good tag from the output, e.g. mailshade/webhook:<sha>
docker tag mailshade/webhook:<sha> mailshade/webhook:latest
cd /opt/mailshade/apps/webhook
docker compose -p mailshade -f docker-compose.deploy.yml up -d --no-build --force-recreate
docker ps --filter name=mailshade-webhook
REMOTE
```

If the only image is `:latest` (because every deploy overwrites it),
roll back the _codebase_ — `git checkout <good-sha> -- apps/webhook/
infra/nginx/ scripts/`, then `bash scripts/deploy.sh`.

To stop the webhook entirely without removing artifacts:

```bash
ssh -i ~/.ssh/autodev_mailshade_rsa mailshade@<VPS_IP> \
  'cd /opt/mailshade/apps/webhook && \
   docker compose -p mailshade -f docker-compose.deploy.yml down'
```

`data/founder-counter.json` survives a `down` — it's a host bind
mount. To wipe it (do NOT do this in production), `rm -rf
/opt/mailshade/apps/webhook/data/` via a `--user 0` container per
the "Bind-mount ownership" note above.

---

## Where things live

| Path                                                    | What                                               |
| ------------------------------------------------------- | -------------------------------------------------- |
| `scripts/deploy.sh`                                     | the deploy entrypoint                              |
| `scripts/deploy/Dockerfile.webhook`                     | deploy-time pnpm@10-pinned image                   |
| `scripts/deploy/webhook-compose.yml`                    | deploy-time compose (host port 3010)               |
| `scripts/test-webhook-fixture.sh`                       | signed-fixture smoke test                          |
| `infra/nginx/auth.mailshade.org.conf`                   | the vhost (TLS + webhook, billing, quota routes)   |
| `infra/nginx/mailshade.org.conf`                        | static landing vhost (managed by an earlier phase) |
| `apps/webhook/`                                         | the Polar webhook receiver (Hono + node)           |
| `apps/webhook/docker-compose.yml`                       | local-dev compose (host port 3001)                 |
| `/opt/mailshade/apps/webhook/data/founder-counter.json` | the production founder ledger (on the VPS)         |
| `/etc/nginx/mailshade/auth.mailshade.org.conf`          | the deployed vhost (on the VPS)                    |
| `/etc/letsencrypt/live/mailshade.org/`                  | shared cert covering all three mailshade hosts     |
| `.dev-profile/playbooks/vps-deploy.md`                  | cross-project provisioning playbook                |
