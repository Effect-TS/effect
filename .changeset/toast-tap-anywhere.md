---
"effect": patch
---

Add `tapExpands` to `ToastProvider`: with `"any"`, any tap in the viewport expands the stack, as a phone's mouse events after a tap expand sonner's. A tap on a control counts too, so the stack stays open after its toast closes while two or more show, and a tap on a lone toast holds it open, its timer paused, until a tap outside or it closes. A pen's tap counts as a finger's, and only a tap outside, not a scroll or a drag, ends tap expansion. `"stack"` keeps today's rule.
