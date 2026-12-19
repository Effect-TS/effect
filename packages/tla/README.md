# @effect/tla

Use this experimental Node package to check a TypeScript caller under explicit assumptions about its dependencies. The checker enumerates the reachable graph of a finite driver. Each result applies to that driver, its input domains, its observation mapping and the supplied module bindings.

## Run the Effect.all example

From the repository root run

```sh
nix develop -c pnpm --filter @effect/tla verify:all
```

[The example](examples/all.ts) reads the checkout on every run. It selects complete declarations for `all`, `forEach`, `resolveConcurrency`, `iterateConcurrentImpl`, `forEachConcurrent`, `dual` and `identity`. The compiler sees their original text in virtual modules. The public `Effect.all` binding points to this internal `all`. Selection omits surrounding module initialization and types. Review the synthetic imports when the source changes.

[The driver](examples/all.model) starts three suspended tasks at concurrency two, in both modes and both discard settings. It chooses which live task exits next with success or typed failure. Checks cover capacity and input order, stopping new starts on failure, requesting sibling interruption, waiting for the last observer before resuming, and indexed values or discarded output. Four required traces exercise cancellation, refilling capacity, out-of-order completion and failure collection.

[The runtime contract](examples/runtime.model) supplies deferred suspension, callback registration, fork and one observer per task. Interrupt requests mark a task. A later completion delivers its interrupted exit. Signed integers encode successes and captured typed failures. The adapter exposes the output passed to `as`. It assumes no synchronous exits, parent cancellation, observer reentry, defects, interruption masking or competing failures during cleanup. The model omits sequential execution, records, arbitrary iterables, real Result and Cause objects, and liveness. The runtime contract remains open.

An independent driver checks the real concurrency resolver for inputs 0 through 3. The harness also reruns the caller with that implementation. As a negative control it removes the production interruption call in memory. The command requires a counterexample where one task fails and its sibling receives no request.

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
