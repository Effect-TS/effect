# Effect verification tests

`@effect/tla` is a private, test-only workspace package. [The test file](test/all.test.ts) runs both Effect.all proofs and checks their results. The [proofs](test/proofs) use the upstream `tla@0.0.22` compiler and model checker. The [verification helper](test/proofs/verify.ts) runs the drivers and checks required traces through the checker's `stateGraph` callbacks.

The proofs run manually. The workspace Vitest projects and recursive test scripts skip them. Run either command from the repository root. The second command prints the evidence for both proofs and the expected counterexamples for their negative controls.

```sh
nix develop -c pnpm --filter @effect/tla test:proofs
nix develop -c pnpm --filter @effect/tla verify:all
```

## Checking Effect.all

The [driver](test/proofs/all.driver.ts) imports `effect/Effect` and `effect/Fiber` directly. The repository type-checks the drivers with `pnpm check`. The [source loader](test/proofs/sources.ts) reads the Effect manifest and TypeScript sources once per test worker or CLI invocation. Both proofs share this in-memory snapshot. Host assumptions and mutations use a shallow copy of the file map, so each run keeps its overrides local. TLA-ts resolves the package exports and compiles each distinct driver and source combination separately. There are no replacement modules for Effect primitives or the fiber runtime. The check includes the implementations of `suspend`, `callback`, `runFork`, and the fiber interpreter on the paths the driver reaches.

The driver supplies external events. For example, one required trace takes these steps.

1. `start(FALSE,FALSE)` constructs three callback effects and passes them to `Effect.all` with concurrency two, default mode and collection enabled. The driver checks that construction registered no tasks. It calls `runFork` and observes tasks 0 and 1 registering.
2. `finish(0,TRUE)` resumes task 0 with `Effect.fail(-1)`. Task 1's interruption finalizer registers a second callback. The driver checks that task 2 never starts and that the parent is still pending.
3. `release(1)` completes that finalizer. The driver checks for an interruption in task 1's exit and the original typed failure in the parent's exit.

Five required traces cover both modes and both discard settings. Invariants check capacity and start order, interruption and cleanup, parent completion, and input-ordered values or captured results. With discard enabled a successful parent must return `undefined`. Two additional runs deliberately remove sibling interruption or skip the thunk in `suspend` in memory. The command requires both changes to violate their expected invariants.

This first driver treats each external event as one action. It excludes synchronous task completion, external parent cancellation, forced scheduler yields, defects, competing failures during cleanup and custom interruption masks.

## Checking the default scheduler

The [second driver](test/proofs/scheduled.driver.ts) calls `runFork(program)` with two callback effects at concurrency two in default mode with collection enabled. It supplies no scheduler or budget override. The production `MixedScheduler` decides when to yield, and its dispatcher queues and runs the saved work.

The only declared assumption is [the immediate queue](test/proofs/immediates.ts). It installs FIFO `setImmediate` and `clearImmediate` inside the checker before calling `runFork`. The report marks the result as `conditional` on that host behavior. The process running the checker keeps its own globals.

- `finish(i, bad)` resumes child i with a loop of 2,048 successful Effect instructions followed by a success or typed failure. The driver checks that the loop stops partway through and the dispatcher schedules a host callback.
- `step` runs the oldest pending immediate. A live child must finish the loop. A stale callback must leave an interrupted child's progress unchanged.
- `cancel` interrupts the parent at any action boundary before it completes.

For example, `start → finish(0,TRUE) → finish(1,TRUE) → step → step` queues work for both children. The first immediate lets child 0 fail. The parent must report its error and child 1 must exit interrupted. The second immediate must preserve both exits and the single parent notification.

[A separate enumerator](test/proofs/scheduled.ts) generates all 37 maximal event sequences for this FIFO model, excluding disabled actions. The harness requires every sequence in the graph. A negative control removes the call that resumes a saved instruction in memory. The child exit check must fail after `start → finish(0,FALSE) → step`.

This model lets external events occur between immediate callbacks. It does not model Node event loop phases, timers, Promise microtasks or other host APIs. Each offered workload crosses the operation budget once. The scheduler check excludes yields during registration and cleanup, and runs separately from the first driver's delayed cleanup, third task, result mode and discard cases. Both checks rely on TLA-ts semantics. Neither establishes fairness or eventual progress.
