# @effect/tla

Finite-state refinement checking for TypeScript implementations and abstract contracts.

The checker explores a concrete transition system, maps each concrete state into an abstract state, and verifies that every concrete transition is either an allowed abstract transition or a stuttering step. Assumed lemmas are reported in the result, so a proof that depends on an unresolved lemma is returned as `conditional`.

This package is experimental and currently provides the core in-memory harness. Integration with TLA-ts source compilation and external proof artifacts is planned separately.
