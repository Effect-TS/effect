---
"effect": patch
---

Fix persisted `WithTransaction` entity requests saving an interrupt as their reply when the transaction cannot begin, losing their reply when saving it fails for longer than a second, and restarting entities with `disableFatalDefects` when the commit, rollback or reply save fails.
