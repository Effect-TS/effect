---
"effect": minor
---

`SemVer.SemVer` is now a `Release | Prerelease` union narrowed by `isPrerelease` and the new `isRelease`; interfaces extending `SemVer.SemVer` must extend one of these variants instead.
`make`, `withPrerelease` and `withBuild` now reject non-array identifier inputs and arrays with holes.
