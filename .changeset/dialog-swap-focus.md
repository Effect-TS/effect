---
"effect": patch
---

Fix a modal `Dialog` focusing its popup instead of its first field when it opens as another modal `Dialog` closes, and return focus to the first dialog's trigger when it closes. A dialog with an `initialFocus` element opened from a `Menu`, `Select` or `Combobox` popup now returns focus to its trigger too.
