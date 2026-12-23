---
"@effect/ui-native": patch
---

`KeyboardAvoidingView` with `behavior: "position"` now follows the keyboard as it slides on Android, keeps the view's own `position` and offsets, moves far enough in a `Modal`, and accepts a `topLimit`. `Keyboard` now sees a keyboard that opened before its first use.
