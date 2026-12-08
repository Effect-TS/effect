---
"effect": minor
---

`effect/cli` programs now exit with code 2 instead of 1 when the command line cannot be parsed or fails validation with `CliError.ValidationError`.
