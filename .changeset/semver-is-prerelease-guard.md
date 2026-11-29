---
"effect": minor
---

Make `SemVer.isPrerelease` a type guard narrowing to `SemVer.Prerelease` (with non-empty `prerelease`) and reject sparse identifier arrays in `SemVer.make`, `withPrerelease`, and `withBuild`.

Calls like `Array.filter(versions, SemVer.isPrerelease)` now infer `Array<SemVer.Prerelease>` instead of `Array<SemVer.SemVer>`; annotate the result as `Array<SemVer.SemVer>` if you later push un-narrowed `SemVer` values into it.
