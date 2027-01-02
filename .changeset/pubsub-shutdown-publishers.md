---
"effect": patch
---

Fix `PubSub.shutdown` letting suspended publishers succeed with `true` instead of interrupting them, and leaving other waiting publishers and subscribers suspended when a fiber observer throws.
