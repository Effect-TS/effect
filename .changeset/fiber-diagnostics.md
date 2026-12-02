---
"effect": patch
---

Add experimental `FiberDiagnostics` to inspect live fibers, their parents and waits, and defects from fibers without observed waiters. It also counts lifecycle events, reports quiet periods, and lets finishing fibers settle before inspection.
