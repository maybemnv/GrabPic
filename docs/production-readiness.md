# GrabPic production readiness

**Private pilot blocked.** This tracker supersedes live-state assertions in the
[November production audit](audits/2026-11-27-production-readiness.md),
[October deployment snapshot](GRABPIC_AGENT_DEPLOYMENT.md) and
[old checklist](progress.md). This pass started from master `3d273c3` after
PRs #12–18 merged.

## Production evidence, 2026-12-13 IST

| Component | Observed | Remaining gate |
| --- | --- | --- |
| Pages | Cloudflare canonical deployment is `3d273c3`. Invite redirect and browser-origin CORS passed. | Recheck after deploying the reviewed PR. |
| Worker | Deployed master `3d273c3` at 100% as version `cd2a4b3f-8f6c-483b-afc0-96542269090e`. Live health passed. Cloudflare reports hourly cron. | Successful real expiry, orphan reconciliation and queue replay under load. |
| Convex | Production `rare-mole-267` answered authenticated health and indexed orphan cursor queries. Its code is identical between the December 4 deployed source and this master. The earlier deployment added both the cleanup and delivery indexes. | Deploy the organizer retry query before the Worker and Pages once the PR is reviewed and merged. |
| Queues / R2 | Both production consumers remain paused with 24-hour retention. Prior R2 bucket and upload-CORS configuration remains the intended target. | No R2 writes or real processing were exercised. Test cleanup and expired messages on isolated staging. |
| Render | Free service, one Docker instance, master auto-deploy, no configured health-check path or persistent disk. Deploy `dep-dca752c0916s73dbj1o0` is from `9d88519`; `ml/` and `render.yaml` match `3d273c3`. No redeploy was triggered because it would reset ephemeral state for an identical processor source. Startup logs showed Uvicorn and a readiness 200. The initial short probes timed out, then readiness returned 200. Metrics API returned no memory or instance samples. | Set the service health check to `/ready`, approve plan and disk, verify mount and restart, then measure load. No live inference evidence. |
| Auth | Worker callback returned 401 without the token and 400 with the existing token and empty payload. All three Render endpoints returned 422 for authenticated empty payloads. | Rotate previously exposed credentials before the pilot and prove actual Render-origin callbacks in staging. |

## Readiness work and ownership

| Item | Implemented or prepared | Still open |
| --- | --- | --- |
| GP-01/04/06/10: runtime and acceptance | [Render sizing and cost audit](deployment.md#monitoring-and-cost), live readiness probes, [staging acceptance procedure](staging-acceptance.md) and guarded CLI. | Owner approves costs, checks actual credit coverage and provides authorized fixtures. Engineering verifies disk, restart, cancellation, real match quality and warm/cold browser p95. |
| GP-02/05/09: delivery and retention | Merged outbox, delivery index, terminal payload compaction, cron and bounded orphan scans. | Verify scheduled execution, recovery, complete orphan scan time, deletion, SQLite growth and backup retention in staging. |
| GP-03/07/08: basic app flow | Merged 30-day limit, upload verification and configured canonical invite origin. | Audit historic expiry rows with owner approval and test the deployed browser flow with authorized fixtures. |
| Gallery and EXIF | PR exposes asset lifetime, replaces expired galleries with a recapture action, clears the matched selfie from app state and normalizes EXIF before inference and thumbnails. | Deployed browser and processor acceptance. |
| Organizer recovery | PR lets the holder of valid credentials retry a confirmed failed batch across browsers. | Unconfirmed uploads remain session-local. Lost credentials have no recovery. Owner decides account or verified ownership model before open launch. |
| Monitoring, abuse and spend | PR adds a deployment probe, error reporting for failed processor jobs and orphan cleanup, Sentry DSN transport, and a cap on match request bodies behind rate limiting. Removes successful-delete telemetry and organizer email from creation logs. | Owner assigns alert destination and budget. Verify alert delivery and test rate limits, queue/DB load and spend before pilot. |
| Privacy and consent | [Draft privacy notice, terms, retention and biometric consent](legal-review-draft.md). | Owner and counsel determine operator identity, participant authorization before batch processing, proof of consent, nonbiometric alternative and effective erasure. |
| Drive | [OAuth and permission spike](google-drive-permission-spike-setup.md). Selected-file import is plausible; folder-child grants need direct verification. | Owner provisions the dedicated Google Cloud project, testing client and authorized fixture. No broader OAuth scope or import code approved. |

## Verification ledger

- Frozen install, API/web/type package checks, Worker dry run, Pages Functions compilation, and static export passed. Vitest passed 143 cases and skipped 16 deployed-infrastructure cases. Next.js reports no
  installed ESLint package, so lint evidence refers to TypeScript checks.
- Python processor unit suite passed all 34 cases. Bytecode compilation passed. The EXIF
  regression uses a generated solid-color JPEG and mocked inference.
- All 24 browser regressions passed, plus desktop/mobile smoke checks. They use a synthetic camera and mocked API, including expired links, failed-batch resume and consent.
- The deployment probe was run against the live baseline; the acceptance
  harness ran against local mock responses with no external photos or inference. Regressions reject production Convex/queue bindings before event creation, catch leftover thumbnails, and cover missing, incorrect and valid processor tokens. A real run requires authorized fixtures. That harness is not a
  production inference, privacy, persistence or latency result.
