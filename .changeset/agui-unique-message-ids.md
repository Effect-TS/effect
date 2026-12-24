---
"effect": patch
---

Fix `AgUi.fromStreamParts` and `AgUiServer.agent` reusing AG-UI message ids when a provider repeats part ids, and open and close messages for models that stream deltas without start and end parts.
