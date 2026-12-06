---
"effect": patch
---

Keep the `BigDecimal` normalization cache non-enumerable so formatting or normalizing a decimal no longer breaks recursive property walks such as Prisma argument cloning.
