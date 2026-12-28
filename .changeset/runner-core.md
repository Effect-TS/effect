---
"effect": minor
"@effect/platform-node": patch
"@effect/platform-node-shared": patch
"@effect/testing": patch
---

Run Effect tests, properties and stateful models with `effect/testing` and the `etest` CLI, including isolated Node workers, snapshots and failure replay.

### Breaking changes

- Check `Arbitrary.Falsified.replay` for `null` before storing a token. Passing `null` back returns `InvalidReplay`. Use finite seeds and keep recipes within 64 KiB, size 100,000, 1,024 guided choices, 4,096 path entries and 100,000 shrink pulls.
- Handle `InvalidReplay`, `UnsupportedVersion` and `ReplayLimit` in exhaustive matches on `Arbitrary.ReplayMismatch.reason`.
