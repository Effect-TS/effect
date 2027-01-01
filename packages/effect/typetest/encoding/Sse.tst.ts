import { Schema, Stream } from "effect"
import * as Sse from "effect/encoding/Sse"
import { describe, expect, it } from "tstyche"

const text = Stream.fail("FooBar") as Stream.Stream<string, string>

describe("Sse", () => {
  it("decoders fail with Retry by default", () => {
    expect(text.pipe(Stream.pipeThroughChannel(Sse.decode()))).type.toBe<
      Stream.Stream<Sse.Event, string | Sse.Retry | Sse.SseError>
    >()
  })

  it("ignoreRetry removes Retry from the error type", () => {
    const options = { ignoreRetry: true } as const
    const data = Schema.Struct({ foo: Schema.String })
    const event = Schema.Struct({ event: Schema.String, data: Schema.String })

    expect(text.pipe(Stream.pipeThroughChannel(Sse.decode(options)))).type.toBe<
      Stream.Stream<Sse.Event, string | Sse.SseError>
    >()
    expect(text.pipe(Stream.pipeThroughChannel(Sse.decodeSchema(event, options)))).type.toBe<
      Stream.Stream<{ readonly event: string; readonly data: string }, string | Sse.SseError | Schema.SchemaError>
    >()
    expect(text.pipe(Stream.pipeThroughChannel(Sse.decodeDataSchema(data, options)))).type.toBe<
      Stream.Stream<
        { readonly event: string; readonly id: string | undefined; readonly data: { readonly foo: string } },
        string | Sse.SseError | Schema.SchemaError
      >
    >()
  })
})
