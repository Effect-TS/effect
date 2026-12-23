---
"effect": patch
---

CLI `--help` now shows static `Flag.withDefault` and `Argument.withDefault` values, exposed to custom formatters as `defaultValue` on `HelpDoc.FlagDoc` and `HelpDoc.ArgDoc`. Usage now renders positional `orElse` alternatives as one group, such as `(<path> | <url>)`.
