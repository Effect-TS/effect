---
"effect": patch
---

Fix zero-capacity queues delivering a producer's next offer before offers that were already waiting when one take frees several slots.
