---
"effect": patch
---

`VirtualList` with `followEnd` keeps following its end until the user scrolls away. The scroll event of its own scroll or of a clamp no longer reads content that grew before it as the user leaving the end. A scroll up while the content's size changes counts as a clamp when no wheel, touch, scrolling key or press on the scroller came just before it, it moved at most half the viewport, and no other did just before. A scroll request measures the gap to the end afresh. The list doesn't follow for a moment after a gesture's scroll up, which used to cancel a key's or a wheel's smooth scroll. A focus that Tab or an arrow key moves to an element the end doesn't show releases the follow until the user scrolls back to the end. A glide's step keeps the list's anchor, so a layout sync before its scroll event no longer takes the step back. `atEnd` stays `true` while it follows.
