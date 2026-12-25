---
"effect": patch
---

Fix `Menu` and `NavigationMenu` losing the pointer, the keyboard and the filter in these cases:

- A pointer that rests on what lies beside an open menu, card or tooltip reaches it.
- A press that slips a few pixels off the trigger opens the menu.
- A screen reader's press opens the menu once. `pointerType` is `""` for the mouse events of such a press.
- The Enter that opened a menu picks nothing while it is held.
- Space follows a link item.
- A menu keeps the `aria-label` of its popup.
- A submenu waits for its `closeDelay` when the pointer goes to another item.
- A pointer that comes back while the menu closes opens it at once.
- The arrow keys return from the items to the filter, Enter in the filter picks no item the pointer has left, and the filter waits for composed text and takes no focus on hover or touch.
- The highlight and focus stay when the highlighted item is removed.
- The arrow keys move between the links of a `NavigationMenu` panel.
