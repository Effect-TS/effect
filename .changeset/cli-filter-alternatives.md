---
"effect": patch
---

Fix a defect when `filter`, `filterMap`, `mapTryCatch`, or `withSchema` rejects a value from a flag or argument built with `orElse`. It now reports a `CliError.ValidationError` with the custom message.
