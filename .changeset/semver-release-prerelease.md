---
"effect": minor
---

`SemVer.SemVer` is now a union of the new `SemVer.Release` and `SemVer.Prerelease` types. `isPrerelease` and the new `isRelease` narrow between them, constructors and bump helpers return the precise variant, and `make`, `withPrerelease` and `withBuild` reject identifiers that are not dense arrays.

- Interfaces that extend `SemVer.SemVer` must extend `SemVer.Release` or `SemVer.Prerelease` instead.
- Indexing `prerelease` on an un-narrowed version now includes `undefined`; narrow with `SemVer.isPrerelease` first.
