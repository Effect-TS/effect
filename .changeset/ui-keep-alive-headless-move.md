---
"effect": patch
---

Fix `effect/ui` keep-alive duplicate-write crash when a headless component re-runs its view closure independently and moves a kept child more than once without re-rendering its author.
