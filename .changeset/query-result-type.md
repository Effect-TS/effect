---
"effect": patch
---

Add `Query.Result<R>` to `effect/ui` for a query's `AsyncResult` type, and move `Args`, `Success` and `Error` to the top of the `Query` module so they read `Query.Args<R>`, `Query.Success<R>` and `Query.Error<R>`.
