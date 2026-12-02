---
"effect": patch
---

`MessageLog.fanout` now offers each mounted root to every Layer's `BrowserHost.Controllables`, an attached DevTools keeps working beside an app's own `MessageLog` and `Controllables`, and `Renderer.instance` and `TestHost.Root.instance` send a message to a child by its instance number without a DOM.
