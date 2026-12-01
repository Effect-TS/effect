---
"effect": patch
---

Add `Router.unsettled` to `effect/ui` to defer navigation settlement, including scrolling, focus and announcements, while a component holds the subscription. URL and history updates continue as usual.
