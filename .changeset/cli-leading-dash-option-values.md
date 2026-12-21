---
"effect": patch
---

Fix `effect/cli` lexing and global flag parsing for leading-dash values and invalid short-option clusters: strings that cannot form valid option names or short-option clusters (such as `"- check PR #123"`, `"-- hello"`, or `"---"`) are now lexed as values, and invalid short-option clusters (such as `"-check"` or `"-hello"`) no longer trigger built-in global flags like `-h`/`--help` or `-v`/`--version`.
