---
"@effect/platform-browser": patch
---

Close `IndexedDbDatabase` connections when a newer version of the database is opened, so upgrades are no longer blocked, and fail queries on a closed connection with `IndexedDbQueryError` instead of a defect.
