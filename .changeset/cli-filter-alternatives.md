---
"effect": patch
---

Report a `CliError.ValidationError` with the validation message instead of a defect when `filter`, `filterMap`, `mapTryCatch`, or `withSchema` rejects the selected value of flags or arguments combined with `orElse`.
