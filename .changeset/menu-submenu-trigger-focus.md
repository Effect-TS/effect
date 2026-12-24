---
"effect": patch
---

Fix `Menu` leaving focus on a submenu item the pointer has moved off, so Enter no longer picks an item that isn't highlighted. Moving back onto the submenu's trigger focuses the trigger, or the parent menu's filter input. A submenu also closes when typing in the parent's filter hides its trigger.
