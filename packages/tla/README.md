# @effect/tla

Use this experimental Node package to check a TypeScript caller under explicit assumptions about its dependencies. The checker enumerates the reachable graph of a finite driver. Each result applies to that driver, its input domains, its observation mapping and the supplied module bindings.

## Run the Effect.all example

From the repository root run

```sh
nix develop -c pnpm --filter @effect/tla verify:all
```

[The example](examples/all.ts) bundles the public exports from the current checkout with Rolldown. TLA-ts compiles that bundle together with [the driver](examples/all.model). There are no replacement modules for Effect primitives or the fiber runtime. The check includes the implementations of `suspend`, `callback`, `runFork`, and the fiber interpreter on the paths the driver reaches.

The driver supplies external events. For example, one required trace takes these steps.

1. `start(FALSE,FALSE)` constructs three callback effects and passes them to `Effect.all` with concurrency two, default mode and collection enabled. The driver checks that construction registered no tasks. It calls `runFork` and observes tasks 0 and 1 registering.
2. `finish(0,TRUE)` resumes task 0 with `Effect.fail(-1)`. Task 1's interruption finalizer registers a second callback. The driver checks that task 2 never starts and that the parent is still pending.
3. `release(1)` completes that finalizer. The driver checks for an interruption in task 1's exit and the original typed failure in the parent's exit.

Five required traces cover both modes and both discard settings. Invariants check capacity and start order, interruption and cleanup, parent completion, and input-ordered values or captured results. With discard enabled a successful parent must return `undefined`. Two additional runs deliberately remove sibling interruption or skip the thunk in `suspend` in memory. The command requires both changes to violate their expected invariants.

This first driver treats each external event as one action. It excludes synchronous task completion, external parent cancellation, forced scheduler yields, defects, competing failures during cleanup and custom interruption masks.

## Checking the default scheduler

The [second driver](examples/scheduled.model) calls `runFork(program)` with two callback effects at concurrency two in default mode with collection enabled. It supplies no scheduler or budget override. The production `MixedScheduler` decides when to yield, and its dispatcher queues and runs the saved work.

The only declared assumption is [the immediate queue](examples/immediates.model). It installs FIFO `setImmediate` and `clearImmediate` inside the checker before importing the application. The report marks the result as `conditional` on that host behavior. The process running the checker keeps its own globals.

- `finish(i, bad)` resumes child i with a loop of 2,048 successful Effect instructions followed by a success or typed failure. The driver checks that the loop stops partway through and the dispatcher schedules a host callback.
- `step` runs the oldest pending immediate. A live child must finish the loop. A stale callback must leave an interrupted child's progress unchanged.
- `cancel` interrupts the parent at any action boundary before it completes.

For example, `start → finish(0,TRUE) → finish(1,TRUE) → step → step` queues work for both children. The first immediate lets child 0 fail. The parent must report its error and child 1 must exit interrupted. The second immediate must preserve both exits and the single parent notification.

[A separate enumerator](examples/scheduled.ts) generates all 37 maximal event sequences for this FIFO model, excluding disabled actions. The harness requires every sequence in the graph. A negative control removes the call that resumes a saved instruction in memory. The child exit check must fail after `start → finish(0,FALSE) → step`.

This model lets external events occur between immediate callbacks. It does not model Node event loop phases, timers, Promise microtasks or other host APIs. Each offered workload crosses the operation budget once. The scheduler check excludes yields during registration and cleanup, and runs separately from the first driver's delayed cleanup, third task, result mode and discard cases. Both checks rely on Rolldown and TLA-ts semantics. Neither establishes fairness or eventual progress.

## Check another caller

```ts
import { verify } from "@effect/tla"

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

## Upstream

The [refinement graph code](src/internal/refinement.ts) forks the graph collection portion of [TLA-ts](https://github.com/aidenybai/tla-ts/blob/9f854231847081260d692e3e407ce68eb5159cdd/packages/tla-ts/src/typescript/spec/refinement.ts) under its [modified license](LICENSE.tla-ts), which requires prior written permission for specified AI uses and certain commercial offerings. The compiler and model checker come from the pinned `tla` package. This fork retains action labels and tracks sets of compatible states across entire prefixes to avoid combining incompatible histories.
