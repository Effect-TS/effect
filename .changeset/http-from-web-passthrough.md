---
"effect": patch
---

`HttpServerResponse.toWeb` now reuses an unread, unlocked `fromWeb` body when no abort signal is supplied, avoiding conversion through an Effect stream. It also cancels `fromWeb` bodies when the outgoing response omits them.
