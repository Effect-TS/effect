---
"effect": patch
---

Fix `Yaml.parse` accepting two kinds of invalid documents. Plain scalars that start with an indicator that cannot start one, such as `a: @b` or `a: > text`, and empty flow sequence entries, such as `[a, , b]`, now fail instead of being read as text or `null`.
