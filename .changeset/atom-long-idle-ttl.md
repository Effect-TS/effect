---
"effect": patch
---

Fix `AtomRegistry` removing idle atoms almost immediately when their idle TTL is longer than about 24.8 days, the maximum delay of `setTimeout`.
