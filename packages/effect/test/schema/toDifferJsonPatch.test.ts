import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import * as Arbitrary from "effect/Arbitrary"
import * as DateTime from "effect/DateTime"
import { Assert } from "effect/testing"
import { isDeepStrictEqual } from "node:util"
import { assertSchemaIssueError } from "./assertSchemaIssueError.ts"

/**
 * This suite intentionally avoids re-testing generic JSON Patch behavior
 * (pointer parsing, add/replace/remove mechanics, ordering, etc).
 *
 * It focuses on Schema.toDifferJsonPatch-specific guarantees:
 * - reference preservation when patch is a no-op
 * - reference replacement for root replace
 * - immutability of inputs
 * - schema-specific diff/patch encodings (Number / Date / Defect / DateTimeUtcFromMillis)
 * - property-based roundtrip across a broad set of codecs
 */

const SerializableSymbol = Schema.Symbol.check(
  Schema.makeFilter((symbol) => {
    const key = Symbol.keyFor(symbol)
    return key !== undefined && !/[\n\r\u2028\u2029]/.test(key)
  })
)
const SerializablePropertyKey = Schema.Union([SerializableSymbol, Schema.Finite, Schema.String])

const roundtrip = Effect.fnUntraced(function*<T, E>(codec: Schema.Codec<T, E>) {
  const differ = Schema.toDifferJsonPatch(codec)
  const arbitrary = Arbitrary.schema(Schema.Tuple([codec, codec]))
  const result = yield* Arbitrary.checkEffect(
    arbitrary,
    ([v1, v2]) => {
      // avoid prototype-poisoning-ish values that aren't valid JSON-ish containers for patching
      if (
        [v1, v2].some((value) =>
          typeof value === "object" &&
          value !== null &&
          (Object.getPrototypeOf(value) === null || Object.hasOwn(value as any, "__proto__"))
        )
      ) {
        return true
      }
      const patch = differ.diff(v1, v2)
      const patched = differ.patch(v1, patch)

      // two invalid dates are not considered equal by deepStrictEqual
      if (patched instanceof Date && v2 instanceof Date && Object.is(patched.getTime(), v2.getTime())) {
        return true
      }

      Assert.equals(patched, v2)
      return true
    },
    { runs: 100, seed: "toDifferJsonPatch" }
  )
  Assert.strictEquals(result._tag, "Passed")
})

describe("Schema.toDifferJsonPatch", () => {
  describe("structural guarantees", () => {
    it("patch returns the same reference if nothing changed (no-op patch)", () => {
      const schema = Schema.Struct({ a: Schema.String })
      const differ = Schema.toDifferJsonPatch(schema)
      const value = { a: "a" }

      Assert.strictEquals(differ.patch(value, []), value)
    })

    it("root replace returns the provided reference (no clone)", () => {
      const differ = Schema.toDifferJsonPatch(Schema.Any)

      const newRef = { hello: "world" }
      const out = differ.patch({ old: true }, [{ op: "replace", path: "", value: newRef }])

      Assert.strictEquals(out, newRef)
      Assert.equals(out, newRef)
    })

    it("immutability: patch does not mutate the input", () => {
      const differ = Schema.toDifferJsonPatch(Schema.Any)

      const oldValue = { a: { b: [1, 2, 3] } }
      const snapshot = JSON.parse(JSON.stringify(oldValue))

      const out = differ.patch(oldValue, [
        { op: "replace", path: "/a/b/1", value: 9 },
        { op: "remove", path: "/a/b/2" }
      ])

      Assert.equals(oldValue, snapshot)
      Assert.equals(out, { a: { b: [1, 9] } })
    })
  })

  describe("codec-specific diff/patch semantics", () => {
    it("Number: distinguishes 0 and -0; treats NaN as equal to NaN", () => {
      const differ = Schema.toDifferJsonPatch(Schema.Number)

      Assert.equals(differ.diff(0, -0), [{ op: "replace", path: "", value: -0 }], { equivalence: isDeepStrictEqual })
      Assert.equals(differ.diff(-0, 0), [{ op: "replace", path: "", value: 0 }], { equivalence: isDeepStrictEqual })

      Assert.equals(differ.diff(NaN, NaN), [])
      Assert.equals(differ.diff(Infinity, Infinity), [])
      Assert.equals(differ.diff(-Infinity, -Infinity), [])

      Assert.strictEquals(differ.patch(0, [{ op: "replace", path: "", value: -0 }]), -0)
      Assert.strictEquals(differ.patch(-0, [{ op: "replace", path: "", value: 0 }]), 0)
    })

    it("Date: rejects an invalid Date on diff", () => {
      const differ = Schema.toDifferJsonPatch(Schema.Date)

      const error = Assert.throws(() => differ.diff(new Date("1970-01-01T00:00:00.000Z"), new Date(NaN)))
      assertSchemaIssueError(error, "Expected a valid Date")
    })

    it("Defect: diff encodes an Error to a plain object; patch decodes back to Error", () => {
      const differ = Schema.toDifferJsonPatch(Schema.Defect())

      Assert.equals(differ.diff("", new Error("b")), [{
        op: "replace",
        path: "",
        value: { name: "Error", message: "b" }
      }])

      Assert.equals(
        differ.patch("", [{
          op: "replace",
          path: "",
          value: { name: "Error", message: "b" }
        }]),
        new Error("b")
      )
    })

    it("DateTimeUtcFromMillis: diff uses millis and patch rehydrates DateTime", () => {
      const differ = Schema.toDifferJsonPatch(Schema.DateTimeUtcFromMillis)

      Assert.equals(
        differ.diff(
          DateTime.makeUnsafe("2021-01-01T00:00:00.000Z"),
          DateTime.makeUnsafe("2021-01-01T00:00:00.000Z")
        ),
        []
      )

      Assert.equals(
        differ.diff(
          DateTime.makeUnsafe("2021-01-01T00:00:00.000Z"),
          DateTime.makeUnsafe("2021-01-02T00:00:00.000Z")
        ),
        [{ op: "replace", path: "", value: 1609545600000 }]
      )

      Assert.equals(
        differ.patch(
          DateTime.makeUnsafe("2021-01-01T00:00:00.000Z"),
          [{ op: "replace", path: "", value: 1609545600000 }]
        ),
        DateTime.makeUnsafe("2021-01-02T00:00:00.000Z")
      )
    })
  })

  describe("integration sanity checks", () => {
    it("diff/patch works when root container kind changes", () => {
      const differ = Schema.toDifferJsonPatch(Schema.Any)

      Assert.equals(differ.diff([], {}), [{ op: "replace", path: "", value: {} }])
      Assert.equals(differ.patch([], [{ op: "replace", path: "", value: {} }]), {})
    })

    it("patch throws when asked to do an invalid replace (replace requires existence)", () => {
      const differ = Schema.toDifferJsonPatch(Schema.Any)
      const doc = {}
      Assert.throws(() => differ.patch(doc, [{ op: "replace", path: "/x", value: 1 }]))
    })
  })

  describe("roundtrip (property-based)", () => {
    it.effect("patch(diff(a,b)) round-trips for a wide set of codecs", () =>
      Effect.gen(function*() {
        yield* roundtrip(Schema.Any)

        yield* roundtrip(Schema.String)
        yield* roundtrip(Schema.Number)
        yield* roundtrip(Schema.Boolean)
        yield* roundtrip(Schema.BigInt)
        yield* roundtrip(SerializableSymbol)

        // includes edgey keys without re-testing pointer logic exhaustively
        yield* roundtrip(Schema.Struct({
          a: Schema.String,
          "-": Schema.NullOr(Schema.String),
          "": Schema.String
        }))

        yield* roundtrip(Schema.Record(Schema.String, Schema.Number))
        yield* roundtrip(Schema.StructWithRest(
          Schema.Struct({
            a: Schema.Number,
            "-": Schema.Number,
            "": Schema.Number
          }),
          [Schema.Record(Schema.String, Schema.Number)]
        ))

        yield* roundtrip(Schema.Tuple([Schema.String, Schema.Number]))
        yield* roundtrip(Schema.Array(Schema.Number))

        yield* roundtrip(Schema.TupleWithRest(
          Schema.Tuple([Schema.Number]),
          [Schema.String]
        ))
        yield* roundtrip(Schema.TupleWithRest(
          Schema.Tuple([Schema.Number]),
          [Schema.String, Schema.Boolean]
        ))

        yield* roundtrip(Schema.Union([Schema.String, Schema.Finite]))

        yield* roundtrip(Schema.Finite)
        yield* roundtrip(Schema.Date)
        yield* roundtrip(Schema.URL)
        yield* roundtrip(Schema.RegExp)
        yield* roundtrip(Schema.Duration)
        yield* roundtrip(Schema.DateTimeUtc)
        yield* roundtrip(Schema.Uint8Array)
        yield* roundtrip(SerializablePropertyKey)
        yield* roundtrip(Schema.Option(Schema.String))
        yield* roundtrip(Schema.Result(Schema.Number, Schema.String))
        yield* roundtrip(Schema.ReadonlyMap(Schema.String, Schema.Number))
        yield* roundtrip(Schema.ErrorInstance())
        yield* roundtrip(Schema.Json)
        yield* roundtrip(Schema.Exit(Schema.Number, Schema.String, Schema.Json))

        class A extends Schema.Class<A>("A")({ value: Schema.Number }) {}
        class B extends Schema.Class<B>("B")({ a: A }) {}
        yield* roundtrip(B)

        class E extends Schema.Error<E>("E")({ message: Schema.String }) {}
        yield* roundtrip(E)
      }))
  })
})
