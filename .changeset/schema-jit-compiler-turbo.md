---
"effect": patch
---

Optimize SchemaJITCompiler and SchemaAOTCompiler codegen and runtime (non-generator array runtime, eager encoding failures, precomputed excess-key checks, inline NullOr/optional/tagged/oneOf unions, inline built-in & numeric checks, inline constructor defaults, cyclic recursion, and key-transforming records).
