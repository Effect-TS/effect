---
"effect": patch
---

`Context.add` reuses an existing overlay slot when replacing a service, avoiding a full service-map copy even at the overlay limit.
