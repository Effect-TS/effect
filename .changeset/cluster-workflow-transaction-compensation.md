---
"effect": patch
---

Fix `ClusterWorkflowEngine` to roll back failed `WithTransaction` activities and prevent spurious compensation and deadlocks during entity rebuilds.
