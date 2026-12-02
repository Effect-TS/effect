---
"effect": patch
---

Ring a modal `Dialog`'s focus when a menu item picked with a key opens it after a pointer open: the menu meant to give its trigger a ring as the key closed it, but the dialog had already made the page inert, so the dialog now gives that ring to its own focus.
