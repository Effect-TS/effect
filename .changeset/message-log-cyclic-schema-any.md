---
"effect": patch
---

Sanitize `MessageLog` codec output through `MessageLog.structural` so cyclic or otherwise unserializable values under `Schema.Any` become placeholders instead of interrupting batch delivery or failing entry size caps.
