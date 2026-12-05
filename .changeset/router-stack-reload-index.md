---
"effect": patch
---

Fix `RouterStack.follow` after reloading on a later browser history entry: Back now unmounts the popped screen, and Replace updates the current screen without growing the stack.
