# Source proof of Effect.all

[EFL-566](https://github.com/Effect-TS/effect/pull/12048) uses the private TLA-ts fork. Run the following from the repository root.

```sh
nix develop -c pnpm --filter @effect/tla prove:all
nix develop -c pnpm --filter @effect/tla prove:all /tmp/effect-all
nix develop -c pnpm --filter @effect/tla test:proofs
```

The optional directory receives the generated TLA+ modules. They can occupy several hundred MB. The separate `verify:all` driver model checks concrete schedules at length three.

## Claim

For every finite stable input and integer concurrency setting in the domain below, the source paths satisfy the following safety and conditional completion properties.

- The cursor advances once per admitted position. Live workers, including an in-flight fork, fit the resolved capacity. A nonterminal pump fills available capacity until the input ends.
- A success at a position supplies that position's value. In result mode a typed failure supplies the corresponding failure result. Discard returns void. On success a record has the input's own enumerable string and symbol keys, with ordinary writable, configurable, enumerable data properties, including when the name shadows a prototype property.
- A terminal exit stops admission. Outstanding workers are interrupted using the parent ID. The coordinator retains typed failures and filters induced interrupts. Publication waits for the last child, including one starting when the failure occurred.
- Cancellation moves publication to the cleanup continuation. A cancellation inside a refill leaves the active pump responsible for registering and joining the worker. Once started workers report exits, the pump cannot wait on an empty collection.

Progress is conditional on the fiber and iterator contracts. A child that never acknowledges cancellation can keep the parent suspended indefinitely.

## Source and trusted boundary

[The partial evaluator](vendor/src/typescript/symbolic.ts) resolves the public export in `Effect.ts` against the virtual checkout, follows imports, and executes TypeScript syntax. It retains references to lexical cells, allocates fresh block and call environments, and passes closures through arguments, method receivers and observer registration. It runs the source implementations of dual dispatch, array conversion, key enumeration, effect construction, eager result conversion, continuations, both iteration paths, observers, cleanup and cause aggregation. The scalar proof frontend remains available for the older loop harnesses.

[The runtime contract](test/proofs/all.runtime.ts) identifies the declarations abstracted at the fiber interface. It supplies the current parent, stack attribution mode, stack annotations, async registration and immediate detached child creation. The interpreter dispatch contract pushes the checkout's success frames, runs their source continuations on success and bypasses them on failure. Registration and cleanup each get one continuation. A pending child owns one notification. An observer runs synchronously on delivery. A child may exit inside its own fork, a sibling's fork, or interruption. Interrupt requests can be acknowledged immediately or after any number of other deliveries. Delivery and parent cancellation use a serial JS stack. The proof assumes these contracts. The runtime drivers exercise finite instances independently.

The data domain consists of stable finite iterables, dense arrays, and ordinary records of effects with total property access. Own keys are distinct. Inputs are immediate exits or opaque child effects. The child exit alphabet consists of success with arbitrary payload, a single typed failure with stable, total, hash-consistent equality, and interruption during cleanup. Failures can compare equal or collide. The evaluator passes opaque tokens for payloads and record keys. It rejects observations such as comparing a payload with `undefined`, testing a key for truth, or inspecting an arbitrary payload's fields. The tokens preserve provenance even when two payloads compare equal. For an own key at the reconstruction step, the proof splits on whether the key is already inherited from the output prototype. This includes empty strings, symbols and inherited setters. Integer limits at or below one normalize to one. For `"unbounded"` the comparison representative is two above the input length, greater than every possible occupancy and distinct from one even on empty inputs.

The theorem excludes throwing or mutating getters, proxies, invalid numeric limits, defects, arbitrary composite child causes, stack or memory exhaustion, and scheduler fairness. Ordinary JS collection operations are trusted. The proof uses pointwise array maps and scans, a representative member for Set callbacks, and a representative member or equality witness for a hash bucket. Array and bucket reductions still assume total, independent callbacks. The interruption sweep enforces independence by restricting captures to the stable parent and annotations, rejecting assignments, and allowing only the current member's interrupt operation.

## Induction and artifacts

[The harness](test/proofs/all.induction.ts) supplies assertions and induction hypotheses at source control points. The mutable cells at these points belong to the source closures. The harness never forks work or refills slots on behalf of the coordinator.

1. At a sequential or synchronous prefix head the first unprocessed index bounds the ordered prefix. Check the zero base, then introduce an arbitrary index up to the length. The iterator maintains its own count of calls to `next()`, including the call that discovers exhaustion. Check that initialization and each successful step advance it exactly once and that the source keeps the corresponding iterator result. Each back edge decreases the number of remaining positions.
2. At the pump head the cursor equals the admitted count, the live count lies between zero and both the cursor and capacity, and each live child owns a captured observer. Check the cached first input separately. For an arbitrary later head split on terminal and interruption phases. A pending fork creates an observer obligation. A success creates a single write obligation unless the output is discarded or a terminal already exists.
3. Invoke the registered source observer with its original worker and index and an arbitrary legal later cursor and occupancy. During pumping it must remove exactly that worker, settle the result, and leave admission and publication to the active pump. Otherwise the recursive call must reestablish the pump invariant. This justifies summarizing a sequence of nested deliveries inside a fork by any smaller live count, the accumulated terminal and the chosen continuation. The evaluator seals the captured lexical scopes at the cut. Only the particular cells covered by the pump invariant can change. Unsupported shared writes abort the proof. No recursion depth or event count is fixed.
4. Check cancellation both while suspended and during a refill. Check the interrupt callback at an arbitrary live member. During interruption, nested deliveries use the closing phase, which forbids a second sweep.
5. [Cause induction](test/proofs/causes.ts) uses the visited prefix of the source deduplication loop. Its output retains first occurrences and the bucket for each hash contains the visited distinct members. Key enumeration and reconstruction check one arbitrary symbol or position and the corresponding exit.

[The proof engine](vendor/src/typescript/induction.ts) exhausts finite control alternatives. It checks concrete identity, tags, effects and write obligations during specialization. It splits integer comparisons into complementary difference constraints, checks feasibility by negative-cycle detection, and reports a satisfying assignment on failure. A symbolic `switch` uses the same equality splits as `===`. Each arithmetic assertion uses only hypotheses available at its instruction. Any failed, missing, omitted or unsupported proof aborts the run.

The compiler uses one instruction stream for the model and the proof. All modules bind a SHA-256 digest over the exact contents and paths of the loaded sources.

- `SourcePaths*.tla` contains the specialized programs up to each induction cut. The heap includes lexical cells, captured environments, stack slots, worker membership and registered callbacks. A load, call, return, notification or state assertion checks the corresponding slot. An inconsistent read or failed assertion sets `valid` to false and sends the program counter to zero.
- `Transitions.tla` uses the same `Passed`, `Updated` and `Advance` operators as `Next`. The prover checks their dispatch rules and the two laws for reading after a store, at the same address and at a different address. The frontend applies these rules by tracking the last writer per slot for every path. It rejects missing or inconsistent state before submitting the proof batches.
- `Obligations*.tla` contains the deduplicated residual integer implications for the assertion instructions. The prover checks these with SMT.

The evaluator still specializes control flow, identities and concrete host predicates. A concrete `Path.check` runs during specialization and its Boolean result appears in the program. `Env.expect` and `Path.expect` produce heap predicates. The prover checks the shared transition rules and residual implications. The frontend remains trusted for the path split, cut placement, collection reductions, application of the rules to each path, and correspondence between the TypeScript and the emitted instructions. There is no separate end-to-end temporal proof over `Init` and `Next`.

[Regression tests](test/all-induction.test.ts) restore the coordinator before #12054 from commit `53597b351b`. The shared [startup lemma](test/proofs/reentrant.ts) makes the first child fail inside the second fork at any integer capacity of at least two. The old implementation violates the join or interrupt obligation. Other tests perturb the source to break admission, indexing, discard, failure retention, cancellation and safe property creation. Unsupported syntax is a separate translation failure. The [review mutations](test/review-mutations.test.ts) cover shared flags in observers and interruption, a double iterator advance, payload and key observations, and a symbolic switch. [Transition regressions](test/induction.test.ts) inject inconsistent reads and change the TLA+ heap update to discard writes.
