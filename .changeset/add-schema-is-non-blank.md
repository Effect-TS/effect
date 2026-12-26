---
"effect": patch
---

Add `Schema.isNonBlank` to reject empty and whitespace-only strings while preserving accepted strings unchanged, including surrounding whitespace. Add `SchemaRepresentation.isNonBlankReviver` to reconstruct persisted checks.
