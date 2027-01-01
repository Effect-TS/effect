---
"effect": minor
---

Add `executions` to workflows, which streams a workflow's stored executions newest first with their encoded payloads and results.

- Custom `MessageStorage` implementations must add `requests`, which pages through an entity type's requests by request id, each with its last reply.
- `WorkflowEngine` services built without `WorkflowEngine.makeUnsafe` must add `executions`.
- `Workflow.ResultEncoded` now types a suspended result's `cause` as its encoded form.
