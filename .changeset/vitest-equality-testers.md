---
"@effect/vitest": minor
---

Fix `addEqualityTesters` registering nothing, so `expect` matchers compare values such as `HashMap`, `HashSet`, and `Redacted` with `Equal.equals`.

### Breaking changes

These apply to suites that call `addEqualityTesters`:

- `toMatchObject` no longer matches part of an expected `Equal` value. Replace `toMatchObject(Option.some({ a: 1 }))` with `toEqual(Option.some(expect.objectContaining({ a: 1 })))`.
- `toEqual` no longer ignores `undefined` properties inside `Equal` values. Add the property to the expected value, as in `Option.some({ a: 1, b: undefined })`, or remove it from the actual value.
- Asymmetric matchers inside a `HashMap` or `HashSet` no longer match. Compare arrays instead, as in `expect(Array.from(map)).toEqual([["a", expect.any(Number)]])`.
