# ARCHIVE-01 — DEV deployment

Date: 2026-12-09. The operator approved deploying ARCHIVE-01 (`1bd46f9`, PR #6) to DEV
(`https://dev.szronox.zieloni.tech`) only. Image `szronox-dev:ada3a99`. Previous release `6673c69`.

## Base

DEV ran `6673c69` (master `b749e88` + phone save-queue fix `98e2cd7`), which is not an ancestor of
`1bd46f9`. The running tree was compared file by file against `git archive 6673c69` (469 files,
identical apart from CRLF line endings). ARCHIVE-01 was merged on top as `ada3a99`
(branch `claude/project-thread-mgnl8z`); the merge only touches `apps/web` (6 files).

## Deployment

Archive `git archive ada3a99 | gzip` SHA-256
`c67159e04ec9979dea43cd7c1306d34eb4c242b9e108bc6fe14f40e64f21d4c5`, identical after transfer.
Before rollout: 0 queued/running AI runs (34 failed, 65 succeeded). Backup `backups/pre-ada3a99/`:
1,297,045-byte custom-format dump, `runtime.env`, `release.before.txt`, container and Caddy state,
SHA256SUMS. `app` → `app.pre-ada3a99`, `app.ada3a99` copied to `app`; only `SZRONOX_RELEASE`
changed; `config/dc-gemini.sh build` (log `config/build-ada3a99.log`);
`config/dc-gemini.sh up -d --no-deps --force-recreate api worker`. No migration.

## Verification

- api/worker on `szronox-dev:ada3a99`, 0 restarts, 0 error lines; worker ready with
  `privilegeEnforcement: enforced`, `privilegeViolations: []`, `aiLifecycle: enabled`.
- `/api/v1/ready`, `/`, `/sw.js`, `/manifest.webmanifest` 200 on loopback 3011 and HTTPS.
- Served bundle `index-D4WUFigZ.js` contains `Archiwum`.
- Reels unchanged: 90 total, 52 not deleted. 0 active AI runs.
- Neighbours (`app-api-1`, `app-web-1`, `cutroom-postgres-1`, `szronox-app-1`,
  `szronox-dev-postgres-1`) StartedAt unchanged; Caddy MainPID 3832328 and Caddyfile SHA-256
  `c672bd75…` unchanged. No production, Task Tracker, Caddy, provider or kDrive change.

## Rollback

`cd /opt/szronox-dev && rm -rf app && cp -a app.pre-ada3a99 app && cp backups/pre-ada3a99/runtime.env config/runtime.env && config/dc-gemini.sh up -d --no-deps --force-recreate api worker`
(image `szronox-dev:6673c69` is still present; no DB restore needed).
