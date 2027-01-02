---
"effect": patch
---

Fix closing a `Pool` releasing a newly acquired item while a borrower was still using it, and leaking items when it closed during an acquisition, and make closing a scope wait for an `Effect.forkIn` or `Effect.forkScoped` fiber that started the close with `startImmediately`.
