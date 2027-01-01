---
"effect": minor
---

Send non-persisted cluster entity requests to the next owner when their entity stops, instead of interrupting the caller.

### Breaking changes

This reverses the documented contract of `ClusterSchema.InterruptOnTermination`, "Non-persisted requests receive an interrupt exit".

- An interrupted non-persisted handler runs again on the next owner, and a stream starts again from the beginning. Make these handlers safe to repeat, as was already needed after `RunnerUnavailable`.
- Callers that relied on the interrupt to notice a shard move now keep waiting for the next owner. Use `Effect.timeout` to limit the wait.
- If the caller's own runner is shutting down, the request fails with `EntityNotAssignedToRunner`. Handle that error instead of an interrupt.

Once a non-persisted call with `discard: true` succeeds, its request is still not sent again if the entity stops later. Until then it can be sent again: if the runner stops or disconnects before its acknowledgement reaches the caller, the request can run twice, even if the entity had already accepted it.

Also fix a new activation of an entity losing its explicit cancellations of persisted requests while the previous activation at the same address was still cleaning up.

Also stop interrupting callers, including callers of persisted requests, when a remote runner shuts down while it is still serving their call. This is now handled like `RunnerUnavailable`.
