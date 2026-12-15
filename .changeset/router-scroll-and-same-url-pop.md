---
"effect": patch
---

Add `{ scroll: false }` to `Router.navigate` to skip automatic scrolling while still saving and restoring scroll positions on back and forward, and restore positions when traversing between history entries whose printed URLs match.
