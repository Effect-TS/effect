---
"effect": patch
---

Avoid evaluating `subscriptions` twice when a `Component.provide` key changes on a component without queries. Subscriptions restart against the replacement `Layer` in their latest declared order.
