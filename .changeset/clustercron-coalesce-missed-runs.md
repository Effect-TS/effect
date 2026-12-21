---
"effect": minor
---

Add `coalesceMissedRuns` option to `ClusterCron.make` (and expose `coalesceMissedRuns: boolean` on `ClusterCron.CronSchedule`) so clusters or single-node runners waking after downtime collapse multiple missed intervals into the single most recent due occurrence instead of replaying every missed interval or skipping the latest due run. Callers that manually construct `ClusterCron.CronSchedule` in tests must supply `coalesceMissedRuns`.
