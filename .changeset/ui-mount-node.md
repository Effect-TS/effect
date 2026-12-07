---
"effect": patch
---

Add `Mount.node` for mounts that take no args, so an app whose mounts all use it ships no code for comparing or publishing args.

A host's `runsMounts` function now gets `changes` as `undefined` for a mount made with `Mount.node`. A host that reads `changes` must handle `undefined`; `Mount.run` already accepts it.
