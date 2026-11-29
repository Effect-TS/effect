---
"effect": minor
---

`SemVer.isPrerelease` now narrows to `SemVer.Prerelease`, so `Array.filter(versions, SemVer.isPrerelease)` infers non-empty `prerelease` arrays. `SemVer.make`, `withPrerelease`, and `withBuild` now reject sparse identifier arrays.
