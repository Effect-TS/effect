# Inductive proofs for Effect.all

This private workspace proves properties of the checkout’s TypeScript implementation. Run the proof or the full proof and regression suite from the repository root.

```sh
nix develop -c pnpm --filter @effect/tla prove:all
nix develop -c pnpm --filter @effect/tla test:proofs
```

## Effect.all source proof

`prove:all` follows the public export through the implementation’s loops and closures. It uses induction on arbitrary finite inputs, worker counts and failure causes under an explicit fiber contract. See [the proof and assumptions](HANDOFF.md) for details and instructions to generate the TLA+ files. The regression suite separately checks that changes to the implementation invalidate the proof.

## Local source

The private package uses a [local fork](vendor) of [TLA-ts 0.0.23](https://github.com/aidenybai/tla-ts/tree/2a41235b823717ba6a3884cfba96d627ec98bf3a/packages/tla-ts) under the [upstream license](vendor/LICENSE). The `#tla` entry point exports the parser and theorem prover. The workspace type checker uses the vendor project’s compiler settings.

To reproduce the proof-only source selection, start at the pinned revision in [the package metadata](vendor/package.json). Retain the local proof translator, symbolic evaluator and induction changes. Follow relative imports from `src/index.ts`, `src/typescript/{proof,symbolic,induction}.ts` and `src/prover/prove-worker.ts`, including type imports, dynamic imports and worker URLs. Keep the license files and package metadata. The local parser uses eager module definitions. The loop translator emits TLA+ directly, so it needs no ECMAScript runtime.

## Inductive loop proofs

[The loop tests](test/loops.test.ts) parse the checkout. Some embed loops or callback bodies verbatim. Others use a [restricted adapter](test/proofs/interpreter.ts) to translate method control flow and bind operations on the fiber to contracts. These bindings are trusted. The adapter rejects unrecognized statements on the translated paths. TLA-ts translates the harness to logical obligations. The tests require the decrease and exit obligations, no omitted or missing proofs, and a proved or trivial verdict for every obligation.

- The `While` primitive checks its condition once per body and once more to exit. For any finite number of true answers followed by false and arbitrary integer success values, it pushes one frame before each body and passes each value to exactly one step before checking again. No frame remains at exit.
- The array path of `forEachSequential`, used by sequential `Effect.all`, collects all successful results in order. This proof plugs the original array guard, body and step into the same primitive translation. At each body return the output is the completed prefix and the single pending value corresponds to the next element. At exit the output is the entire sequence. The proof assumes a stable dense array, collection enabled and an integer payload for each successful effect. It excludes dispatch into the array path, the empty input shortcut, result wrapping and discard.

### While primitive boundary

[The adapter](test/proofs/whileLoop.ts) reads the `[evaluate]` and `[contA]` methods from the checkout. It translates their branches and returns and counts pushes of the primitive onto the fiber stack. Unsupported statements fail translation. The standalone proof records callback order and checks payloads independently of the array proof.

Entry invokes `[evaluate]`. Each body is assumed to produce a successful integer payload. The proof translates the [Success evaluator](test/proofs/success.ts), applying the matching-frame case of the lookup contract at `getCont(contA)` and inlining the selected `[contA]` method. Returning `exitVoid` ends this proof. It checks for missing returns and requires exactly one frame at body return. It excludes interference, interruption, failure, nonterminating bodies and changes to the surrounding stack.

### Continuation and exit proofs

- [Lookup](test/proofs/getCont.ts) translates `FiberImpl.getCont` for an arbitrary finite stack, relative to either requested channel. Stack length decreases on every continuing iteration. A deferred interrupt clears the flag and returns before any pop. Otherwise the nearest applicable frame wins, with an unconditional override taking priority over a direct match. Exhaustion returns no continuation. A symbolic index records hook calls at any chosen position, proving one call at each visited hook and none elsewhere. The proof models pop by moving a cursor over a dense array. Hooks return normally, leave the remaining stack intact and have writable override functions. The manual argument below covers an additional case where a selected hook pushes restoration frames.
- [Success dispatch](test/proofs/success.ts) translates the evaluators for `Success`, `Sync` and `WithFiberSucceed`. Each test supplies an arbitrary number of matching frames. Each handler returns the same kind of instruction with the same integer payload. The proof checks the delivered value, one callback per evaluation for the callback primitives, one dispatch per frame and a final call to `yieldWith`. Lookup uses the matching-frame contract without interrupts. It assumes total callbacks and stops at the yield request.
- [Failure dispatch](test/proofs/failure.ts) translates `Failure` with a finite sequence of lookup responses. Each response supplies handler identity status and interruptibility after hooks. Exhaustion can also change the mask. The proof checks that an interrupt skips only the interruptible prefix, requests filtering of typed failures exactly when an identified handler was skipped, requests interrupt combination on entry to that branch, and selects continuation or yield with the correct exit reuse decision. It records requests to cause helpers and assumes their semantics. It does not prove the cause contents or that arbitrary hooks eventually stop producing handlers.

### Scheduling and inline dispatch

- [Run loop](test/proofs/runLoop.ts) translates the ordinary, nonthrowing path through `FiberImpl.runLoop`, including automatic resumption and restoration of the running flag. An arbitrary finite plan plus a final instruction supplies the yield request and prevent-yield flag at each position. Instructions return the next instruction or a terminal exit. A scheduled task is assumed to resume the saved instruction once. The proof checks instruction order, when short-circuit evaluation reaches the scheduler, the operation count of two on the first evaluation after automatic resumption, and eventual exit under these assumptions. A decreasing measure counts remaining instructions and the phases of entry, dispatch and resumption. The proof excludes tracers, reentrancy, throwing, interruption, explicit suspension and starvation. It abstracts context bookkeeping.
- [Yield callback](test/proofs/yieldNow.ts) checks a separate property of one registration. It translates the scheduled callback and the portion of `evaluate` that consumes the registered hook on a live fiber after async context entry. Any finite sequence of task deliveries and competing entries is allowed after registration. The first entry clears the hook before calling it, and the scheduled task invokes evaluation once if it wins, never if it loses. Repeated deliveries of that task are inert. This assumes serial callbacks, no task execution during registration and no reentrancy before hook consumption. It does not guarantee task delivery.
- [Inline dispatch](test/proofs/inline.ts) starts with any finite stack of map frames, an integer seed, an arbitrary sequence of integer callback results and any initial counter residue. It translates `mapCont`, `succeedWith` and the `Success` evaluator. Each map receives the previous result and the last result is yielded. There are fewer than `maxInlineSteps` nested direct dispatches before returning to the interpreter. The proof uses the low bits of an exactly represented counter and assumes nonthrowing callbacks, transparent `internalCall`, matching frames and one counted operation per interpreted Success with no scheduling or interruption. It excludes construction of the map stack.

### Loop contracts

The second argument of `compileProofSpec` associates each exported loop with its ranking function and exit condition.

```ts
const spec = compileProofSpec({ source, fileName: "scan.ts" }, {
  scan: { decreases: "remaining", ensures: "post" }
})
const result = await prove({ source: spec.source, workers: 1 })
```

The proof translator exposes a continuing iteration as a guarded action. The exported invariant must hold initially and after every iteration. The checker separately proves that the measure stays in the natural numbers and strictly decreases on each such step, and that leaving the loop implies the postcondition. This establishes termination for an uninterrupted invocation assuming its body terminates. It does not guarantee scheduling or termination under interference.

This feature accepts a parameterless action consisting of one `while` or guarded `for` without an initializer. An unlabeled `continue` skips the rest of the body and runs the `for` increment. An unlabeled `break` skips both. Each break path must establish the invariant and postcondition after any writes, without a decrease requirement. Other control transfers, nested loops and unsupported TypeScript constructs produce translation errors. The proof uses TLA-ts integer and sequence semantics. It does not cover JavaScript number overflow, arbitrary callbacks or module imports.
