---
"effect": patch
---

Add `Renderer.onFlush` to run callbacks right before the renderer writes to the host and again after the following commit, so layout libraries can read positions before and after rows move.
