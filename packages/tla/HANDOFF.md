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

Run `pnpm --filter @effect/tla prove:all` from the root. The JSON report includes the revision digest of the loaded sources, construction results, translation blockers, rule names, missing obligations and assumptions. The current result is **incomplete**.

- The public constructor returns a value accepted by `Effect.isEffect` for the represented array and non-array iterable domains. Input elements are inaccessible to the checker during construction. Any attempt to obtain one stops translation. Under the isolation assumption this also rules out starting those children during construction. Each domain has 162 symbolic construction paths over options and interruptibility. These counts impose no input length bound.
- Record construction remains open because the evaluator cannot summarize arbitrary key enumeration. Custom prototypes, proxies and unusual iterators require separate coverage beyond the represented domains.
- No execution safety or progress rule is proved. The first translation blockers are a source loop for arrays and quantified collection traversal for iterables and records. Other numbers beyond symbolic integers can pass through opaquely, but observing them requires number semantics.
- The public runner currently exposes only publication to symbolic analysis. There is no complete translation of arbitrary child starts and exits, cancellation, interrupt requests, masks, re-entry and scheduling into the contract alphabet. Checking publication alone would be unsound.

## Completing the proof

1. Generate a complete transition relation for the candidate and environment, including steps with no visible event. Prove that the projection records every required observation. Support arbitrary collection traversal, asynchronous continuations and scheduler choices generically.
2. Compose that relation with the contract history. For each safety rule, establish the initial relation, then prove preservation and the edge predicate for every enabled transition. The engine must infer any needed strengthening from the candidate. The contract must never select source locations, inspect closures or update candidate state.
3. For each response, exclude a maximal finite execution ending with the predicate pending. Exclude fair infinite executions that keep it pending using a well-founded progress argument or equivalent temporal proof. Include silent steps and justify each use of fairness.
4. Keep the specification and client identical when replacing the public binding. The tests exercise this substitution and reject a non-effect return during source checking. Concrete trace tests also reject wrong order, repeated or omitted work, ignored discard and incorrect failure handling. These examples cannot validate the full alternative implementation. The concrete wrapper cannot observe interrupt requests or the mask. Separate contract tests supply those events explicitly.

No production code changes or published package changes are required for this private workspace.
