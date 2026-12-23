---
"effect": minor
---

Fix `resume` not re-running an activity after `Activity.retry` gives up under `Workflow.SuspendOnFailure`. Resuming now starts the retry policy over.

**Breaking:** under `SuspendOnFailure`, the workflow now suspends before handlers around `Activity.retry` run. To keep a fallback such as `Effect.catch`, remove the annotation from that workflow.
