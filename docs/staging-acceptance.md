# Staging acceptance

Use a dedicated Pages origin, Worker, Convex deployment, private R2 bucket,
queues and Render service with persistent SQLite. Verify the deployed bindings
and callback all point to the isolated environment before allowing staging
queue delivery. Keep production queues paused.

Use a private directory outside Git. Prepare two or more JPEG event photos,
including at least one known match and one known nonmatch, plus a different
JPEG selfie of the consenting test participant. Obtain authorization for
everyone whose face will be processed, including people in nonmatching photos.
Do not use scraped photos or benchmark datasets. Save a manifest alongside the files.

```json
{
  "selfie": "selfie.jpg",
  "photos": [
    { "path": "known-match.jpg", "match": true },
    { "path": "known-nonmatch.jpg", "match": false }
  ]
}
```

Before running:

- Use the dedicated staging Worker's canonical `workers.dev` URL. Supply a
  Cloudflare token with Workers Scripts Read, Queues Read, and Workers R2
  Storage Read (or bucket item read), scoped to the staging account and
  resources where possible. Load `STAGING_CF_READ_TOKEN` through a private
  environment. The token goes only to the authenticated Cloudflare API.
- Expose `CONVEX_URL`, `R2_ENDPOINT`, `R2_BUCKET`, `WEB_BASE_URL` and the
  three `PROCESSOR_*_URL` bindings as plain-text staging configuration.
  Keep actual credentials in secret bindings. Cloudflare redacts secret
  values, so uninspectable URL bindings fail preflight.
- Verify Render's callback and its own R2 credentials in the provider dashboard.
  The preflight checks the Worker's processor URL bindings, not Render's
  private environment. Freeze staging deployments and binding edits during
  the run. The script verifies one active Worker version and rechecks it
  immediately before event creation.

Run from the repo root using Node 22 or later:

```sh
RUN_GRABPIC_ACCEPTANCE=staging \
API_ORIGIN="https://grabpic-staging.your-account.workers.dev" \
WEB_ORIGIN="https://grabpic-staging.pages.dev" \
STAGING_CF_ACCOUNT_ID="your-cloudflare-account-id" \
STAGING_CONVEX_ORIGIN="https://your-staging-deployment.convex.cloud" \
STAGING_PROCESSOR_ORIGIN="https://your-staging-processor.onrender.com" \
STAGING_PROCESSING_QUEUE="grabpic-staging-jobs" \
STAGING_DEAD_LETTER_QUEUE="grabpic-staging-dead" \
STAGING_R2_ORIGIN="https://your-cloudflare-account-id.r2.cloudflarestorage.com" \
STAGING_R2_BUCKET="grabpic-isolated-staging" \
node scripts/staging-acceptance.mjs /private/path/manifest.json
```

Authenticated preflight verifies the Worker hostname and its deployed Convex
endpoint, R2 bucket binding and signing configuration, processor endpoints,
queue producer, consumers and dead-letter route. It refuses known production
resources and verifies permission to list the isolated R2 bucket. If any
identity or binding check fails, the script stops before event creation.

The script creates a one-day disposable event, resolves the invite and passcode,
uploads signed originals, starts processing, checks exact match membership, and
fetches signed assets. It verifies the expected original and both thumbnail
sizes for every uploaded photo, including nonmatches, through the authenticated
R2 listing. If any fixture fails processing or thumbnail generation, the run
fails and still attempts cleanup.

The `finally` block deletes the disposable event, checks organizer access returns
404, checks the previously exercised signed gallery URLs are inaccessible, and
verifies the authenticated R2 event prefix is empty. A signed URL that stops
working alone is not proof of object deletion. Verify Convex face, embedding,
and job cleanup, plus SQLite cancellation, payload cleanup and replay-guard
behavior separately. Keep printed IDs private. A hard process kill can bypass
cleanup. If deletion verification fails, inspect the staging resources before
retrying.

Complete the browser and operational portions separately:

- Follow the invite and verify camera access remains blocked until explicit
  consent. Capture through the camera flow. Open a thumbnail and original,
  wait out link expiry and reopen the gallery with a new consent and capture.
- Use a separate event to test event isolation and invalid attendee access.
  Verify both successful and rejected routes in Worker logs using only safe
  counters and status. Correlate Render logs, Convex delivery and completion
  state, and R2 object counts using the disposable IDs.
- Restart the staging processor after accepting a disposable job. Verify
  SQLite state survives and the job completes once. Verify cancellation before
  dispatch and during work, duplicate and expired queue delivery, retry, and
  deletion. Reissue a previously signed PUT after deletion and verify orphan
  reconciliation. Check the expired-event cron run and cleanup across services.
- Record actual full browser selfie-to-gallery warm and cold p95, peak Render
  memory and SQLite utilization. Start with small batches and then use a
  representative event at the chosen plan's limits. Record run sizes, instance
  type and concurrent workloads. The CLI reports one API timing, separate from
  the browser latency target of under five seconds.

Record the date, component revisions, staging resource names, command, assertion
results, and any unverified path in the [tracker](production-readiness.md).
Real-photo acceptance is deferred.
