---
"effect": minor
---

Fix `resume` not re-running an activity after `Activity.retry` gives up under `Workflow.SuspendOnFailure`. Resuming now starts the retry policy over.

Activity failures inside `DurableDeferred.into` and `DurableDeferred.raceAll` now also stay suspended until an explicit `resume`.

**Breaking:** under `SuspendOnFailure`, the workflow now suspends before handlers around `Activity.retry` run. To keep a fallback such as `Effect.catch`, remove the annotation from that workflow.
