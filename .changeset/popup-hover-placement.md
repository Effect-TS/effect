---
"effect": patch
---

Fix `Tooltip`, `Popover` and `PreviewCard` opening, closing and moving when they should not:

- Tooltips and hover popovers open once the pointer rests on the trigger, not while it crosses it, and stay open on its way to them.
- A tooltip closes once its trigger has left the page, stays closed after Escape when the window or a layer gives focus back, and shows until its exit has ended, with `data-starting-style`, `data-ending-style`, `holdExit`, `mounted` and `transitionStatus`.
- A tooltip inside another tooltip's trigger shows alone.
- A pointer that comes back while a popup closes opens it at once.
- A popup starts on the side it flipped to, stays there with `keepSide`, follows content that loads late, keeps its edge at the anchor while it resizes, and stays where it is once its anchor is gone.
- The trigger of a modal `Popover` takes the pointer.
