---
"effect": patch
---

Fix `Stream.race` and `Stream.raceAll` hiding failures from recovery operators and `Stream.toAsyncIterable` when another stream is empty.
