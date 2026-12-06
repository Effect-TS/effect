---
"effect": patch
---

JSON-RPC serializers now encode connection-level defects with `id: null` and the standard `-32603` "Internal error" code.
