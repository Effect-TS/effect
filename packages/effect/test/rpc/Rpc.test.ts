import { describe, it } from "@effect/vitest"
import { Cause, Context, Effect, Exit, Option, Schema } from "effect"
import { Headers } from "effect/http"
import { Rpc, RpcGroup } from "effect/rpc"
import { RequestId } from "effect/rpc/RpcMessage"
import * as RpcSchema from "effect/rpc/RpcSchema"
import { Assert } from "effect/testing"

const TestGroup = RpcGroup.make(
  Rpc.make("one"),
  Rpc.make("two", {
    success: Schema.String
  })
)

describe("Rpc", () => {
  it.effect("can implement a single handler", () =>
    Effect.gen(function*() {
      const TwoHandler = TestGroup.toLayerHandler("two", () => Effect.succeed("two"))
      const handler = yield* TestGroup.accessHandler("two").pipe(
        Effect.provide(TwoHandler)
      )
      const result = yield* handler(void 0, {
        client: {
          id: 1,
          annotations: Context.empty(),
          annotate() {
            return this
          }
        },
        requestId: RequestId("1"),
        remoteParentSpan: undefined,
        headers: Headers.empty
      })
      Assert.strictEquals(result, "two")
    }))

  it("exitSchema uses custom defect schema", () => {
    const rpc = Rpc.make("customDefect", {
      success: Schema.String,
      defect: Schema.Any
    })

    const schema = Rpc.exitSchema(rpc)
    const encode = Schema.encodeSync(schema)
    const decode = Schema.decodeSync(schema)

    const error = { message: "boom", stack: "Error: boom\n  at foo.ts:1", code: 42 }
    const exit = Exit.die(error)

    const roundTripped = decode(encode(exit))

    Assert.ok(Exit.isFailure(roundTripped))
    const defect = Cause.squash(roundTripped.cause)
    Assert.equals(defect, error)
  })

  it("JSON-encoded interrupt exits use null for a missing fiberId", () => {
    const codec = Schema.toCodecJson(Rpc.exitSchema(Rpc.make("probe")))
    const encoded = Schema.encodeSync(codec)(Exit.interrupt())

    Assert.equals(encoded, {
      _tag: "Failure",
      cause: [{ _tag: "Interrupt", fiberId: null }]
    })
    Assert.equals(Schema.decodeSync(codec)(encoded), Exit.interrupt())
    Assert.equals(Schema.encodeSync(codec)(Schema.decodeSync(codec)(encoded)), encoded)
  })

  it("RpcSchema.getStreamSchemas returns Option", () => {
    const plain = Rpc.make("plainSchemas", { success: Schema.String })
    const stream = Rpc.make("streamSchemas", {
      success: Schema.String,
      error: Schema.Number,
      stream: true
    })
    const none = RpcSchema.getStreamSchemas(plain.successSchema)
    Assert.ok(Option.isNone(none))

    const some = RpcSchema.getStreamSchemas(stream.successSchema)
    if (Option.isNone(some)) {
      Assert.fail("Expected stream schema")
    }
    Assert.strictEquals(some.value.success, Schema.String)
    Assert.strictEquals(some.value.error, Schema.Number)
  })

  it("RpcGroup supports pipe on fresh and derived groups", () => {
    const group = RpcGroup.make(Rpc.make("one"))
    const derived = group.add(Rpc.make("two"))

    Assert.strictEquals(group.pipe((g) => g), group)
    Assert.strictEquals(derived.pipe((g) => g.requests.size, (n) => n + 1), 3)
  })
})
