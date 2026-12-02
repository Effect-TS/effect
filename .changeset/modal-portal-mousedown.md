---
"effect": patch
---

Keep focus in a modal `Dialog` when a press lands in its portal outside the popup and nothing focusable is around the portal, as after a long press on a phone: the press's `mousedown` would otherwise move focus to the body, which the modal doesn't take back.
