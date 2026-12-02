---
"effect": patch
---

Match URL attribute names ASCII case-insensitively in `effect/ui` so uppercase and mixed-case SVG attributes (such as `HREF`, `XLINK:HREF`, `TO`, `FROM`, `BY`, and `VALUES`) cannot bypass `javascript:` or `vbscript:` filtering while preserving permitted SVG attribute spelling.
