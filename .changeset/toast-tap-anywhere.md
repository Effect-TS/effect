---
"effect": patch
---

A finger or pen tap anywhere in the `ToastProvider` viewport now keeps toasts expanded and pauses dismissal timers, including taps on buttons or a lone toast. Tap expansion ends when any pointer presses outside the viewport, the last toast closes or `limit` becomes 0.
