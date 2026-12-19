# Checking Effect.all

`@effect/tla` is a private workspace for manual verification. Normal test runs skip it.

```sh
nix develop -c pnpm --filter @effect/tla verify:all
nix develop -c pnpm --filter @effect/tla test:proofs
```

**The contract currently fails.** The first command checks the unmodified implementation, prints one report per driver and exits nonzero on any violation or incomplete check. The [Vitest suite](test/all.test.ts) checks the successful proofs, reproduces the three known violations by exact invariant and trace, and checks three negative controls. A green Vitest run means the evidence matches expectations. When a fix lands, move its case to the successful checks and require every history.

For a fast cross-check, run `nix develop -c pnpm --filter @effect/tla replay:all`. It executes each enumerated path directly in Node with fresh driver state and the same FIFO host assumption. It reports every failing path and exits nonzero on violations. Replay tests the listed paths only. TLA-ts also explores reachable transitions and checks them against that list.

## Counterexamples

Each trace below takes a single external action. The steps inside that action are synchronous calls in the real implementation. The checker stops each failing driver at its first violation. Its remaining histories are unverified.

1. [A pending task starts after failure](test/proofs/reentrantStart.driver.ts), `start(FALSE,FALSE)`. At concurrency two, A registers a callback. While B starts, it calls that callback with `fail("A")` and returns successfully. C executes a side effect even though A has already failed. The parent still reports A's failure.
2. [The parent finishes before cleanup](test/proofs/reentrantJoin.driver.ts), `start(FALSE,FALSE)`. B resumes A with the same failure while registering its own callback. B's interruption finalizer then waits for `release`. The parent has already failed while B is still pending. The invariant requires the parent to wait until B exits.
3. [An enumerable symbol field becomes an iterator](test/proofs/symbol.driver.ts), `start(1)`. The input is a record with a string key and an own `Symbol.iterator` key whose value is an Effect. The value is not callable. The iterable branch tries to call it and dies with a TypeError instead of collecting both fields.

For the first two traces, the flags select refill and discard. The first witness uses initial admission with collection enabled. Both also reproduce directly in Node when a previous success frees a slot and with discard enabled. The symbol case also reproduces at concurrency two. In [iterateConcurrentImpl](../effect/src/internal/effect.ts), a new child can run inside `forkUnsafe` before it is added to the tracked fibers. The sibling observer can therefore see an empty set during startup.

## Finite domains

The [drivers](test/proofs) import the checkout's Effect and Fiber modules. The [loader](test/proofs/sources.ts) reads the workspace once per worker or CLI invocation. Upstream `tla@0.0.22` compiles each driver with the reachable TypeScript, including Effect construction, suspension, the fiber interpreter and the scheduler paths exercised. No Effect primitive is supplied as an assumption. The results depend on the compiler's treatment of JavaScript and the checker's state fingerprints.

| Driver                                               | Maximal histories | Properties checked                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------- | ----------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Callbacks](test/proofs/all.driver.ts)               |                92 | Three tasks at concurrency two, both modes and discard settings. Every enabled success or typed failure, refill, start order, capacity, child exits, interruption by parent ID, delayed cleanup, single parent notification and ordered output.                                                                                                                                                                        |
| [Mixed record](test/proofs/mixed.driver.ts)          |                70 | Two suspended fields between synchronous effects, default sequential execution, two or unbounded, both modes and discard settings. Success, typed failure, defect or self-interruption at the next field. Checks admission, cancellation, key order and values.                                                                                                                                                        |
| [Collections](test/proofs/collections.driver.ts)     |                12 | Each option combination runs a fixed synchronous batch twice. Empty collections, singleton, duplicate effect, Set, custom iterable, tuple, records, ignored fields, symbols, own `__proto__` property, fresh outputs, typed failure and captured results. Getter timing is checked only with collection enabled.                                                                                                       |
| [Causes](test/proofs/causes.driver.ts)               |                28 | Four tasks at concurrency three. Typed failure, defect, external cancellation, cancellation during cleanup or inherited uninterruptibility. Every release order with an optional cleanup defect or second masked failure from child two. Checks child exits, joining, skipped fourth task and ordered parent reasons. Cause ordering and defect election describe current runtime behavior beyond the public contract. |
| [Default scheduler](test/proofs/scheduled.driver.ts) |                37 | Two tasks at concurrency two in default mode with collection enabled. Success and failure offers, cancellation and dispatch, including stale continuations. Conditional on the [FIFO host queue](test/proofs/immediates.ts).                                                                                                                                                                                           |

For example, `start(FALSE,FALSE) → finish(0,TRUE) → release(1)` starts two callbacks, fails the first, then completes the second's finalizer. The parent must still be pending before release and must then report precisely the original failure. The third task must never start.

The scheduler driver uses plain `runFork`. Each offered child executes 2,048 loop iterations, crossing the production operation budget once. A `step` runs the oldest immediate. In `start → finish(0,TRUE) → finish(1,TRUE) → step → step`, both children queue work. The first step fails child zero and interrupts child one. The stale second step must preserve both exits and the single parent notification.

## What exhaustiveness means

The [enumerators](test/proofs/cases.ts) specify legal event sequences independently of the implementation. The [checker](test/proofs/verify.ts) verifies compilation diagnostics and invariant registration, requires the queue to drain, then compares every reachable prefix and outgoing action against the expected histories. It ignores self-loops from disabled actions. Several histories can reach the same state. In the synchronous batch, several executions happen inside one action.

Negative controls remove sibling interruption, skip the suspension thunk or drop a saved continuation in isolated in-memory copies. Each must violate the expected property at the expected step.

The domains are separate. Their product, arbitrary task counts and user code, all possible interruption masks, repeated budget yields, timers, Promise microtasks and host event loop policies remain outside these checks. The checks establish safety at action boundaries and completion after the prescribed events. They cannot establish fairness or that an external callback will eventually run.
