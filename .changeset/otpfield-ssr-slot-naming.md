---
"effect": patch
---

Name `OTPField` slots `2..N` by their position text during SSR when `id` is set and no group label is present yet, while leaving slot 1 for an external `<label for={id}>`.
