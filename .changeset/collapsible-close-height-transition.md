---
"effect": patch
---

Fix `Collapsible` snapping its height to `0` on close under `HtmlScheduler` load by waiting for the measured panel size to commit to the DOM before starting the ending transition.
