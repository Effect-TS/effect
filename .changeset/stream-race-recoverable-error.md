---
"effect": patch
---

Fix `Stream.race` and `Stream.raceAll` failing with an error that `Stream.catch` and other recovery operators could not handle when another stream was empty.
