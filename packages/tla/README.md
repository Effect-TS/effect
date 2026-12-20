# Effect.all public contract

**The proof is incomplete.** This private workspace specifies what callers can observe when they run `Effect.all` on arbitrary finite inputs. The contract lives in [all.contract.ts](test/proofs/all.contract.ts). The [proof client](test/proofs/all.induction.ts) calls public APIs and accepts a replacement binding.

Run from the repository root with the repository's Node and pnpm environment.

```sh
pnpm --filter @effect/tla prove:all
pnpm --filter @effect/tla test:proofs
```

The first command prints JSON and exits with status 1 while any obligation is unproved or violated. The second runs compiler tests and concrete examples, including a [second implementation](test/alternative.ts) and invalid candidates. Passing those tests cannot establish the contract for every execution. There is no bounded model check.

## Execution proofs

The [public scenarios](test/proofs/sequence.ts) run the checkout through the compiled synchronous runner. The [compiler](vendor/src/typescript/refinement.ts) infers a relation between the computation and the public sequence. It checks the empty case, an arbitrary extension and the last step in TLA+. It never replaces Effect primitives with contracts.

With automatic yields disabled, the checked cases cover any finite array of immediately successful effects with arbitrary payloads. Collection preserves position and discard returns undefined. An arbitrary cause after any such prefix is returned without reading the arbitrary suffix. These checks cover omitted concurrency, every integer limit of at least two and `"unbounded"`. The same proof rejects a candidate that reverses the output.

The JSON `refinements` array includes the generated TLA+ and prover verdicts for each proved case. For example, this prints the sequential ordering obligations from a saved report.

```sh
pnpm --filter @effect/tla prove:all /tmp/all.json
jq -r '.refinements[0].certificate.evidence[-1].source' /tmp/all.json
```

See [the scope and remaining obligations](HANDOFF.md). The universal contract is still open for arbitrary effects, schedules, cancellation and progress.

## Local source

This package uses a [local fork](vendor) of [TLA-ts 0.0.23](https://github.com/aidenybai/tla-ts/tree/2a41235b823717ba6a3884cfba96d627ec98bf3a/packages/tla-ts) under the [upstream license](vendor/LICENSE). The `#tla` entry point exports the parser and theorem prover. The workspace type checker uses the vendor project's compiler settings.

To reproduce the source selection, start at the revision pinned in [the package metadata](vendor/package.json). Retain the local parser, proof translator, evaluator, contracts and induction changes. Follow relative imports from `src/index.ts`, `src/typescript/{proof,symbolic,induction,contracts,refinement}.ts` and `src/prover/prove-worker.ts`, including type imports, dynamic imports and worker URLs. Keep the license files and package metadata.
