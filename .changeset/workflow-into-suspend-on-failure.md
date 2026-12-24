---
"effect": patch
---

Fix a workflow under `Workflow.SuspendOnFailure` re-running a failed activity inside `DurableDeferred.into` on an automatic wake instead of staying suspended until `resume`.
