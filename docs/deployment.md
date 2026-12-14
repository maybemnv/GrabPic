# GrabPic deployment runbook

Cloudflare Pages hosts the static Next.js app and invite redirect. The Worker is
the public API. Convex holds event, face and outbox data. R2 holds private
originals and thumbnails. Cloudflare Queues deliver jobs to one Render Docker
service. The processor calls back to the Worker and keeps its job database in
SQLite. OCI and Modal are historical deployments.

| Service | Current production destination |
| --- | --- |
| Pages | [grabpic.pages.dev](https://grabpic.pages.dev), Git branch `master` |
| Worker | [grabpic-api](https://grabpic-api.manavkauahal99.workers.dev/health) |
| Convex | `rare-mole-267`, production deployment |
| R2 | `grabpic-photos`, private bucket |
| Queues | `grabpic-processing`, `grabpic-processing-dead` |
| Render | [GrabPic](https://dashboard.render.com/web/srv-dc97se6c6qcc73851ec0), Free Docker service |

Use the [readiness tracker](production-readiness.md) for observed versions and
release gates. Do not use the public deployment as an acceptance environment.

## Deploy a reviewed master revision

1. Confirm the exact revision and collect current Pages, Worker, Render and Convex
   evidence. Verify both production queue pause flags before and after rollout.
2. Deploy changed Convex schema and functions first with
   `pnpm --filter @grabpic/api convex:deploy` using the existing production
   deployment key. Confirm the CLI selected `rare-mole-267`. Wait for index
   completion and verify authenticated health and cleanup cursor reads.
3. For changed processor code, confirm access to Render's dashboard, backups and
   deployment branch. Use Docker, root `ml`, Dockerfile `./Dockerfile`, one
   Uvicorn process and one instance. Set health check `/ready`. Free is for
   disposable checks. A restart, redeploy or idle spin-down can erase SQLite.
4. Deploy the Worker with
   `pnpm --filter @grabpic/api deploy --env='' --keep-vars`. The flag preserves
   dashboard variables. Verify the active version, hourly `0 * * * *` schedule,
   health and both queue pause flags. Cron replays the Convex outbox, expires
   events and scans one bounded R2 page for late orphan writes.
5. Pages Git installs frozen dependencies and builds from the repository root.
   Root `wrangler.toml` supplies `apps/web/out`, Node 22 and the public API URL.
   Keeping the root preserves `functions/e/[code].ts`. Verify the canonical
   production deployment hash, status, CORS and an invite redirect.

The Worker holds Convex and R2 credentials plus `PROCESSOR_TOKEN`,
`PROCESSOR_CALLBACK_TOKEN`, `WEB_BASE_URL` and `CORS_ORIGINS`. Its processor URL
bindings point to Render's `/process`, `/cancel` and `/embed`. Render holds the
two processor tokens and scoped R2 credentials, plus `WORKER_CALLBACK_URL` and
`PROCESSOR_DB_PATH=/var/lib/grabpic/jobs.sqlite3`. Keep Convex credentials out
of Render. Keep filled environment files ignored and private.

Rollback Worker code to the last compatible version with queue delivery paused.
Keep additive Convex schema, the SQLite database and cancellation guards.
A processor version that predates digest-only rows cannot safely interpret their
replay state. Stop submissions and reconcile pending jobs before restoring or
changing processor storage. Pages can roll back independently to a compatible
frontend.

## Monitoring and cost

Run the read-only checks manually or from an approved monitor. The processor
checks can wake the Free service, so omit `PROCESSOR_ORIGIN` for recurring
checks against this deployment.

```sh
WEB_ORIGIN=https://grabpic.pages.dev \
API_ORIGIN=https://grabpic-api.manavkauahal99.workers.dev \
node scripts/check-deployment.mjs
```

Supply `PROCESSOR_ORIGIN` and the existing processor tokens from a private
environment for authenticated checks. The processor probe expects 401 for a
missing or incorrect token on each protected endpoint and 422 for an
authorized empty payload. These requests create no jobs or records. Worker `/health/processing` checks only
authenticated Convex. Render `/health` checks SQLite access and `/ready` checks
loaded models plus SQLite access. Neither establishes matching or disk persistence.

Before a pilot, assign the on-call owner and verify alert delivery from isolated
staging. Set an uptime check for Pages and Worker, and for processor readiness
on paid staging. Alert on repeated 5xx, failed deploys, restart loops, peak memory
approaching the limit, and SQLite disk usage above 80%. Alert on the oldest
unprocessed job exceeding one hour, dead-letter arrivals and two missed hourly
cleanup runs. Check Sentry's destination and quotas, then verify the orphan,
expiry and dispatch failure messages against induced staging failures. The
existing Sentry reporter requires a DSN. Verify notifications actually arrive.
Avoid raw invocation logs, request bodies and headers. Log error categories and
counts without emails, signed URLs, invite tokens or embeddings.

Render Free has 512 MB RAM and 0.1 CPU. The deployed Free service cannot attach
a disk and its account metrics query returned no memory samples. Model readiness
shows that startup completed, with no measurement for peak inference memory.
Starter has the same 512 MB RAM. Evaluate the 1 CPU / 2 GB plan on isolated
staging with one instance and a 1 GB disk mounted at `/var/lib/grabpic`.
Verify the process can write it, record database plus WAL usage, and verify a
disposable cancellation guard across a restart. Keep at least 25% measured
memory headroom under batch plus selfie load before approving a pilot. See
[compute plans](https://render.com/docs/compute-plans),
[free limits](https://render.com/docs/free), and [disks](https://render.com/docs/disks).

The published 1 CPU / 2 GB compute rate is $25/month. A 1 GB disk at
$0.25 per GB-month gives a base estimate of $25.25/month. Include outbound traffic, build minutes and any
workspace fees. Check the account's credit balance, expiry, eligible charges,
pricing and spend controls in Billing before approving changes. Keep autoscaling
off, cap event and upload size, and track R2 operation counts, Convex reads and
vector queries, Worker requests and queue operations. Free queue retention is
24 hours. The outbox reduces dependence on that window, pending staging proof.
See [Render pricing](https://render.com/pricing) and
[Cloudflare queue pricing](https://developers.cloudflare.com/queues/platform/pricing/).

## Credential rotation

The prior exposure record makes processor token rotation a release gate.
Prepare replacements in the owner's vault. Keep the queue pause in place and
stop new submissions during cutover. Check outstanding processor callbacks and
the Convex outbox first. Current code accepts one token per direction, so
coordinate a maintenance window. Keep any recoverable data or outstanding
callback state on persistent storage before restarting Render.

1. Generate separate high-entropy processor and callback tokens. Prepare both in
   Render and the Worker using secure input. Never use plaintext command arguments,
   tracked environment files or pasted logs. Preserve current R2 and Convex
   values unless independently rotating them.
2. Update Render and the Worker together within the window. Confirm
   `/ready`, then use the deployment check with the new tokens and probe the old
   ones for 401 using the same empty payloads. The callback probe authenticates
   at the Worker, while an actual Render-origin callback requires staging acceptance.
3. Verify error and retry behavior in staging. Revoke any exposed provider keys
   after replacing them. For R2, issue a second bucket-scoped credential, verify
   object reads/writes through both services, then revoke the old one. Coordinate
   Convex secret rotation on both sides only if needed, and verify authenticated
   health. If cutover fails, keep delivery paused and roll forward with fresh
   values. Handle any rollback to exposed values as an incident.

## Acceptance

Follow [staging acceptance](staging-acceptance.md) after provisioning isolated
resources and obtaining authorized fixtures. Neither a healthy endpoint nor a
green CI run releases the private pilot.
