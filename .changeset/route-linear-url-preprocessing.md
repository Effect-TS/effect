---
"effect": patch
---

Fix `Route` URL resolution taking quadratic time on paths with many trailing slashes or queries with many repeated keys.
