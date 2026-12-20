# What remains to prove about Effect.all

The target is universal. For every legal invocation and every execution allowed by the runtime assumptions, every finite prefix must satisfy the safety rules. Every pending response must eventually clear on fair maximal executions under its stated assumptions. This includes infinite executions. The contract imposes no bound on input size, child steps, cause length, or schedules.

## Public specification

[all.contract.ts](test/proofs/all.contract.ts) defines an invocation, the event alphabet, an initial history, a history update and predicates over histories. The history contains only information available from the invocation and events. Each input occurrence has its own ordinal even when the same effect occurs twice. Arrays and iterables use iteration order. Records use own enumerable string and symbol keys. Use an independent input snapshot when monitoring a one-shot iterator.

A start names the occurrence and the surrounding interruptibility. A finish reports the child's exit after finalizers. A request targets an outstanding child. A cancel means the parent received an interruption. A publication reports the exit delivered to the caller.

- Successful collection must cover every occurrence exactly once, with the right array positions or record keys and values. Discard returns undefined on success.
- Sequential execution must respect order and exclusion. Concurrent execution must respect capacity. No further start is allowed after a fatal outcome or delivered cancellation. Concurrency is numeric or `"unbounded"`, with sequential execution by default. Interruptibility is inherited.
- Default mode retains failures. Result mode wraps successes and eligible typed failures. The contract gives executable rules for defects, composite causes, interrupts, annotations, duplicate reasons and failures during cleanup.
- Publication must wait for started children, including finalizers. Cancellation must be visible in the exit. The response predicates cover admission, interruption requests or completion, publication after cleanup, and conditional termination.

The exact concurrent start order, filling free slots, descriptors, unusual numeric limits, mixed causes and cancellation races are proposed interpretations. See `openQuestions` for the decisions still needing public agreement. They remain in the contract even where the verifier lacks support.

## Assumptions and trust

Inputs are stable and finite, iteration and property access are total, and equality and hashing are stable and consistent. Child behavior may depend on the entire history. A reported exit is truthful and follows finalization. An interrupt request need not terminate a child immediately. No ambient alias can start the supplied children during construction.

Only progress properties require scheduling fairness. Only conditional completion assumes eventual child completion including cleanup. Safety applies even when a child never returns. A finite trace monitor can reject a bad prefix or an unfinished maximal run. It cannot establish progress over all fair infinite executions.

The TypeScript evaluator, native operations on supported values, path splitting, symbolic collection representation and residual translation are trusted. TLA-ts checks the emitted heap laws and arithmetic goals. It does not independently verify the TypeScript compiler or the correspondence between JavaScript and those goals.

## Current evidence

Run `pnpm --filter @effect/tla prove:all` from the root. The JSON has two levels. `outcomes` covers the entire contract. `refinements` records narrower theorems, including the exact TLA+ modules and verdicts in each certificate. A restricted proof cannot close the corresponding universal rule.

| Inputs and execution                                                                                    | What is checked                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arbitrary finite arrays of `Effect.succeed` with arbitrary payloads                                     | Successful collection has the input length and preserves each payload at its ordinal. Discard returns undefined.                                                 |
| Any such prefix, then `Effect.failCause` with an opaque cause, then an arbitrary finite tail of effects | The same cause is returned. Any attempt to read the tail stops verification.                                                                                     |
| Failure at the first occurrence with an arbitrary finite tail                                           | A separate source check covers the ordinary synchronous runner, omitted or default mode, omitted concurrency or integer limits at most one, and discard options. |
| Ordinary arrays and non-array iterables at construction                                                 | `Effect.isEffect` accepts the result without the constructor obtaining any input effect.                                                                         |

The first two rows use the public `Scheduler.PreventSchedulerYield` setting. Each covers default sequential execution, an arbitrary integer capacity at least two, and `"unbounded"`. These calls exercise the concurrent option with immediate children. They cannot establish properties of overlapping suspended fibers. The failure cases include any well-formed composite cause because the checker rejects inspection of the opaque cause. They do not establish aggregation of several failures.

## How the compiler checks an arbitrary length

[The client](test/proofs/sequence.ts) supplies public input constructors, options, the runner and the observable exit projection. The compiler evaluates the TypeScript behind these bindings, including the runtime. There are no contracts for suspension, looping or any other Effect combinator. The alternative candidate runs through the same client. No source hash, local variable spelling or loop location selects a proof.

After the first input observation, the compiler proposes a relation at a dynamic loop back edge. It introduces symbolic parameters for changing scalar bindings, checks the mutable frame on re-entry, and compares the representation of fresh input elements up to payload substitution. A repeating step must advance the ordinal by one. The execution must either return to the same activation with the relation re-established or reach the public exit. Operations that cannot be summarized stop the proof.

For ordering, let `n` be the arbitrary length, `k` the current input and `j` an arbitrary position. The compiler derives the output extent and writes from array operations. For an append, positions below `k` must agree with the public history before the write. For an indexed write already performed at the cut, positions through `k` must agree. This distinction is inferred from the execution. Array identity is checked at publication. The generated TLA+ checks initiation, preservation and the last write or publication. Payloads in these equations are universally quantified. The guard equivalences require the empty branch exactly at zero, extension for every `0 <= k < n - 1`, and publication at `k + 1 = n`. They prevent a missing case from passing by vacuity.

For a distinguished failure, `n` instead denotes the successful prefix length. The total size is arbitrary above `n`. The evaluator checks the payload identity and rejects suffix access. For discard it checks the constant return. The TLA+ obligations check extension, termination of the summarized traversal and the public result projection. These local decreases do not establish fair scheduling.

The negative candidate reverses the returned values. After the last-step obligation fails, a separate theorem checks that output position zero has a different origin for every length greater than one. Distinct first and last payloads then witness a violation. An unsupported translation alone cannot supply this witness.

## Open obligations

The whole contract remains incomplete. Construction for records and custom inputs is open. None of the 21 safety rules or four progress rules covers all legal invocations yet. Automatic yielding reaches a pending promise reaction. The compiler cannot yet relate the scheduler queue and resumed activations across yields. The full runner also needs arbitrary effect programs, cancellation, interrupt requests, masks, cleanup, result mode, arbitrary shapes and options, and all interleavings. The symbolic sequence observation is sufficient for the stated return properties only. It is insufficient to infer that every input read corresponds to a child start or finish.

## Completing the proof

1. Generate a complete transition relation for the candidate and environment, including steps with no visible event. Prove that the projection records every required observation. Support arbitrary collection traversal, asynchronous continuations and scheduler choices generically.
2. Compose that relation with the contract history. For each safety rule, establish the initial relation, then prove preservation and the edge predicate for every enabled transition. The engine must infer any needed strengthening from the candidate. The contract must never select source locations, inspect closures or update candidate state.
3. For each response, exclude a maximal finite execution ending with the predicate pending. Exclude fair infinite executions that keep it pending using a well-founded progress argument or equivalent temporal proof. Include silent steps and justify each use of fairness.
4. Keep the specification and client identical when replacing the public binding. The tests exercise this substitution and reject a non-effect return during source checking. Concrete trace tests also reject wrong order, repeated or omitted work, ignored discard and incorrect failure handling. These examples cannot validate the full alternative implementation. The concrete wrapper cannot observe interrupt requests or the mask. Separate contract tests supply those events explicitly.

No production code changes or published package changes are required for this private workspace.
