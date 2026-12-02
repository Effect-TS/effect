---
"effect": patch
---

Tapping a toast in a `ToastProvider` stack of two or more visible, non-closing toasts now expands the stack and pauses dismissal timers. Tap expansion ends when a touch lands outside the viewport or fewer than two non-closing toasts fit within the provider's limit.
