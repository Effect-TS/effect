---
"effect": minor
---

Add workflow execution retention for `ClusterWorkflowEngine` (`ClusterWorkflowEngine.retention` and `ClusterWorkflowEngine.pruneCompleted`), along with `MessageStorage.processedRequests` and `MessageStorage.deleteProcessedAddress`.

- `ClusterWorkflowEngine.retention` registers a cluster singleton that prunes settled executions older than the configured retention (clamped to at least 20 seconds so resident workflow and `DurableClock` entities evict before deletion) while keeping suspended executions and children whose non-detached parent has not settled.
- `ClusterWorkflowEngine.pruneCompleted` prunes up to `limit` settled executions for a workflow in a single call, removing their workflow messages, replies, and matching `DurableClock` rows atomically.
- Custom `MessageStorage` and `MessageStorage.Encoded` implementations must add `processedRequests` and `deleteProcessedAddress`.
