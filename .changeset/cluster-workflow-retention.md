---
"effect": minor
---

Add `ClusterWorkflowEngine.retention` to delete a workflow's finished executions once they are older than a given age.

- Custom `MessageStorage` implementations must add `processedRequests`, which pages through completed requests by reply id.
- Custom `MessageStorage` implementations must also support the new `expectedRequestId` option of `clearAddress`, which clears nothing unless that request is still stored. Ignoring it still compiles, but retention could then delete a new execution that reuses an idempotency key.
- Deleting messages from SQL storage no longer uses up MySQL's prepared statement limit, and SQL Server now finds an entity's messages by index instead of scanning the table.
