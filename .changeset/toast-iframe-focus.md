---
"effect": patch
---

Keep `ToastProvider` timers running while focus is in an embedded iframe, and expose optional `within` (`document.hasFocus()`) on `HtmlSubscription.onWindow("blur")`.
