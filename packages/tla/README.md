# Bounded verification with TLA-ts

This private workspace contains two independent proofs. Run either checker to print counterexamples, or run both as manual Vitest assertions. Each fails on a violation or incomplete exploration.

```sh
nix develop -c pnpm --filter @effect/tla verify:runtime
nix develop -c pnpm --filter @effect/tla verify:all
nix develop -c pnpm --filter @effect/tla test:proofs
```

## Fiber runtime

The [runtime driver](test/proofs/runtime.driver.ts) calls `runFork(callback(...))` on the unmodified checkout compiled by TLA-ts. The environment supplies signals. The runtime handles registration, suspension, resumption, interruption, finalization and observer delivery. Expected results come from the order of external events.

At registration, the callback can succeed immediately, fail immediately or leave the fiber suspended. Cancellation cleanup can finish immediately or wait for acknowledgement. For all six combinations the checker explores every enabled ordering of one success signal, one failure signal, one interrupt, an observer subscription and its removal, and acknowledgement when needed. It continues sending outstanding signals after exit. A separate observer stays registered throughout.

The checker tests these properties after every action.

- The callback registers once. The first completion or interruption wins. Polling preserves the result, including the error or interrupting fiber ID.
- Only an interrupt that wins starts cleanup. Cleanup runs once and the fiber stays pending until cleanup completes.
- Observers see the published exit exactly once. Registration after exit delivers it immediately. Removal before exit suppresses delivery.

This covers a single interruptible callback with successful cancellation cleanup. It excludes arbitrary continuation stacks, scheduler preemption, multiple interrupt requests, user-defined masking, failing cleanup, nested fibers and eventual delivery of external events.

## Effect.all under an assumed child fiber contract

### What runs

The [driver](test/proofs/all.driver.ts) calls `runFork(all(inputs, { concurrency: 2, discard }))` with three distinct, opaque inputs. The inputs are ordinary effects so the real implementation takes the child fork path. Evaluating an input body violates the boundary.

The [source loader](test/proofs/sources.ts) reads the checkout into TLA-ts's virtual filesystem and redirects the definition of `forkUnsafe` to the [child contract](test/proofs/fiber.ts). The coordinator, parent interpreter, Effect primitives and Exit constructors come from the checkout. The contract handles only immediate, detached child forks with inherited interruptibility. No scheduler, application programs or resource interactions are generated.

### What is assumed

Each child has at most one exit. A registered observer runs synchronously when the child exits. Registering after exit notifies the observer immediately. The child records the first interrupt request and ends with an interrupt from that fiber, either immediately or upon acknowledgement. The contract never decides which inputs to start, which siblings to interrupt or when to complete the parent.

### What TLA-ts chooses

1. Three `choose(self, sibling)` actions assign behavior by input index. Values 0, 1 and 2 mean stay pending, succeed and fail. An existing sibling may finish **inside** the fork call before the new child returns. The first input has no sibling. A sibling choice with no pending target has no effect.
2. `start(discard, immediateCleanup)` runs the parent. TLA-ts explores all 3 × 9 × 9 × 2 × 2 = 972 startup configurations. This includes choices for inputs the coordinator may never start.
3. At each subsequent boundary, any pending child can `finish(index, bad)` with success or typed failure. An interrupted child awaiting cleanup can only `acknowledge(index)`.

Choosing behavior before startup allows nested synchronous calls on the same JavaScript stack. The [checker](test/proofs/verify.ts) continues after violations, retains the first reported trace per invariant and requires the state queue to drain. It checks the startup count and compares the number of distinct outgoing action labels at each state with the number enabled by the contract. It ignores self-loops from disabled actions.

### What is checked

Each input starts at most once. The coordinator fills available slots without exceeding two, stops admission on failure and requests interruption of live siblings using the parent ID. The parent must remain pending until all started children exit, notify once, and return input-ordered values, discarded success or the observed typed failures without sibling interrupts.

The check is exhaustive within these choices. Applying it to concrete programs requires a separate argument that their observable fiber behavior fits the contract. This check excludes other input sizes, other concurrency limits, result mode, already-completed Exit inputs, records, defects, masking, external parent cancellation, cleanup failures and arbitrary scheduler behavior. It checks completion after the supplied events. It cannot guarantee eventual delivery or fairness.
