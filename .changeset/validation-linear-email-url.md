---
"effect": patch
---

Make `Validation.Rule.email()` and `Validation.Rule.url({ requireProtocol: false })` reject long malformed values in linear time while preserving the accepted inputs.
