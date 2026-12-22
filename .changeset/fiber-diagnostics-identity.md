---
"effect": patch
---

`FiberDiagnostics` compares and hashes by identity, so comparing fibers it observes (`Equal.equals`) does not walk the fibers it tracks.
