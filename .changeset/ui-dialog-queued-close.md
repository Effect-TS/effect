---
"effect": patch
---

Prevent controlled `<dialog>` elements from reopening and dropping queued `close` events when an unrelated commit runs before the browser's `close` event fires.
