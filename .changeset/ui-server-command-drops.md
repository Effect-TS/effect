---
"effect": patch
---

Server rendering ignores `Command.interrupt`, and no longer reports Commands marked with the new `Command.skipOnServer` as `ServerCommandIssued`. `skipOnRestore`, `withParentSpan` and `afterRefetch` now accept Commands that never succeed.
