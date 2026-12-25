---
"effect": patch
---

Fix `Cron.format` dropping the requirement that both day-of-month and weekday match, so that re-parsing an expression such as `0 0 */2 * mon` no longer yields a different schedule.
