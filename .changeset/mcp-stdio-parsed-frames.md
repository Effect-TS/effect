---
"effect": patch
---

Fix `McpServer` changing numbers in tool arguments sent over stdio or in HTTP batches: `-0` is preserved, and overflowing numbers such as `1e400` are rejected instead of becoming `null`.
