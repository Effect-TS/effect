---
"effect": patch
---

Fix cluster entities retired by the idle reaper interrupting requests that arrived while they were being removed; those requests now complete on the existing entity or its successor.
