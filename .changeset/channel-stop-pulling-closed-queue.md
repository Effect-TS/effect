---
"effect": patch
---

Fix concurrent `Stream` and `Channel` operators such as `merge`, `interruptWhen`, `mapEffect`, and `flatMap` continuing to pull their source after they ended or failed.
