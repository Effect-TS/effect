---
"effect": patch
---

Fix `Arbitrary.checkEffect` getting stuck at size zero when filtering inputs such as nonblank strings.

Speed up generation and shrinking of strings constrained by regular expressions by reusing the lengths a pattern can match.

Speed up generation of large records by tracking the keys already generated.
