---
"effect": patch
---

Use `MessageLog.fanout` to register mounted browser roots with each layer's `BrowserHost.Controllables`; attached DevTools also receives roots and log entries alongside your app's registries and logs. In tests, look up a mounted child by its logged instance number with `TestHost.Root.instance` (or `Renderer.instance`), then run the returned handle's `dispatch` effect to send it a message without a DOM.
