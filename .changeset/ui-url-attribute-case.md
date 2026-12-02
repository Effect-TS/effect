---
"effect": patch
---

Fix `effect/ui` URL filtering so uppercase and mixed-case SVG attributes cannot bypass `javascript:` and `vbscript:` checks. Matching ignores ASCII case while preserving the spelling of permitted SVG attributes.
