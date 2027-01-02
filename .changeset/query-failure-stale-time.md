---
"effect": patch
---

Widen Effect UI's `Query.StaleTime` callback to receive settled `Failure` results on fallible queries so typed failures can be cached for a computed duration; narrow on `result._tag` before reading `result.value`.
