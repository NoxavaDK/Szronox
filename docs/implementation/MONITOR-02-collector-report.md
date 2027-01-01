# MONITOR-02: the collector reads its report

One read-only device route: `GET /api/v1/monitor/collect/reports/:date` with a `monitor_collect` key returns the same
`MonitorReport` the signed-in Monitoring page reads. No migration, no new scope, no grant change. Reason: Kuba asked on
30 December 2026 to connect the scanner to Varian; the PC that runs the collector passes the day's topics and video ideas on.

Verification: `npm run build`, `node --test apps/api/dist/monitor.test.js` (6/6).
Not deployed. Apply it on top of what DEV runs, not only on master.
