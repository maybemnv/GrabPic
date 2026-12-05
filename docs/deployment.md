# Deployment: Render recovery boundary (2026-11-28)

Render replaces the unavailable OCI processor. The OCI runbook below is historical
and must not be followed as the current provisioning path. Cloudflare Pages,
Worker/Queues, private R2 and Convex remain unchanged in architecture; their live
activation is unverified. See [production audit](audits/2026-11-27-production-readiness.md).

The staging Blueprint uses Render's free plan. It has no persistent disk: SQLite job
state is lost on restart, redeploy, or idle spin-down, and idle spin-up can take about
a minute. Use it only for disposable build checks; do not route real processing through
it. For a pilot, move to a paid plan with a persistent disk. Keep one instance and one
Uvicorn process. Set existing PROCESSOR_TOKEN, PROCESSOR_CALLBACK_TOKEN,
WORKER_CALLBACK_URL, R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY
securely. Never give the processor Convex credentials.

## Render setup status (2026-11-29)

The local-only `.env.render.prod` import file contains existing R2 settings and
shared processor tokens copied from the root `.env` at Manav's request. There are
no remaining placeholders. The callback uses the Worker host provided by Manav
(`https://grabpic-api.manavkauahal99.workers.dev/internal/processor/results`);
its live route and callback token were verified with curl as recorded below. The
previously generated processor tokens in this file were replaced with the existing
shared values. This file is git-ignored, has permissions 600, and must not be committed.
Credentials appeared in earlier inspection output; rotation remains recommended.
No Render service has been deployed or verified yet. The repository Blueprint defines
`grabpic-processor-staging` on the free plan; its ephemeral SQLite makes it unsuitable
for end-to-end job acceptance.
In the dashboard, import the file under the service's Environment settings. If creating
the service manually, choose a Web Service; the processor exposes HTTP health and API
routes. The Render CLI is not installed in this workspace.

### Docker setup (2026-11-29)

OrbStack was launched and its Docker daemon responded successfully (29.8.2).
The Docker build installs dependencies with pinned `uv` 0.13.10 via its system
pip-compatible interface, preserving the explicit CPU PyTorch index and package pins.
This requirements-based install does not consume `uv.lock`.
The Dockerfile now downloads pinned FaceNet weights before copying application code,
so code-only changes can reuse the model layer. Runtime remains one Uvicorn process
on port 8000, running as the `grabpic` user.
Local `docker build --platform linux/amd64 -t grabpic-processor:render ml` passed,
including CPU dependency installation and the pinned vggface2 model download.
An offline container check as the image's non-root user confirmed torch 2.2.2+cpu,
NumPy 1.26.4 and cached FaceNet model loading with networking disabled.
Build log: `/private/tmp/grabpic-render-uv-build.log`. No service runtime, real inference
or Render deployment was tested in this check.

For a manually configured Render Web Service, select Docker, branch `master`, root
directory `ml`, Dockerfile `./Dockerfile`, and leave Docker Command unset to use the
image CMD. Set health check `/ready` and one instance. The free plan has no persistent
disk at `/var/lib/grabpic`. Secrets were added in Render according to Manav; their actual
Render configuration has not been inspected. Local Docker changes must reach the
selected Git branch before a repository-based Render build includes them.

### Cloudflare Pages build note (2026-11-30)

The Pages deployment log confirms the Next.js build succeeded, then Pages failed
because the dashboard pointed to output directory `out` at the repository root.
The root `wrangler.toml` now sets `pages_build_output_dir` to `apps/web/out`, overriding
that dashboard value on the next Git build. It preserves the existing Pages
compatibility date. Keep the root directory at the repository root so the root
`functions/` invite handler is included. The build command remains
`pnpm install --frozen-lockfile && pnpm --filter @grabpic/web build`.

Wrangler also controls build environment variables once this file is present.
Its `vars` preserve the existing preview and production `NEXT_PUBLIC_API_URL`
(`https://grabpic-api.manavkauahal99.workers.dev`) and `NODE_VERSION` (`22`);
omitting them causes the web build to fail before export.

### Live Worker and Convex checks (2026-11-29)

- Worker `https://grabpic-api.manavkauahal99.workers.dev/health`: HTTP 200,
  `status: ok`.
- Worker `/health/processing`: HTTP 200, `database: connected`. This checks
  authenticated Convex access, not processor readiness.
- Configured production Convex URL `https://rare-mole-267.convex.cloud`:
  authenticated `system:health` query returned HTTP 200, `success`, `status: ok`.
  This does not establish deployment of the latest schema/functions.
- Callback `/internal/processor/results`: curl POST with an empty JSON object
  returned 401 without a token and 400 `VALIDATION_ERROR` with the token from
  `.env.render.prod`, confirming route reachability and token agreement without
  submitting results or modifying event data. Python urllib probes returned 403;
  successful curl probes do not establish connectivity from Render.

No Worker/Convex deployment or provider setting was changed by these checks.
Processing, queue delivery, cron, inference and connectivity from Render remain
unverified.

Use /health for liveness and /ready for loaded-model readiness. A ready response
is not proof of inference quality. Verify authenticated /process, /cancel and /embed,
a disposable full event, callbacks, restart recovery, disk persistence, peak RSS and
warm/cold selfie-to-gallery p95 before routing attendees. Preserve vggface2 weights.
Set Worker processor endpoint URLs and trusted web origin consistently; verify CORS,
Pages invites, actual queue retention/delivery and scheduled deletion. Keep queues
paused until a working processor and cancellation path are established.

Rollback: stop new submissions, retain SQLite/disk and Convex job state, restore the
last tested processor image/endpoint, then reconcile pending jobs. OCI is unavailable
and is not a rollback target. Never restore an older SQLite snapshot into live
processing without reconciling cancellation tombstones and accepted jobs.

## Deploying the stacked durable recovery change

1. Review and integrate the parent hardening PR before its recovery child. Back up the processor database through the existing private operational process before upgrading; do not put it in Git.
2. Deploy the additive Convex schema/functions first: `processingJobs.deliveredAt`, its delivery/status/time index, and the singleton `cleanupScans` table with the new service-authenticated outbox and orphan functions. Wait for indexes to be ready. Older Worker code ignores these additions.
3. Deploy the processor with terminal payload compaction. It migrates the original SQLite schema, compacts up to 100 terminal payloads older than 24h at startup/every 60s, and preserves compact replay guards indefinitely. Confirm disk write permissions, restart recovery, and database size/free-page reuse. Never TTL-delete cancellation guards with this protocol.
4. Deploy the Worker and verify hourly `0 * * * *` cron activation. The cron independently replays undelivered jobs, expires events, and reconciles orphan R2 objects. Existing queue retention settings need no paid increase for correctness; verify actual plan limits and delivery state anyway. Recovery depends on Convex, cron and queue eventually being available.
5. Against disposable staging resources, simulate a lost/expired queue message with no DLQ, an accepted processor response lost before DB acknowledgement, a callback arriving before enqueue acknowledgement, duplicate delivery, retry, and deletion. Confirm one logical job/attempt and correct cancellation.
6. Obtain a signed PUT, delete its event, then perform the late PUT. Verify a subsequent complete orphan scan removes it and preserves a live event's unconfirmed upload. The scanner handles 100 objects per hourly run, wraps its durable cursor, and retains the cursor on failure. Measure a complete bucket cycle at expected volume: do not approve privacy retention based on the page limit alone. Increase scan capacity or change cleanup scheduling if that cycle exceeds the approved deletion SLA.
7. Verify the original 30-day event expiry promise, processor memory, actual inference and warm/cold p95. Keep the pilot blocked until the evidence is recorded.

Local verification for this update: frozen install, type checks, static build, Worker dry run and Pages Functions compilation passed; Vitest 124 passed/16 infrastructure tests skipped; Python unit suite 30 passed and compileall passed. Python tests ran with `uv run --python 3.11 --with numpy==1.26.4 --with scikit-learn==1.5.2 --with fastapi==0.115.12 --with pillow==10.2.0 python -m unittest ml/test_processor.py ml/test_server.py`, without real inference dependencies.

Rollback must preserve the additive Convex fields and compacted SQLite rows. Do not roll back to the old processor after payload compaction: it cannot interpret digest-only replay guards and may reject valid retries. Restore or forward-fix a compatible tested processor while retaining newer cancellation state; restoring an older snapshot can lose tombstones. An older Worker can read the additive schema but loses reconciliation, so this is a paused-submissions recovery state, not an acceptable long-term deployment.

See [Google permission setup](google-drive-permission-spike-setup.md) for the next external gate. No app OAuth client or authorized fixture is configured yet; the connected assistant's Drive grant is not evidence for this app's scope.

## Historical OCI deployment instructions (obsolete provisioning path)

# Deployment: Cloudflare Pages and OCI processor

The public web app is a static Next.js export on Cloudflare Pages. Its `/e/:code`
invite redirect is a Pages Function. The existing Cloudflare Worker/Hono API
remains the only public application API. Convex holds event/job/face data, R2
holds originals and thumbnails, and a Cloudflare Queue transports processing
requests to the CPU processor on OCI. The processor posts authenticated batches
of at most 25 faces to `/internal/processor/results`. It never has Convex
credentials. The frontend never has processor or Convex credentials.

```text
Pages -> Worker/Hono -> Convex and R2
                 | -> Cloudflare Queue -> Nginx -> FastAPI on OCI -> R2
                 | <------- authenticated callback ----------|
           match -> Nginx -> /embed (same pinned model)
```

The VM's Nginx terminates HTTPS for the **processor**, not for Pages. The API
Worker stays on Cloudflare because its R2, rate limiter, Queue, cron, and
Convex integrations already exist there. OCI VM.Standard.E2.1.Micro has 1 GB
RAM and a burstable 1/8 OCPU allocation. Limit the VM to one Uvicorn process,
one inference at a time, and keep SQLite on persistent disk. FaceNet performance
and peak memory on this shape remain an explicit staging gate. A 1 GB swapfile
can prevent abrupt OOM kills, but cannot make the under-five-second target
plausible by itself. Stop cutover if the model cannot stay within memory or the
measured selfie p95 exceeds the product target. No embeddings are required for
local unit, contract, type, or frontend build checks.

## Go-live runbook (everything you have to do by hand)

### Current checkpoint: 2026-10-16 IST / 2026-10-15 UTC

Convex production `rare-mole-267` is deployed. The Worker preview
[`/health/processing`](https://staging-grabpic-api.manavkauahal99.workers.dev/health/processing)
returns HTTP 200 `{"status":"ok","database":"connected"}`; this handler checks
Convex authentication only. Private R2 `grabpic-photos` credential write/read/delete
checks passed separately. See the [deployment snapshot](GRABPIC_AGENT_DEPLOYMENT.md#9-current-known-status-as-of-2026-10-16)
for the exact Worker version, deployment ID, source SHA, and environment state.

Both queues exist but delivery is paused; retention is 24 hours, not the
four-day retry window assumed in the Worker config comment. No live cron or
custom Worker domain is configured, and the primary `workers.dev` route is
disabled. Pages project `grabpic` exists with no deployment. OCI setup is left
to the user; processor URLs are still absent. Do not run the production deploy
or trigger activation commands below as a continuation of the health check.
Resume the remaining phases after their prerequisites are satisfied. The root
`.env` still uses localhost for `NEXT_PUBLIC_API_URL`; it is not a ready-to-use
production frontend configuration.

Do the phases in order. Each phase ends with a check; do not start the next
phase until it passes. Commands assume PowerShell or Git Bash from the repo root
unless the step says to run it on the VM. Hostnames below are examples:
`grabpic.app` (web), `api.grabpic.app` (Worker), `processor.grabpic.app` (OCI).
If you use different ones, substitute them everywhere, including the Worker CORS
default in `apps/api/src/index.ts` or the `CORS_ORIGINS` variable in phase 5.

### Phase 0: accounts and decisions

- [ ] Cloudflare account with a payment method on file (R2 requires one) and a
      plan that includes Queues. Confirm in the dashboard before continuing.
- [ ] A domain on Cloudflare DNS. Decide the three hostnames above.
- [ ] Convex account and a **production** deployment.
- [ ] Oracle Cloud account and a VM. `VM.Standard.E2.1.Micro` is the documented
      shape but is likely too small (see phase 8). An Ampere A1 Flex VM
      (for example 2 OCPU / 12 GB) is the safer choice; if you pick it, confirm
      the pinned `torch==2.2.2` installs on aarch64 in phase 3.
- [ ] Generate three secrets now and keep them in a password manager. Each must
      be different and random:

  ```bash
  openssl rand -hex 32   # CONVEX_SERVICE_SECRET
  openssl rand -hex 32   # PROCESSOR_TOKEN
  openssl rand -hex 32   # PROCESSOR_CALLBACK_TOKEN
  ```

  `CONVEX_SERVICE_SECRET` goes to Convex and the Worker. `PROCESSOR_TOKEN` and
  `PROCESSOR_CALLBACK_TOKEN` go to the Worker and the OCI VM. Never commit them.
- [ ] Before real attendees use it: a privacy policy and terms that describe the
      biometric processing, the consent text on the selfie screen, and the
      30-day deletion. Have a lawyer review it for BIPA/GDPR; this repo does not
      replace that.

### Phase 1: Convex

```powershell
cd apps/api
pnpm exec convex login
pnpm convex:codegen
pnpm convex:deploy            # choose or create the production deployment
```

Set `CONVEX_SERVICE_SECRET` using the exact-file procedure in
[convex-production-env.md, section 4](convex-production-env.md#4-deploy-convex).
The earlier PowerShell clipboard pipeline introduced a trailing-newline mismatch
in this session; file-based upload fixed authenticated health. Use the same
existing secret in Convex and the Worker. Record the production deployment URL
as the Worker's `CONVEX_URL`; the selected deployment is now `rare-mole-267`.

Check: the Convex dashboard shows the schema and a vector index on face
embeddings.

### Phase 2: Cloudflare R2 and Queues

```powershell
cd apps/api
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create grabpic-photos
pnpm exec wrangler queues create grabpic-processing-dead
pnpm exec wrangler queues create grabpic-processing
```

Create the dead-letter queue **before** the main queue. Then, in the dashboard
(R2 > Manage R2 API Tokens), create an S3 token scoped to `grabpic-photos` with
read and write. Save the access key ID, the secret and the endpoint
`https://<account_id>.r2.cloudflarestorage.com`.

Apply browser CORS for direct uploads. Save the policy from
`docs/convex-production-env.md` section 3 as `r2-cors.json` in `apps/api`, with
your real web origin in `origins`, then:

```powershell
pnpm exec wrangler r2 bucket cors set grabpic-photos --file r2-cors.json
pnpm exec wrangler r2 bucket cors list grabpic-photos
```

Do not commit `r2-cors.json` if it holds anything environment specific.

Check: `wrangler queues list` shows both queues and `cors list` shows your origin.

### Phase 3: OCI processor

The Worker needs the processor URL and the processor needs the Worker callback
URL, so agree the hostnames in phase 0 and finish DNS before testing.

1. **Network.** Reserve a public IP for the VM. In the OCI subnet security list
   or NSG allow inbound TCP 443 (and 80 for certificate issuance); keep SSH
   restricted to your IP. Ubuntu OCI images also ship host `iptables` rules that
   block 443, so open it there too. Do not expose port 8000.
2. **DNS.** Create an `A` record `processor.grabpic.app` pointing at the VM,
   DNS only (grey cloud), so Nginx's certificate is what clients see.
3. **Swap and user** (on the VM):

   ```bash
   sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile
   sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   sudo useradd --system --create-home --home-dir /opt/grabpic grabpic
   sudo mkdir -p /var/lib/grabpic /etc/grabpic /opt/grabpic/models
   sudo chown grabpic:grabpic /var/lib/grabpic /opt/grabpic/models
   ```

4. **Code and Python 3.11 environment.** The provided systemd unit expects
   `/opt/grabpic/.venv`. Use Python 3.11; on Ubuntu 22.04 install it from the
   deadsnakes PPA or with `uv python install 3.11`.

   ```bash
   sudo git clone https://github.com/maybemnv/GrabPic.git /opt/grabpic/src
   sudo ln -s /opt/grabpic/src/ml /opt/grabpic/ml
   sudo python3.11 -m venv /opt/grabpic/.venv
   sudo /opt/grabpic/.venv/bin/pip install --no-cache-dir torch==2.2.2 torchvision==0.17.2 \
     --index-url https://download.pytorch.org/whl/cpu
   sudo /opt/grabpic/.venv/bin/pip install --no-cache-dir -r /opt/grabpic/ml/requirements.txt
   sudo -u grabpic env TORCH_HOME=/opt/grabpic/models /opt/grabpic/.venv/bin/python -c \
     "from facenet_pytorch import InceptionResnetV1; InceptionResnetV1(pretrained='vggface2')"
   ```

   If pip is killed for memory on a 1 GB VM, build the venv on a larger machine
   and copy it. The Dockerfile in `ml/` is the alternative if you would rather
   build an image elsewhere; it needs its own `docker run` instead of the
   systemd unit's `ExecStart`.
5. **Environment file** `/etc/grabpic/processor.env` (mode 600, owner `grabpic`):

   ```text
   PROCESSOR_TOKEN=<from phase 0>
   PROCESSOR_CALLBACK_TOKEN=<from phase 0>
   WORKER_CALLBACK_URL=https://api.grabpic.app/internal/processor/results
   PROCESSOR_DB_PATH=/var/lib/grabpic/jobs.sqlite3
   R2_BUCKET=grabpic-photos
   R2_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
   R2_ACCESS_KEY_ID=<phase 2>
   R2_SECRET_ACCESS_KEY=<phase 2>
   ```

   Never put `CONVEX_URL` or the Convex secret on the VM.
6. **Service:**

   ```bash
   sudo cp /opt/grabpic/src/deploy/oci/grabpic-processor.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now grabpic-processor
   curl -s http://127.0.0.1:8000/health
   ```

7. **HTTPS.** Install nginx and certbot, copy `deploy/oci/nginx.conf` to
   `/etc/nginx/conf.d/`, replace `processor.example.com` with your host, issue a
   certificate (`sudo certbot certonly --nginx -d processor.grabpic.app`), then
   `sudo nginx -t && sudo systemctl reload nginx`.

Check: `curl https://processor.grabpic.app/health` returns `{"status":"ok"}`, and
`curl -X POST https://processor.grabpic.app/embed` without a token returns 401.

### Phase 4: Worker secrets and deploy

All of these are Worker secret bindings (this keeps placeholder production URLs
out of git). Run each and paste the value when prompted:

```powershell
cd apps/api
foreach ($name in @(
  'CONVEX_URL', 'CONVEX_SERVICE_SECRET',
  'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY',
  'PROCESSOR_TOKEN', 'PROCESSOR_CALLBACK_TOKEN',
  'PROCESSOR_WEBHOOK_URL', 'PROCESSOR_CANCEL_URL', 'PROCESSOR_EMBEDDING_URL'
)) { pnpm exec wrangler secret put $name }
```

The three processor URLs are `https://processor.grabpic.app/process`, `/cancel`
and `/embed`. `R2_BUCKET` and `MATCH_THRESHOLD` are already in `wrangler.toml`.
Then:

```powershell
pnpm deploy
```

Attach `api.grabpic.app` as a custom domain (dashboard: Workers > grabpic-api >
Settings > Domains & Routes), or use the `workers.dev` address for now.

Check: `GET https://api.grabpic.app/health` is `ok`, `GET /health/processing`
reports `database: connected`, and the dashboard shows the R2, Queue (producer
plus both consumers), rate limit and cron bindings.

`/health/processing` does not probe OCI, R2, queues, inference, or expiry. Those
require the separate deployed smoke tests below. The working preview checkpoint
above has no active queue delivery or cron.

### Demo organizer recovery

Save the Event ID and organizer token displayed after event creation. After a
refresh, enter both under **Resume an existing event**. The token stays in memory
and is sent only in the authorization header.

After every photo uploads successfully, the browser saves the Photo IDs in tab
storage before confirmation. **Retry confirmation** reuses those IDs after a lost
response. A resumed event restarts status polling. **Retry processing** retries a
failed job using the same collection. If browser storage is blocked or the tab is
closed, saved credentials still restore the event, but unacknowledged local upload
IDs are unavailable. Keep the tab open until confirmation succeeds.

The demo does not initialize third-party analytics or session replay. Existing
PostHog environment variables are unused and can be removed from the web host.
These recovery checks do not verify live inference or matching quality.

### Phase 5: web app on Cloudflare Pages

Create a Pages project from the GitHub repo with:

| Setting | Value |
| --- | --- |
| Root directory | repository root (so `functions/e/[code].ts` is deployed) |
| Build command | `pnpm install --frozen-lockfile && pnpm --filter @grabpic/web build` |
| Output directory | `apps/web/out` |
| `NODE_VERSION` | `22` |
| `NEXT_PUBLIC_API_URL` | `https://api.grabpic.app` (build time; the build fails without it) |

The root `wrangler.toml` is the source of truth for the output directory,
build variables and Pages Functions compatibility date. Update its public API URL
when switching to the custom API domain shown above. Keep it at the repository root alongside
`functions/`; the API Worker uses its separate `apps/api/wrangler.toml`. Both
configs use TOML so Wrangler discovers the nearest file without a root JSON
config taking precedence over the API config.

Add the custom domain `grabpic.app`. If you stay on a `*.pages.dev` address,
add that exact origin to **both** the R2 CORS policy (phase 2) and the Worker:

```powershell
cd apps/api
pnpm exec wrangler secret put CORS_ORIGINS   # e.g. https://grabpic.pages.dev
pnpm deploy
```

Check: `https://grabpic.app` loads, `https://grabpic.app/e/<32 hex chars>`
answers 302 to `/attendee?invite=...`, and the browser Network panel shows no
CORS errors when creating an event.

### Phase 6: end-to-end smoke test on the real stack

Use a disposable event with about 50 fixture photos containing a face you can
take a selfie of.

1. Create an event; save the organizer token (it is shown once).
2. Upload photos; confirm you get 202 and the dashboard moves to ready.
3. Open the attendee page, accept consent, take a selfie, and check the gallery.
4. Delete the event; confirm R2 objects, Convex rows and the processor job are
   gone.
5. Watch for errors: `pnpm exec wrangler tail` for the Worker and
   `journalctl -u grabpic-processor -f` on the VM.

Also try: a selfie match on one event while another event processes (matching
must keep working), a corrupt JPEG in the batch (the event still becomes ready
and that photo is `failed`), and `systemctl stop grabpic-processor` during an
upload (the job fails after the queue retries and the organizer can retry).

### Phase 7: production gate (record in `docs/convex-evaluation.md`)

| Measure | Must be |
| --- | --- |
| Peak processor RSS during a 100-photo batch | below 850 MB (`MemoryMax`) |
| Swap in use during batch plus selfie | not growing; no OOM kills in `journalctl` |
| Selfie to gallery p95 (warm) | under 5 seconds |
| Selfie to gallery p95 (first request after restart) | under 5 seconds |
| Matches | no cross-event results; membership as expected |
| Deletion and 30-day expiry | complete cleanup |

Measure with `ps -o rss= -p <uvicorn pid>`, `free -m` and at least 20 timed
selfie requests. Run a batch and selfies concurrently once.

### Phase 8: decide the VM, then go live

- All rows pass: keep the VM and finish the checklist below.
- Any row fails (memory or p95 is the likely one on 1/8 OCPU): move to a larger
  OCI shape, then repeat phase 3 and phase 7. Nothing in the code needs to
  change; update the `PROCESSOR_*` Worker secrets only if the hostname changes.
  Do not route production traffic until the gate passes.

Go-live checklist:

- [ ] Gate in phase 7 recorded and committed to the evaluation doc.
- [ ] Queue dashboard checked: `grabpic-processing-dead` is empty.
- [ ] Alerting you will actually see: Cloudflare notifications for Worker errors
      and Queue backlog, and a VM uptime check on
      `https://processor.grabpic.app/health`. The Sentry reporter posts straight
      to `SENTRY_DSN` and has not been verified against real Sentry, so do not
      treat it as your only alert.
- [ ] Privacy policy and terms published and linked.
- [ ] Start with a private pilot (one or two real organizers); auth is the
      organizer management token, with no accounts or recovery yet.
- [ ] Rollback known: `pnpm exec wrangler rollback` for the Worker, Pages
      "Rollback to this deployment", `sudo systemctl restart grabpic-processor`
      for the VM.
- [ ] Remove or rotate any Turso or Modal credentials left in dashboards.

## Reference: configuration values

| Value | Where it lives |
| --- | --- |
| `CONVEX_SERVICE_SECRET` | Convex env and Worker secret (same value) |
| `CONVEX_URL`, `R2_ENDPOINT`, `PROCESSOR_WEBHOOK_URL`, `PROCESSOR_CANCEL_URL`, `PROCESSOR_EMBEDDING_URL` | Worker secrets |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Worker secrets and OCI `processor.env` |
| `PROCESSOR_TOKEN`, `PROCESSOR_CALLBACK_TOKEN` | Worker secrets and OCI `processor.env` |
| `WORKER_CALLBACK_URL`, `PROCESSOR_DB_PATH`, `R2_BUCKET` | OCI `processor.env` |
| `CORS_ORIGINS` (optional) | Worker secret; extra exact browser origins |
| `SENTRY_DSN` (optional) | Worker secret |
| `NEXT_PUBLIC_API_URL` | Pages build environment |

Keep Uvicorn at one worker. After 20 failed queue deliveries a message moves to
the dead-letter queue, whose Worker consumer marks the job failed (and attempts
a Sentry report) so the organizer can retry by confirming the upload again.

## Queue and deletion contract

Upload confirmation first records the Convex job, enqueues one **event** message
with its event/job/attempt IDs, then records acceptance and returns 202. The
consumer reads the photo references from Convex, keeping the Queue message
small even for a 1,000-photo event.
Queue delivery may be duplicated. The consumer checks Convex state and retries
until acceptance is recorded; it acknowledges deleting/stale jobs without
calling OCI. The processor stores the job in SQLite before returning 202,
processes photos sequentially, and treats duplicate requests as idempotent.
Deletion cancels the job (including a job not yet delivered to OCI), removes
R2 objects, and then purges Convex records. A callback after deletion is
rejected. Failed attempts can be retried with the same job ID and next attempt.
The current Convex column `modalJobId` is a retained internal storage field;
it now holds the stable processor job ID and can be migrated separately.

**Queue granularity:** This uses one message per event, not one per photo.
The current Convex job completes only after a final callback covering all
photos; splitting into per-photo messages would require a separate durable
photo-completion barrier and would risk prematurely marking the event ready.
The processor still reads one photo at a time on OCI.

A photo whose original cannot be decoded is skipped rather than failing the
event: the final callback lists it in `skippedPhotoIds` and Convex marks it
`failed`. If no photo can be decoded the job fails.

## Open reconciliation: queue retention vs retry budget

The staged queues currently retain messages for **86,400 seconds (24 hours)**,
not the approximately four-day window assumed by the dead-letter consumer. The
`grabpic-processing-dead` consumer is configured with `max_retries = 100` and a
backoff capped at one hour per attempt, which needs roughly four days to
exhaust; extending both queues to a four-day retention failed during staging.

Before enabling queue delivery, choose one option and record the decision:

- raise both queues' retention back to four days (Cloudflare's default) so the
  existing `max_retries` budget can complete, or
- lower `grabpic-processing-dead` `max_retries`/backoff so the whole retry budget
  fits inside 24 hours, or
- accept the 24-hour window deliberately and document the reduced outage
  tolerance.

Until this is reconciled, delivery stays paused. A job that outlives retention
is dropped before it reaches the dead-letter consumer, leaving the event stuck
in `processing`.

## Local verification, without embeddings

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm build
pnpm vitest run
python -m unittest ml/test_processor.py ml/test_server.py
python -m compileall -q ml
```

Infrastructure suites remain disabled unless `RUN_REAL_INFRA_TESTS=1` is set.
Do not run them without disposable infrastructure and authorization.

## Staging release gate

Use a disposable event: create -> signed upload -> confirm and Queue acceptance
-> processor callback batches -> thumbnails and ready state -> consented selfie
match -> signed gallery -> delete -> expiry cleanup. Test duplicate Queue
messages, deletion before/after dispatch, stale attempts, bad callback auth,
and retryable partial R2 deletion. Record peak RSS, swap use, p50/p95 matching
and selfie-to-gallery latency in `docs/convex-evaluation.md`. Do not route
production traffic until the selected OCI VM passes those measurements.
