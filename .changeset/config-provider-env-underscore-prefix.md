---
"effect": patch
---

Fix `ConfigProvider.fromEnv` and `fromEnvRecord` not finding nested config under a path segment that contains `_`, such as `MY_APP`.
