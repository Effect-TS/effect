# Verification with TLA-ts

This private workspace runs manual theorem proofs and bounded model checks against the checkout. The last command runs both, including the coordinator checks. The proof suite is excluded from ordinary test runs.

```sh
nix develop -c pnpm --filter @effect/tla test:loops
nix develop -c pnpm --filter @effect/tla test:runtime
nix develop -c pnpm --filter @effect/tla exec tsx test/proofs/verify.ts stack
nix develop -c pnpm --filter @effect/tla test:coordinator
nix develop -c pnpm --filter @effect/tla verify:all
nix develop -c pnpm --filter @effect/tla test:proofs
```

The safety proof runs on the checkout by default and fails on the recursive coordinator. To check [#12054](https://github.com/Effect-TS/effect/pull/12054) without changing the checkout, fetch the commit and select it explicitly. The [loader](test/proofs/sources.ts) reads only `packages/effect/src/internal/effect.ts` from the selected local revision for coordinator tests. All other sources come from the checkout.

```sh
nix develop -c git fetch origin refs/pull/12054/head
nix develop -c env TLA_COORDINATOR_REVISION=2123402f75f8469b7dc7aa46132288bfce696a98 pnpm --filter @effect/tla test:proofs
```

## Local source

[Vendor](vendor) contains the library source and ECMAScript runtime from [TLA-ts](https://github.com/aidenybai/tla-ts/tree/2a41235b823717ba6a3884cfba96d627ec98bf3a/packages/tla-ts), with the [upstream license](vendor/LICENSE). The private package import `#tla` resolves to the local TypeScript entry point. Vitest and tsx load it directly. The workspace type checker uses the vendor project's compiler settings. Lint and formatting skip the upstream tree to keep local changes reviewable.

## Inductive loop proofs

[The loop tests](test/loops.test.ts) parse the checkout. Some embed loops or callback bodies verbatim. Others use a [restricted adapter](test/proofs/interpreter.ts) to translate method control flow and bind operations on the fiber to contracts. These bindings are trusted. The adapter rejects unrecognized statements on the translated paths. TLA-ts translates the harness to logical obligations. The tests require the decrease and exit obligations, no omitted or missing proofs, and a proved or trivial verdict for every obligation.

- The `Array.dropWhile` loop scans an arbitrary finite sequence of boolean predicate outcomes. The index stays within bounds, every skipped position is true, and the loop stops at the first false position or the end. This assumes a total, pure predicate and a stable input. It does not verify the iterable conversion or final slice.
- The `prettyLoggerTty` message loop scans an arbitrary finite sequence of integer messages starting at zero. The verification models redaction as identity and logging as a synchronous nonthrowing observer. It checks call order, values and count. It does not cover preparing the first line, an initial offset of one or console behavior.
- The first loop of `Array.groupWith` collects exactly the initial run of equal integers in any nonempty integer sequence. It stops before the first unequal element or at the end.
- The `Stream.changesWith` loop consumes a finite integer chunk with an arbitrary previous value. It emits no more values than it has consumed at any point, never repeats adjacent outputs (including the previous value), and tracks the last input. These invariants do not rule out dropping intermediate changes.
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

The fork adds an opt-in `loops` option to `prove`. The keys name exported actions and the values name pure zero-argument functions in the harness.

```ts
const result = await prove({
  ...spec,
  loops: { scan: { decreases: "remaining", ensures: "post" } }
})
```

The proof translator exposes a continuing iteration as a guarded action. The exported invariant must hold initially and after every iteration. The checker separately proves that the measure stays in the natural numbers and strictly decreases on each such step, and that leaving the loop implies the postcondition. This establishes termination for an uninterrupted invocation assuming its body terminates. It does not guarantee scheduling or termination under interference. The model checker still runs the original loop.

This feature accepts a parameterless action consisting of one `while` or guarded `for` without an initializer. An unlabeled `continue` skips the rest of the body and runs the `for` increment. An unlabeled `break` skips both. Each break path must establish the invariant and postcondition after any writes, without a decrease requirement. Other control transfers, nested loops and unsupported TypeScript constructs produce translation errors. The proof uses TLA-ts integer and sequence semantics. It does not cover JavaScript number overflow, arbitrary callbacks or module imports.

## Composing actions across callbacks

The local `prove({ ...spec, protocol })` option composes parameterless exported actions over shared state. Each action has a `requires` guard, an `ensures` postcondition and a `modifies` list. The guards define which calls the environment can make. They are assumptions about entry. For every enabled action the prover checks the shared invariant, its postcondition and that every other variable remains unchanged. It also checks the final postcondition, equivalence of completion with no enabled guards, and availability of a nonoptional action before completion. A common natural-number measure decreases on each action. This excludes infinite sequences of actions. It does not force an environment to take an enabled action.

### Concurrent Effect.all

The [test](test/coordinator.test.ts) uses a [restricted adapter](test/proofs/coordinator.ts) for the async portion of `iterateConcurrentImpl`. It checks the source structure and translates the loop guard, terminal checks, observer, cancellation, [record and step](test/proofs/record.ts), and drain branches. The adapter manually splits the loop into actions at `onItem` and `forkUnsafe`. At either call any number of live siblings may finish, or the parent may cancel. Inline exits, synchronous fork exits, and registration of a pending child are distinct outcomes. If a sibling fails during mapping, the proof folds a subsequent inline exit into the stop transition and abstracts its cause. Any already settled prefix is outside the proof. Indices start at zero for the remaining suffix.

For any finite suffix and positive integer concurrency limit, the invariant tracks the following properties.

- Admission advances in index order without duplicates. Once terminal, no new fork starts. A fork already in progress occupies a slot until it registers or reports its exit.
- Admitted work equals settled work plus registered workers plus any outstanding fork. A callback cannot reenter an active pump. When the pump stops with live workers, it has exhausted the inputs, filled capacity or requested interruption.
- The coordinator requests interruption at most once and resumes once at completion, after joining all admitted workers. Completion does not rely on the optional parent cancellation action. Progress assumes the pump runs, calls return and pending workers eventually report exits.
- An arbitrary symbolic index tracks its own pending worker and integer payload. On successful collection the corresponding slot has that value and is written exactly once. With `discard` there are no writes.

The translation and contracts are trusted. A live set is represented by its size and membership of the symbolic worker. Forks produce fresh workers, observers report one exit per worker, and interrupting the live set is a single request whose acknowledgements may arrive separately. Cancellation and failure both stop admission. The proof abstracts only the fiber boundary. It does not model mapper-side sibling mutation because that belongs to `Effect.forEach`, not the `Effect.all` input contract. The proof abstracts the callback registration and resume protocol, cause contents, individual interrupt deliveries and cleanup internals. It excludes exceptions, input conversion, the eager prefix, result mode and record reconstruction. The bounded check below still exercises the concrete parent interpreter, live set, callback machinery, failure values and interrupt IDs.

## Unbounded safety proof for concurrent Effect.all

Run `test:coordinator` independently of the bounded checker. The [safety test](test/coordinator.test.ts) requires zero reachable violations on the selected source. There is no schedule, input length, concurrency limit, trace depth or expected failure list supplied to the prover.

1. The [source adapter](test/proofs/safety.ts) recognizes the recursive `go` and guarded `pump` implementations of `iterateConcurrentImpl`. It checks the actual `Effect.all` path and `forEachConcurrent` binding, confirms that the all path supplies effects through the identity mapper, translates guards and callback branches, and supplies summaries of recognized operations. The two control flows share one set of admission, capacity, joining and failure predicates.
2. TLA-ts generates `Init` and `Next` from the resulting TypeScript actions. A step can advance the loop, register a worker, return a synchronous success or failure from a fork, or deliver a live observer's exit. Observers can run inside a fork. In the recursive implementation a count tracks workers whose captured `paused` flag is set.
3. The [Horn clause translator](test/proofs/horn.ts) parses that TLA+ and makes `Reach` contain every initial state and every successor of a reachable state. Z3 Spacer checks whether any reachable state violates each predicate over mathematical integers and booleans. The seed must be reachable. A positive answer produces the action names from the solver's derivation. Unknown answers fail the test. The solver receives no candidate invariant as an assumption.
4. If the safety queries pass, TLA-ts separately checks initialization and preservation of a strengthening that relates the counters to the source cursor. The pump additionally has the progress and collection proof above.

| Property        | Example derived by Spacer on this branch                                                               | With #12054 |
| --------------- | ------------------------------------------------------------------------------------------------------ | ----------- |
| `joins`         | A is registered. A fails while B is starting. The parent resumes with B outstanding.                   | Unreachable |
| `result`        | A fails during B's fork. B then fails synchronously. The first resume reports only one failure.        | Unreachable |
| `stopsStarting` | A fails during B's fork. B succeeds synchronously, clears the terminal state and allows another start. | Unreachable |
| `startsOnce`    | A and B fill capacity. A succeeds. B succeeds during C's fork and the observer starts C again.         | Unreachable |

The duplicate start also violates the internal `singleFork` check. The abstraction records the second admission and stops there. A passing proof must show this cutoff is unreachable. Capacity holds through the cutoff. The proof does not reason about execution after two overlapping forks.

The restricted source translation and the translation to Horn clauses are trusted. The safety proof starts at the async loop with opaque input effects from the `Effect.all` collection, the identity mapper used by its implementation, fresh workers, one exit per worker, deferred interrupt acknowledgements and first-resume semantics. It counts distinct typed failures and assumes cause combination preserves them. It excludes throwing calls, external cancellation, error identity, cleanup internals and liveness. The bounded suite exercises the concrete parent interpreter and callback machinery separately.

## Effect.forEach mapper proof

The [mapper proof](test/proofs/foreach.ts) is separate from the `Effect.all` proof. It models the actual `forEachConcurrent` source path and permits a mapper to fail an already live sibling before returning the current effect. The proof then requires that the returned effect is accounted for without starting a worker after terminal state.

The original coordinator leaves this obligation unproved because it can continue into `forkUnsafe` after the mapper has failed a sibling. The latest #12054 coordinator proves the obligation after adding the terminal guard. This test does not model arbitrary mapper internals. It supplies the specific allowed interaction as an environment event and checks the source ordering that handles it.

## Bounded fiber runtime checks

The [checker](test/proofs/verify.ts) compiles each driver with the unmodified Effect sources through the local TLA-ts compiler. Each driver specifies a finite input domain, enabled actions and safety properties. The checker requires a drained state queue, the declared invariants, the expected number of start transitions and the expected number of outgoing action labels per state. A counterexample fails the test. The report keeps the first trace for each violated invariant.

### When to keep a bounded check

Prefer an inductive proof. Keep a bounded driver only for a property or interaction outside the current proofs, and retire that coverage when the corresponding assumptions are discharged. The nine runtime drivers cover 361 startup configurations. Each exercises one of these gaps.

- The proof of lookup stops at selecting the handler. The protocol driver observes the selected handler executing after a real hook. The stack driver also checks construction, lazy evaluation and composition of public combinators.
- The inline and While proofs assume successful callbacks. The inline driver exercises thrown defects. The control driver covers generators and failure propagation through While.
- The run loop proof excludes interruptions. The scheduling and interruption drivers combine masks, delivery and cancellation. The finalizers driver checks concrete cause contents and cleanup order.
- The callback and children drivers cover observer lifetime, asynchronous cleanup and ownership. The separate concurrent `Effect.all` driver checks admission, interruption and joining across children.

### Domains

Use a driver name from this table in place of `stack` above. A start is one transition that executes a configuration. Different inputs may lead to the same state. For example, distinct successful finalizer cases can leave identical counters. TLA-ts explores event orderings only at the action boundaries defined by each driver. Synchronous operations within a single action run to completion.

| Driver                                             | Starts | Domain and checks                                                                                                                                                                                                                     |
| -------------------------------------------------- | -----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [protocol](test/proofs/protocol.driver.ts)         |     40 | Two frames, at least one with an unconditional hook, on success or failure. Check hook order, forwarded payload, fiber identity, override invocation and stack exhaustion.                                                            |
| [stack](test/proofs/stack.driver.ts)               |    243 | Two independently chosen combinators over success, typed failure or a thrown defect. Check the outcome, selected arms, order and lazy evaluation.                                                                                     |
| [inline](test/proofs/inline.driver.ts)             |     12 | Map chains of length 31–33 and 63–65. Throw on the first or penultimate call. Check order, exact stopping point and the resulting defect.                                                                                             |
| [control](test/proofs/control.driver.ts)           |      9 | Three successful iterator lengths (zero to two) and three valid failure positions for each of Iterator and While. Check counts, fiber identity and the exact error object.                                                            |
| [finalizers](test/proofs/finalizers.driver.ts)     |     27 | Body and two nested finalizers each succeed, fail or die. Check finalizer order, masking and the causes visible at each boundary. Ordinary typed errors become defects when combined with a defect.                                   |
| [scheduling](test/proofs/scheduling.driver.ts)     |      8 | Explicit or automatic yield, masked or interruptible, interrupt before or after dispatch. A controlled scheduler supplies the yield decision and task delivery. Check priority, cancellation, resumption and duplicate task delivery. |
| [interruption](test/proofs/interruption.driver.ts) |      8 | Request one or two interrupts while running, inside or outside a mask, with a successful or failing continuation. Check deferred delivery, interruptor IDs, recovery suppression and finalization.                                    |
| [children](test/proofs/children.driver.ts)         |      8 | Attached or detached child, parent success or failure, immediate or delayed cancellation cleanup. Check ownership and preservation of the parent outcome.                                                                             |
| [runtime](test/proofs/runtime.driver.ts)           |      6 | Callback registration and cleanup timing followed by every enabled ordering of the bounded external events below.                                                                                                                     |

### Interpreter and primitive coverage

The protocol driver uses the private stack interface to install two synthetic frames on a fresh fiber. The real interpreter pops them. A frame can skip, handle success, handle failure, handle both, run an unconditional hook before handling either, or override dispatch from the hook. Its handlers forward the original payload. This checks the dispatch mechanism independently of the built-in combinators.

The stack driver constructs real effects through public APIs. It compares execution with a fold over the two choices. Trace entries encode the position and the arm taken. For example, `push(2), push(3), start(0)` selects a successful leaf, a flatMap that fails and a catchCause that recovers. The expected trace is success at position one followed by failure at position two. The other choices are identity, map, matchCauseEffect, match, matchCause, exit followed by map, and onExit.

The following mapping identifies the paths targeted in [core.ts](../effect/src/internal/core.ts) and [effect.ts](../effect/src/internal/effect.ts). The mapping records source paths. It does not measure branch coverage.

| Primitive or frame                                                             | Main drivers             |
| ------------------------------------------------------------------------------ | ------------------------ |
| `Success`, `Failure`, `Sync`, `Suspend`                                        | stack, inline            |
| `OnSuccess`, `OnFailure`, `OnSuccessAndFailure`, `Match`, `MatchCause`, `Exit` | stack                    |
| `WithFiber`, `WithFiberSucceed`, `YieldableError`, `Iterator`, `While`         | control                  |
| `OnExit`, `SetInterruptible`                                                   | finalizers, interruption |
| `Async`, `AsyncFinalizer`                                                      | runtime, children        |
| `Yield`                                                                        | scheduling               |

### Why continuation lookup works for deeper stacks

This is a manual argument about `FiberImpl.getCont` in [internal/effect.ts](../effect/src/internal/effect.ts). The protocol driver checks finite instances. The lookup proof above verifies the case where hooks leave the remaining stack intact.

**Claim.** For either success or failure, a deferred interrupt at entry takes priority and consumes no stack frame. Otherwise lookup visits frames from the top until the first unconditional override or matching handler, giving the override priority within a frame. Each visited frame is removed exactly once. If no handler applies, lookup returns `undefined`.

**Assumptions.** The stack is a finite, dense array of valid frames with ordinary field reads. Each unconditional hook terminates normally, leaves the remaining stack intact and returns either `undefined` or a function on which the selected handler field can be set. A hook may push restoration frames if its own frame handles the requested channel or returns an override. These new frames stay on the stack for the next lookup. These conditions cover the restoration push by `OnExit`, which handles both channels, and the one by `AsyncFinalizer` on the failure path. The argument excludes a hook that keeps pushing new frames while asking lookup to continue.

**Proof.** The entry branch clears the deferred flag and returns the interrupt continuation before any pop. Otherwise use induction on the number of remaining frames in the lookup loop. With zero frames the first pop returns `undefined`. With a nonempty stack the pop removes exactly the top frame. Its unconditional hook, when present, runs once before channel selection. If it returns an override, lookup installs that function on the requested channel and returns it immediately. Otherwise a matching field returns the popped frame. In either case every deeper frame remains available. In the remaining case the frame has no applicable handler. By assumption no frames were added in this case, so the induction hypothesis applies to the strictly shorter stack. This proves termination and selection for the stated protocol.

The claim stops at handler selection. A separate argument is needed for the behavior of the selected handler, including side effects, exceptional exits and the additional lookups made by `Failure` during interruption.

### Limits

These independent finite checks do not establish an induction step for arbitrary programs. A passing pair of frames does not imply correctness for every deeper stack. The longer map chains test specific boundaries. The domains do not cross every mask, callback, handler and scheduler choice. They exclude arbitrary user primitives, library-specific operations such as QueueTake, tracing, supervisors, host event loops and scheduler fairness. Correctness also depends on TLA-ts preserving the executed TypeScript semantics. A universal proof would need a semantics for extensions and a preserved relation between interpreter states and that semantics.

### Callback lifecycle

The [runtime driver](test/proofs/runtime.driver.ts) calls `runFork(callback(...))` on the unmodified checkout compiled by TLA-ts. The environment supplies signals. The runtime handles registration, suspension, resumption, interruption, finalization and observer delivery. Expected results come from the order of external events.

At registration, the callback can succeed immediately, fail immediately or leave the fiber suspended. Cancellation cleanup can finish immediately or wait for acknowledgement. For all six combinations the checker explores every enabled ordering of one success signal, one failure signal, one interrupt, an observer subscription and its removal, and acknowledgement when needed. It continues sending outstanding signals after exit. A separate observer stays registered throughout.

The checker tests these properties after every action.

- The callback registers once. The first completion or interruption wins. Polling preserves the result, including the error or interrupting fiber ID.
- Only an interrupt that wins starts cleanup. Cleanup runs once and the fiber stays pending until cleanup completes.
- Observers see the published exit exactly once. Registration after exit delivers it immediately. Removal before exit suppresses delivery.

This driver covers one interruptible callback with successful cancellation cleanup. It assumes that the environment chooses when to release cleanup. It makes no eventual-delivery guarantee.

## Bounded Effect.all check under an assumed child fiber contract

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
