import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { declaration, test, withImports } from "./Excerpt.ts"

const source = `describe("Counter", () => {
  it("adds", () => {
    expect(1 + 1).toBe(2)
  })

  it.effect("resets", () =>
    Effect.gen(function*() {
      yield* reset
    }))

  it.effect("stops", () =>
    Effect.gen(function*() {
      yield* stop
    }))
})
`

describe("test", () => {
  it("takes one test whether or not it ends at its own indent", () => {
    Assert.strictEquals(
      test("adds")(source),
      `it("adds", () => {\n  expect(1 + 1).toBe(2)\n})`
    )
    Assert.strictEquals(
      test("resets")(source),
      `it.effect("resets", () =>\n  Effect.gen(function*() {\n    yield* reset\n  }))`
    )
    Assert.strictEquals(
      test("stops")(source),
      `it.effect("stops", () =>\n  Effect.gen(function*() {\n    yield* stop\n  }))`
    )
  })
})

describe("declaration", () => {
  it("matches typed and untyped const declarations", () => {
    const typed =
      `const alice: User = {\n  name: "alice"\n}\n\nconst url = "/login"\n`
    Assert.strictEquals(
      declaration("alice")(typed),
      `const alice: User = {\n  name: "alice"\n}`
    )
    Assert.strictEquals(declaration("url")(typed), `const url = "/login"`)
  })
})

describe("withImports", () => {
  it("keeps only the imports and specifiers referenced in the excerpt", () => {
    const file = `import { assert, describe, it } from "@effect/vitest"
import { Counter } from "./Counter.ts"
import { Counter as Unused } from "./Other.ts"

describe("Counter", () => {
  it("works", () => {
    assert.ok(Counter)
  })
})
`
    Assert.strictEquals(
      withImports(test("works"))(file),
      `import { assert, it } from "@effect/vitest"
import { Counter } from "./Counter.ts"

it("works", () => {
  assert.ok(Counter)
})`
    )
  })
})
