---
"effect": minor
---

Add page scroll and viewport resize events to `HtmlSubscription.onWindow`, carrying page offsets and viewport dimensions. `TestGlobalEvents.fire` and `HtmlScene.fireWindow` support both events with payload fields defaulting to zero.
