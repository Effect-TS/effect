---
"effect": patch
---

Fix `Validation.Rule.email()` and `Validation.Rule.url({ requireProtocol: false })` taking quadratic time to reject long malformed values.
