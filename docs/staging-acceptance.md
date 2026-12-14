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

Run from the repo root using Node 22 or later:

```sh
RUN_GRABPIC_ACCEPTANCE=staging API_ORIGIN="https://your-staging-worker.example" \
WEB_ORIGIN="https://your-staging-pages.example" \
STAGING_R2_ORIGIN="https://your-account-id.r2.cloudflarestorage.com" \
STAGING_R2_BUCKET="grabpic-isolated-staging" node scripts/staging-acceptance.mjs /private/path/manifest.json
```

The script refuses the known production hosts and production R2 bucket. It pins signed assets to the given staging endpoint, bucket and disposable event prefix. It creates a one-day disposable
event, resolves the invite and passcode, uploads signed originals, starts
processing, polls readiness, checks exact match membership and fetches signed
thumbnails and originals. It attempts deletion in `finally` and checks the
event and one previously signed original are gone. Keep the printed event and
job IDs private for operational follow-up. A hard process kill can bypass
cleanup. If deletion fails, inspect and clean up the disposable event before
running again. Run against a verified isolated stack even if the CLI accepts
its URL.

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
