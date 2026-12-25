---
"effect": patch
---

Fix swipes of `Drawer`, `Toast` and `Swipe` jumping, stopping short and dismissing too much:

- A swipe goes on from where it grabs an element in transition, and a `Toast` or `Swipe` pulled back is not dismissed.
- `--drawer-snap-point-offset` is below 0 for a `Drawer` that swipes `up`.
- A touch swipes a `Drawer` at the edge of right-to-left and reversed content, counts from where it began, and scrolls a viewport around the popup.
- `--drawer-swipe-strength` reaches the backdrop, `--drawer-swipe-progress` the drawers below, and a drawer keeps its `--drawer-height` under another.
- A press on a `summary` opens its details.
- `ToastProvider` gives focus back to the page after a press on Close and after F6, measures a toast that grows, and keeps `--toast-frontmost-height` while the front toast leaves.
- Exits written as keyframes end without a flash in WebKit.
