---
"effect": patch
---

Fix `ConfigProvider.fromEnv` not finding structs, records, and arrays under path segments that contain `_`, such as `"MY_APP"`.
