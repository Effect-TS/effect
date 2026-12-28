---
"effect": minor
---

Keep counterexamples when replay exceeds its limits and reject malformed, incompatible or oversized replay recipes.

### Breaking changes

- Check `Falsified.replay` for `null` before storing a token. Passing `null` back returns `InvalidReplay`. Use finite seeds and keep recipes within 64 KiB, size 100,000, 4,096 path entries and 100,000 shrink pulls.
- Handle `InvalidReplay`, `UnsupportedVersion` and `ReplayLimit` in exhaustive matches on `Arbitrary.ReplayMismatch.reason`.
