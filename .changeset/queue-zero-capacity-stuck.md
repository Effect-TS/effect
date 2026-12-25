---
"effect": patch
---

Fix zero-capacity `Queue` takers waiting forever beside a pending `Queue.offerAll` when another take receives the messages meant for them.
