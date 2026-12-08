---
"effect": patch
---

Keep `ToastProvider` timers running while focus is in a frame of the page, such as an iframe: moving focus into it blurs the window though the user is still on the page. While the timers are paused for a blur, focus that comes straight back into a frame of the page, which sends the window no `focus` event, resumes them.
