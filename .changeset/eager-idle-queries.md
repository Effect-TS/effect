---
"effect": patch
---

Add `refetchOnInvalidate` to start refetching idle Effect UI queries on invalidation, independently of `clearOnInvalidate`. An unwatched `loadMore` held by an optimistic patch now reloads an invalidated list instead of appending to its old pages.
