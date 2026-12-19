---
"effect": patch
---

Add an optional `onBefore(ast, recur)` hook to `Arbitrary.schema` for customizing generation and shrinking at individual schema nodes.
