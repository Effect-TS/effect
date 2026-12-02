---
"effect": patch
---

Add `tapExpands` to `ToastProvider`: with `"any"`, any tap in the viewport expands the stack, as a phone's mouse events after a tap expand sonner's. A tap on a control counts too, so the stack stays open after its toast closes while two or more show, and a tap on a lone toast holds it open, its timer paused, until a touch outside or it closes. `"stack"` keeps today's rule.
