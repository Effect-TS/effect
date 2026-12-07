---
"effect": minor
---

`effect/cli` programs now exit with code 2 instead of 1 when the command line cannot be parsed; programs relying on 1 can remap the `ShowHelp` error's `Runtime.errorExitCode`.
