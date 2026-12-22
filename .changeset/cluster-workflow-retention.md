---
"effect": minor
---

Add `ClusterWorkflowEngine.retention` to delete a workflow's finished executions once they are older than a given age.

- Custom `MessageStorage` implementations must add `processedRequests`, which pages through completed requests by reply id, and `lockRequest`, which locks a stored request until the transaction ends.
