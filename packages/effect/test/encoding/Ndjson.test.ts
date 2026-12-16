import { describe, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import * as Ndjson from "effect/encoding/Ndjson"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"

const encoder = new TextEncoder()

const collect = Effect.fnUntraced(function*<A, E>(stream: Stream.Stream<A, E>) {
  const values: Array<A> = []
  const error = yield* stream.pipe(
    Stream.runForEach((value) => Effect.sync(() => values.push(value))),
    Effect.flip
  )
  return { values, error }
})

describe("Ndjson", () => {
  it.effect("fails for values without a JSON representation", () =>
    Effect.gen(function*() {
      const inputs = [undefined, () => {}, Symbol("x")]

      for (const input of inputs) {
        const error = yield* Stream.make(input).pipe(
          Stream.pipeThroughChannel(Ndjson.encodeString()),
          Stream.runCollect,
          Effect.flip
        )

        Assert.instanceOf(error, Ndjson.NdjsonError)
        Assert.strictEquals(error.kind, "Pack")
      }
    }))

  it.effect("decodeSchema decodes records split across Uint8Array chunks", () =>
    Effect.gen(function*() {
      const messages = yield* Stream.make(
        new TextEncoder().encode("{\"foo\":\"bar\"}\n")
      ).pipe(
        Stream.pipeThroughChannel(Ndjson.decodeSchema(Schema.Struct({ foo: Schema.String }))()),
        Stream.runCollect
      )

      Assert.equals([...messages], [{ foo: "bar" }])
    }))

  it.effect("decode handles a leading BOM, CRLF split across chunks and a bare CR", () =>
    Effect.gen(function*() {
      const values = yield* Stream.fromArrays(
        [new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("1\r")])],
        [encoder.encode("\n2\r")],
        [encoder.encode("3\n")]
      ).pipe(
        Stream.pipeThroughChannel(Ndjson.decode()),
        Stream.runCollect
      )

      Assert.equals(values, [1, 2, 3])
    }))

  it.effect("ignoreEmptyLines skips lines containing only spaces or tabs", () =>
    Effect.gen(function*() {
      const input = "1\n \t\n2\n\t"
      const fromString = yield* Stream.make(input).pipe(
        Stream.pipeThroughChannel(Ndjson.decodeString({ ignoreEmptyLines: true })),
        Stream.runCollect
      )
      const fromBytes = yield* Stream.make(encoder.encode(input)).pipe(
        Stream.pipeThroughChannel(Ndjson.decode({ ignoreEmptyLines: true })),
        Stream.runCollect
      )

      Assert.equals(fromString, [1, 2])
      Assert.equals(fromBytes, [1, 2])
    }))

  it.effect("decode fails a line over maxLineBytes before reading the rest of it", () =>
    Effect.gen(function*() {
      const { error, values } = yield* collect(
        Stream.make(encoder.encode("\"é\"\r\n\"éé")).pipe(
          Stream.concat(Stream.fail("read past the oversized line")),
          Stream.pipeThroughChannel(Ndjson.decode({ maxLineBytes: 4 }))
        )
      )

      Assert.equals(values, ["é"])
      Assert.instanceOf(error, Ndjson.NdjsonError)
      Assert.strictEquals(error.reason, "LineTooLarge")
    }))

  it("identifies Ndjson errors", () => {
    Assert.isTrue(Ndjson.isNdjsonError(new Ndjson.NdjsonError({ kind: "Pack", cause: new Error("boom") })))
    Assert.isFalse(Ndjson.isNdjsonError({ _tag: "NdjsonError" }))
    Assert.isFalse(Ndjson.isNdjsonError(null))
  })
})
