---
"effect": patch
---

Fix `Ini.parse` to replace earlier scalar or array values with sections when their names match, including empty sections. Repeated sections continue to merge.
