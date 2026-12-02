---
"effect": patch
---

Fix `MessageLog` encoding so cyclic references in `Schema.Any` values appear as placeholders in DevTools. Serializable sibling fields and subsequent batch entries still reach DevTools.
