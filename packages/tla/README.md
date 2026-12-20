# Effect.all public contract

**The proof is incomplete.** This private workspace specifies what callers can observe when they run `Effect.all` on arbitrary finite inputs. The contract lives in [all.contract.ts](test/proofs/all.contract.ts). The [proof client](test/proofs/all.induction.ts) calls public APIs and accepts a replacement binding.

Run from the repository root with the repository's Node and pnpm environment.

```sh
pnpm --filter @effect/tla prove:all
pnpm --filter @effect/tla test:proofs
```

The first command prints JSON and exits with status 1 while any obligation is unproved or violated. The second runs compiler tests and concrete examples, including a [second implementation](test/alternative.ts) and invalid candidates. Passing those tests cannot establish the contract for every execution. There is no bounded model check.

The source checker verifies construction for ordinary arrays and non-array iterables under the assumptions in [HANDOFF.md](HANDOFF.md). Construction for records and custom inputs, all 21 safety properties during execution and all four progress properties remain unproved.

## Local source

This package uses a [local fork](vendor) of [TLA-ts 0.0.23](https://github.com/aidenybai/tla-ts/tree/2a41235b823717ba6a3884cfba96d627ec98bf3a/packages/tla-ts) under the [upstream license](vendor/LICENSE). The `#tla` entry point exports the parser and theorem prover. The workspace type checker uses the vendor project's compiler settings.

To reproduce the source selection, start at the revision pinned in [the package metadata](vendor/package.json). Retain the local parser, proof translator, evaluator, contracts and induction changes. Follow relative imports from `src/index.ts`, `src/typescript/{proof,symbolic,induction,contracts}.ts` and `src/prover/prove-worker.ts`, including type imports, dynamic imports and worker URLs. Keep the license files and package metadata.
