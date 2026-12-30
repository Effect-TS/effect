---
"effect": patch
---

Fix `Pool.reserve` leaving borrowers waiting below `max` after the item's lease closes, and opening extra items when the item is shared or invalidated.
