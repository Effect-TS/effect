# TLA-ts proof handoff

## Objective

Build a source-preserving formal proof of the real `Effect.all` implementation against an explicitly abstracted fiber runtime. The proof must be derived from the exact TypeScript implementation under test. A handwritten coordinator model, restricted adapter, bounded replay, or unconstrained runtime stub is not a proof of `Effect.all`.

The tracked issue is `EFL-566`. The current branch is `tla-harness`. PR #12048 contains the private `@effect/tla` package and the local TLA-ts fork.

## Current status

The branch contains these source-translation improvements.

- Imported function declarations are indexed from the TypeScript program and translated from their actual bodies.
- Imported arrow-function implementations are indexed and translated.
- Imported `const` initializers are translated.
- Nested mutating closures are inlined with captured locals preserved.
- Pure local closures used in expressions are translated.
- Pure recursive functions and local closure values emit source-derived `RECURSIVE` operators.
- State-writing recursive closures still fail instead of being approximated.

Recent commits are `26436510e9`, `d5b77fa6e4`, `cb6aaaf1cc`, `0c490c7a91`, and `3a0c5bce2b`.

The branch does not yet contain an unbounded formal proof of `Effect.all` or `Effect.forEach`.

## What was deliberately removed

The earlier coordinator proof in `packages/tla/test/proofs/coordinator.ts` generated a separate hand-written transition system after inspecting the source. It was invalid as a proof of the implementation and was removed in commits `2107cbbc78` and `46f5b5e443`.

A later experiment added `@tla` declarations for dependency contracts. That was also reverted in `adcfb620ab`. Dependencies must be inspected and translated from source. Only the explicitly selected fiber/runtime boundary may remain abstract.

## Real implementation path

`Effect.all` is implemented in `packages/effect/src/internal/effect.ts` around `all` at line 4846. It dispatches to `forEach`, which uses `iterateConcurrentImpl` around line 5265.

The coordinator contains captured mutable locals, a nested `go` or `pump` function, a loop, observer callbacks, recursive re-entry, interruption cleanup, and calls into the fiber runtime. The current frontend can preserve source and emit pure recursive operators, but it cannot yet lower this asynchronous state-writing closure into a recursive TLA+ state relation.

## Required next work

1. Add a source-derived closure conversion pass. Captured locals must become explicit environment or state fields. Callback values must retain their function body and environment.
2. Lower recursive closure execution to a recursive state relation or equivalent control-state machine. Do not unroll recursion to a fixed depth.
3. Preserve callback scheduling and re-entry order from the actual implementation. The proof must not assume a non-reentrant mapper or invent a scheduler.
4. Define the fiber runtime boundary separately. Its operations and lemmas must be explicit, and the implementation proof must call the translated Effect code against that boundary.
5. Translate the real `Effect.all` path, including `forEach`, `iterateConcurrentImpl`, object reconstruction, loop control, discard, failure propagation, sibling interruption, and interruption cleanup.
6. Add a regression harness that runs the generated proof against the known buggy implementation and demonstrates a failed obligation. Run the same proof against the fixed implementation.
7. Reject any unsupported reachable syntax. Never silently drop a statement or substitute a replacement model.

## Existing checks

Run commands from the repository root through the flake shell.

```sh
nix develop -c pnpm --filter @effect/tla test:loops
nix develop -c pnpm --filter @effect/tla test:runtime
nix develop -c pnpm --filter @effect/tla test:proofs
nix develop -c pnpm --filter @effect/tla verify:all
```

Focused source-translation tests live in `packages/tla/test/source-dependencies.test.ts` and `packages/tla/test/closures.test.ts`.

The bounded `Effect.all` driver in `packages/tla/test/proofs/all.driver.ts` executes the real Effect implementation against an abstract child-fiber harness. It is useful for counterexamples but remains a finite model check, not the requested formal proof.

## Integrity rules

- Keep production Effect code unchanged while building the proof frontend and proof tests.
- Bind generated proof obligations to the exact source revision being translated.
- Do not call bounded checks formal proofs.
- Do not call a manually reconstructed coordinator equivalent to the implementation.
- Do not weaken the source translator with `CHOOSE` or opaque field semantics that permit arbitrary behavior.
