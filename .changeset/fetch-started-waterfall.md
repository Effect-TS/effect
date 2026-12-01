---
"effect": patch
---

`effect/ui/MessageLog` now shows whether a fetch started without a cached success (`empty`) and which component's watch or `$.loadMore` started it (`watcher`). Watch fetches retain their render's `causedBy` when updates are batched.
