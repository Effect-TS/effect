---
"effect": patch
---

Fix `DatePicker` in a `Dialog` asking the dialog to close on the same outside press or focus move that closes the picker. The picker now joins the shared dismissal stack, so the first one closes only the picker and the dialog stays open.
