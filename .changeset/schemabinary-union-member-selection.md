---
"effect": patch
---

Fix `SchemaBinary` encoding for overlapping union members and inherited properties. Property lookup now follows the schema's rules, including requiring own properties for names in `Object.prototype`.
