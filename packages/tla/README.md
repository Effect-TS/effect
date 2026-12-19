# Effect verification tests

`@effect/tla` is a private, test-only workspace package. The [proofs](test/proofs) use the upstream `tla@0.0.22` compiler and model checker. The [test harness](test/harness.ts) supplies finite drivers and checks required traces through the checker's `stateGraph` callbacks.

Run the tests from the repository root. The second command prints the evidence for both proofs and the expected counterexamples for their negative controls.

```sh
nix develop -c pnpm --filter @effect/tla test
nix develop -c pnpm --filter @effect/tla verify:all
```

## Checking Effect.all

The [driver](test/proofs/all.driver.ts) imports `effect/Effect` and `effect/Fiber` directly. The repository type-checks the drivers with `pnpm check`. For verification, the [source loader](test/proofs/sources.ts) copies the workspace package manifest and TypeScript sources into TLA-ts’s in-memory filesystem. TLA-ts resolves the package exports and compiles the driver and its dependencies. This also lets the negative controls modify a source file in memory without touching the checkout. There are no replacement modules for Effect primitives or the fiber runtime. The check includes the implementations of `suspend`, `callback`, `runFork`, and the fiber interpreter on the paths the driver reaches.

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

## Adding a proof

Place new proofs under `test/proofs` and add a Vitest test that checks the evidence. This example uses a small caller with one assumed dependency.

```ts
import { verify } from "../harness.ts"

const evidence = await verify({
  files: {
    "client.ts": "import { price } from \"./price.ts\"; export const charge = (n: number) => price(n) + 1"
  },
  driver: `
    import { charge } from "./client.ts"
    let receipt = 0
    export const buy = (n: 1 | 2) => { receipt = charge(n) }
    export const bounded = () => receipt >= 0 && receipt <= 5
  `,
  boundaries: {
    "price.ts": { contract: "export const price = (n: number) => n * 2" }
  },
  invariants: ["bounded"],
  witnesses: [["buy(1)"], ["buy(2)"]]
})
```

Use source strings read from disk for whole modules. For same-file dependencies, `select(source, names)` preserves individual declarations in source order. Check the supplied bindings, including any side effects of omitted code. Model environmental choices as action parameters. A single deterministic stub covers only the behavior it implements. Include every permitted outcome that could affect the claim. Surface exceptions as explicit driver failures, since TLA-ts can omit throwing actions. Keep every state variable bounded.

## Read the evidence

- **conditional** means every completed check passed with open dependencies.
- **checked** means the declared dependencies were all checked in this finite context.
- **failed** includes an invariant counterexample or a concrete observation trace outside the contract.
- **inconclusive** covers incomplete searches, checker errors and missing witness paths. Invalid inputs, compiler errors and skipped exports reject verification.

Supply a boundary's `implementation` to check it. The harness substitutes one dependency at a time in declaration order and checks the caller again. Each concrete trace prefix must have a matching contract prefix with the same action signatures and formatted driver state. Expose values and errors in driver variables. Hidden module state still distinguishes graph nodes. Only signatures listed in `stutters` may skip a contract step while preserving observations.

A boundary can also supply a separate `lemma` problem that imports that boundary by its path. The harness injects the same contract and implementation into the lemma, checks its dependencies recursively and records the result. The caller check still runs because a separate driver may cover different inputs. An open nested dependency keeps the result conditional. This is bounded safety checking. It cannot turn an isolated provider check into a universal theorem for all callers.

Save the result as JSON. `replay(problem, artifact)` reruns verification and rejects a mismatched report. The fingerprints bind the driver, virtual files, required properties, traces, stuttering policy, Node version and pinned TLA-ts version. Validating reports requires rerunning the checker.
