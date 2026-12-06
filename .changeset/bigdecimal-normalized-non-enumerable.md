---
"effect": patch
---

Keep only `value` and `scale` enumerable on a `BigDecimal`, even after formatting or normalization. Recursive property walks such as Prisma argument cloning no longer encounter the cache's circular reference.
