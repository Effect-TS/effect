---
"effect": minor
---

`SemVer.isPrerelease` now narrows to `SemVer.Prerelease`, and `SemVer.make`, `withPrerelease`, and `withBuild` reject sparse identifier arrays with `SemVerError`. Annotate filtered results as `Array<SemVer.SemVer>` if you need to add versions without pre-release identifiers.
