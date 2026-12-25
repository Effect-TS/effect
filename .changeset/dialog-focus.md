---
"effect": patch
---

Fix `Dialog`, `AlertDialog`, `Drawer` and `Popover` closing on a touch that slides away and losing focus:

- A touch on the dialog's own backdrop closes it on the tap, not as the finger lands.
- Focus goes to the control beside an opener that is gone, and to the popup when the focused control turns disabled.
- A dialog opens with focus on a control that is in sight, or on its popup.
- A dialog that isn't modal closes when focus enters an iframe.
- A menu around a dialog leaves it the keys typed in it.
