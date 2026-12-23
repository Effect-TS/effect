---
"effect": patch
---

Fix `McpServer` buffering notifications such as `notifications/resources/updated` without a bound when they are sent faster than they are delivered.
