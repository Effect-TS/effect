---
"effect": minor
---

Fix `resume` not re-running an activity after `Activity.retry` gives up under `Workflow.SuspendOnFailure`. Once the policy gives up, the effect now runs one more time outside it. A failed activity in that attempt suspends the workflow, and each `resume` runs the attempt again.

Activity failures inside `DurableDeferred.into` now also stay suspended until an explicit `resume`.

**Breaking:** under `SuspendOnFailure`, `Activity.retry` runs one attempt more than its policy allows, even when `while` or `until` stops it, and the workflow suspends before handlers around `Activity.retry` run. To keep a fallback such as `Effect.catch`, remove the annotation from that workflow.
