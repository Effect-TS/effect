import { describe, it } from "@effect/vitest"
import { Schema, SchemaTransformation } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Assert } from "effect/testing"

const getStreamMetadata = (self: HttpApiSchema.StreamSchema) =>
  self._tag === "StreamSse" ?
    {
      mode: self.mode,
      sseMode: self.sseMode,
      contentType: self.contentType,
      events: self.events,
      error: self.error
    } :
    {
      mode: self.mode,
      contentType: self.contentType
    }

describe("HttpApiSchema", () => {
  describe("StreamSse", () => {
    it("stores default metadata", () => {
      const events = Schema.Struct({
        event: Schema.Literal("user.created"),
        data: Schema.String
      })
      const error = Schema.Struct({ reason: Schema.String })
      const stream = HttpApiSchema.StreamSse({ events, error })

      Assert.isTrue(Schema.isSchema(stream))
      Assert.isTrue(HttpApiSchema.isStreamSchema(stream))
      Assert.isTrue(HttpApiSchema.isStreamSse(stream))
      Assert.isFalse(HttpApiSchema.isStreamUint8Array(stream))
      Assert.strictEquals(stream.mode, "sse")
      Assert.strictEquals(stream.sseMode, "events")
      Assert.strictEquals(stream.contentType, "text/event-stream")
      Assert.strictEquals(stream.events, events)
      Assert.strictEquals(stream.error, error)

      const metadata = getStreamMetadata(stream)
      Assert.strictEquals(metadata.mode, "sse")
      Assert.strictEquals(metadata.contentType, "text/event-stream")
      if (metadata.mode === "sse") {
        Assert.strictEquals(metadata.sseMode, "events")
        Assert.strictEquals(metadata.events, events)
        Assert.strictEquals(metadata.error, error)
      }
    })

    it("stores custom content type", () => {
      const events = Schema.Struct({
        event: Schema.Literal("custom"),
        data: Schema.String
      })
      const error = Schema.String
      const stream = HttpApiSchema.StreamSse({
        contentType: "text/event-stream; charset=utf-8",
        events,
        error
      })

      Assert.strictEquals(stream.contentType, "text/event-stream; charset=utf-8")
    })

    it("defaults the stream error schema to Never", () => {
      const events = Schema.Struct({
        event: Schema.Literal("custom"),
        data: Schema.String
      })
      const stream = HttpApiSchema.StreamSse({ events })

      Assert.strictEquals(stream.error, Schema.Never)
    })

    it("creates an event schema from a JSON data schema", () => {
      const Data = Schema.Struct({ id: Schema.String })
      const error = Schema.Struct({ reason: Schema.String })
      const stream = HttpApiSchema.StreamSse({ data: Data, error })
      const encode = Schema.encodeUnknownSync(stream.events)
      const decode = Schema.decodeUnknownSync(stream.events)

      Assert.strictEquals(stream.sseMode, "data")
      Assert.equals(
        encode({ id: undefined, event: "user.created", data: { id: "123" } }),
        { id: undefined, event: "user.created", data: "{\"id\":\"123\"}" }
      )
      Assert.equals(
        decode({ id: undefined, event: "user.created", data: "{\"id\":\"123\"}" }),
        { id: undefined, event: "user.created", data: { id: "123" } }
      )
    })

    it("encodes data with its JSON codec", () => {
      const Data = Schema.Struct({ at: Schema.Date, total: Schema.BigInt })
      const stream = HttpApiSchema.StreamSse({ data: Data })
      const encode = Schema.encodeUnknownSync(stream.events)
      const decode = Schema.decodeUnknownSync(stream.events)
      const data = "{\"at\":\"1970-01-01T00:00:00.000Z\",\"total\":\"1\"}"

      Assert.equals(
        encode({ event: "tick", data: { at: new Date(0), total: 1n } }),
        { event: "tick", data }
      )
      Assert.equals(
        decode({ event: "tick", data }),
        { event: "tick", data: { at: new Date(0), total: 1n } }
      )
    })
  })

  describe("StreamUint8Array", () => {
    it("stores default metadata", () => {
      const stream = HttpApiSchema.StreamUint8Array()

      Assert.isTrue(Schema.isSchema(stream))
      Assert.isTrue(HttpApiSchema.isStreamSchema(stream))
      Assert.isFalse(HttpApiSchema.isStreamSse(stream))
      Assert.isTrue(HttpApiSchema.isStreamUint8Array(stream))
      Assert.strictEquals(stream.mode, "uint8array")
      Assert.strictEquals(stream.contentType, "application/octet-stream")
      Assert.equals(getStreamMetadata(stream), {
        mode: "uint8array",
        contentType: "application/octet-stream"
      })
    })

    it("stores custom content type", () => {
      const stream = HttpApiSchema.StreamUint8Array({
        contentType: "application/custom-binary"
      })

      Assert.strictEquals(stream.contentType, "application/custom-binary")
    })

    it("stores a list of content types with the first as the default", () => {
      const stream = HttpApiSchema.StreamUint8Array({
        contentType: ["application/vnd.docker.raw-stream", "application/vnd.docker.multiplexed-stream"]
      })

      Assert.strictEquals(stream.contentType, "application/vnd.docker.raw-stream")
      Assert.equals(stream.contentTypes, [
        "application/vnd.docker.raw-stream",
        "application/vnd.docker.multiplexed-stream"
      ])
      Assert.equals(HttpApiSchema.StreamUint8Array().contentTypes, ["application/octet-stream"])
    })

    it("rejects empty and duplicate content type lists", () => {
      Assert.match(
        Assert.throws(() => HttpApiSchema.StreamUint8Array({ contentType: [] }), Error).message,
        /content type/i
      )
      Assert.match(
        Assert.throws(() =>
          HttpApiSchema.StreamNdjson({
            schema: Schema.Number,
            contentType: ["application/json", "Application/JSON; charset=utf-8"]
          }), Error).message,
        /content type/i
      )
    })
  })

  describe("WithHeaders", () => {
    it("stores the inner schema and headers schema", () => {
      const headers = Schema.Struct({ "x-total-count": Schema.FiniteFromString })
      const schema = HttpApiSchema.WithHeaders(Schema.String, headers)

      Assert.isTrue(Schema.isSchema(schema))
      Assert.isTrue(HttpApiSchema.isWithHeaders(schema))
      Assert.strictEquals(schema.schema, Schema.String)
      Assert.strictEquals(schema.headers, headers)
    })

    it("does not identify other schemas as WithHeaders", () => {
      Assert.isFalse(HttpApiSchema.isWithHeaders(Schema.String))
      Assert.isFalse(HttpApiSchema.isWithHeaders(HttpApiSchema.StreamUint8Array()))
    })

    it("supports a fields shorthand for headers", () => {
      const schema = HttpApiSchema.WithHeaders(Schema.String, {
        "x-total-count": Schema.FiniteFromString
      })

      Assert.isTrue(Schema.isSchema(schema.headers))
      Assert.equals(Object.keys(schema.headers.fields), ["x-total-count"])
    })

    it("rejects nested WithHeaders schemas", () => {
      const inner = HttpApiSchema.WithHeaders(Schema.String, { "x-a": Schema.String })

      Assert.includes(
        Assert.throws(() => HttpApiSchema.WithHeaders(inner, { "x-b": Schema.String }), Error).message,
        "WithHeaders schemas cannot be nested"
      )
    })

    it("accepts only branded values when decoding", () => {
      const schema = HttpApiSchema.WithHeaders(Schema.String, { "x-a": Schema.String })
      const value = HttpApiSchema.withHeaders({ body: "a", headers: { "x-a": "1" } })

      Assert.strictEquals(Schema.decodeUnknownSync(schema)(value), value)
      Assert.throws(() => Schema.decodeUnknownSync(schema)({ body: "a", headers: { "x-a": "1" } }))
    })

    it("keeps the wrapper intact through annotate", () => {
      const headers = Schema.Struct({ "x-a": Schema.String })
      const schema = HttpApiSchema.WithHeaders(Schema.String, headers).annotate({ description: "described" })

      Assert.isTrue(HttpApiSchema.isWithHeaders(schema))
      Assert.strictEquals(schema.schema, Schema.String)
      Assert.strictEquals(schema.headers, headers)
    })

    it("resolves the status from the wrapper first, falling through to the inner schema", () => {
      const headers = Schema.Struct({ "x-a": Schema.String })

      const onInner = HttpApiSchema.WithHeaders(Schema.String.pipe(HttpApiSchema.status(201)), headers)
      Assert.strictEquals(HttpApiSchema.getStatusSuccessSchema(onInner), 201)

      const onWrapper = HttpApiSchema.WithHeaders(Schema.String, headers).pipe(HttpApiSchema.status(202))
      Assert.isTrue(HttpApiSchema.isWithHeaders(onWrapper))
      Assert.strictEquals(HttpApiSchema.getStatusSuccessSchema(onWrapper), 202)

      const onBoth = HttpApiSchema.WithHeaders(Schema.String.pipe(HttpApiSchema.status(201)), headers)
        .pipe(HttpApiSchema.status(202))
      Assert.strictEquals(HttpApiSchema.getStatusSuccessSchema(onBoth), 202)

      const onNeither = HttpApiSchema.WithHeaders(Schema.String, headers)
      Assert.strictEquals(HttpApiSchema.getStatusSuccessSchema(onNeither), 200)

      Assert.strictEquals(HttpApiSchema.getStatusSuccessSchema(Schema.String.pipe(HttpApiSchema.status(201))), 201)
    })

    it("resolves the response encoding from the wrapper first, falling through to the inner schema", () => {
      const headers = Schema.Struct({ "x-a": Schema.String })

      const onInner = HttpApiSchema.WithHeaders(Schema.String.pipe(HttpApiSchema.asText()), headers)
      Assert.strictEquals(HttpApiSchema.getResponseEncodingSchema(onInner)._tag, "Text")

      const onWrapper = HttpApiSchema.WithHeaders(Schema.String, headers).pipe(
        HttpApiSchema.asJson({ contentType: "application/vnd.custom+json" })
      )
      Assert.isTrue(HttpApiSchema.isWithHeaders(onWrapper))
      Assert.strictEquals(
        HttpApiSchema.getResponseEncodingSchema(onWrapper).contentType,
        "application/vnd.custom+json"
      )

      const onNeither = HttpApiSchema.WithHeaders(Schema.String, headers)
      Assert.strictEquals(HttpApiSchema.getResponseEncodingSchema(onNeither)._tag, "Json")
    })
  })

  describe("withHeaders", () => {
    it("constructs a branded response value", () => {
      const value = HttpApiSchema.withHeaders({ body: "a", headers: { "x-a": "1" } })

      Assert.strictEquals(value.body, "a")
      Assert.equals(value.headers, { "x-a": "1" })
    })
  })

  describe("encodeToWithHeaders", () => {
    class UserNotFound extends Schema.TaggedError<UserNotFound>()("UserNotFound", {
      userId: Schema.Int
    }) {}

    const WrappedUserNotFound = UserNotFound.pipe(
      HttpApiSchema.encodeToWithHeaders({
        body: HttpApiSchema.Empty(404),
        headers: { "x-user-id": Schema.Int }
      }, {
        decode: ({ headers }) => new UserNotFound({ userId: headers["x-user-id"] }),
        encode: (error) => ({
          headers: { "x-user-id": error.userId },
          body: undefined
        })
      })
    )

    it("encodes to a body and headers pair", () => {
      Assert.equals(
        Schema.encodeSync(WrappedUserNotFound)(new UserNotFound({ userId: 1 })),
        { body: undefined, headers: { "x-user-id": 1 } }
      )
    })

    it("decodes a pair back to the source type", () => {
      Assert.equals(
        Schema.decodeUnknownSync(WrappedUserNotFound)({ body: undefined, headers: { "x-user-id": 1 } }),
        new UserNotFound({ userId: 1 })
      )
    })

    it("resolves the status from the body schema", () => {
      Assert.strictEquals(HttpApiSchema.getStatusError(WrappedUserNotFound.ast), 404)
    })

    it("resolves the response encoding from the body schema", () => {
      const schema = Schema.String.pipe(
        HttpApiSchema.encodeToWithHeaders({
          body: Schema.String.pipe(HttpApiSchema.asText()),
          headers: { "x-a": Schema.String }
        }, {
          decode: ({ body }) => body,
          encode: (value) => ({ body: value, headers: { "x-a": "1" } })
        })
      )

      Assert.strictEquals(HttpApiSchema.getResponseEncoding(schema.ast)._tag, "Text")
    })

    it("defaults the response encoding to Json", () => {
      Assert.strictEquals(HttpApiSchema.getResponseEncoding(WrappedUserNotFound.ast)._tag, "Json")
    })

    it("uses the body defaults instead of source response metadata", () => {
      const schema = Schema.String.pipe(
        HttpApiSchema.status(429),
        HttpApiSchema.asText(),
        HttpApiSchema.encodeToWithHeaders({
          body: Schema.String,
          headers: { "x-note": Schema.String }
        }, {
          decode: ({ body }) => body,
          encode: (body) => ({ body, headers: { "x-note": "test" } })
        })
      )

      Assert.equals({
        status: HttpApiSchema.getStatusError(schema.ast),
        encoding: HttpApiSchema.getResponseEncoding(schema.ast)
      }, {
        status: 500,
        encoding: { _tag: "Json", contentType: "application/json" }
      })
    })

    it("distinguishes reflected declared parts from an ordinary pair transformation", () => {
      const Body = Schema.Array(Schema.String)
      const headers = { "x-total": Schema.String }
      const Page = Schema.Struct({ rows: Body, total: Schema.String })
      const transformation = {
        decode: ({ body, headers }: { body: typeof Body.Type; headers: { "x-total": string } }) => ({
          rows: body,
          total: headers["x-total"]
        }),
        encode: (page: typeof Page.Type) => ({ body: page.rows, headers: { "x-total": page.total } })
      }
      const PageWithHeaders = Page.pipe(HttpApiSchema.encodeToWithHeaders({ body: Body, headers }, transformation))
      const PageFromPair = Schema.Struct({ body: Body, headers: Schema.Struct(headers) }).pipe(
        Schema.decodeTo(Page, SchemaTransformation.transform(transformation))
      )

      const api = HttpApi.make("Api").add(
        HttpApiGroup.make("pages").add(
          HttpApiEndpoint.get("split", "/split", { success: PageWithHeaders }),
          HttpApiEndpoint.get("pair", "/pair", { success: PageFromPair })
        )
      )
      const reflected: Record<string, ReturnType<typeof HttpApiSchema.getEncodeToWithHeadersParts>> = {}
      HttpApi.reflect(api, {
        onGroup: () => {},
        onEndpoint: ({ endpoint, successes }) => {
          reflected[endpoint.identifier] = HttpApiSchema.getEncodeToWithHeadersParts(successes.get(200)![0])
        }
      })
      Assert.strictEquals(reflected.split?.body, Body)
      Assert.strictEquals(reflected.split?.headers.fields["x-total"], headers["x-total"])
      Assert.isUndefined(reflected.pair)
    })
  })

  it("does not identify buffered schemas as stream schemas", () => {
    Assert.isFalse(HttpApiSchema.isStreamSchema(Schema.String))
    Assert.isFalse(HttpApiSchema.isStreamSchema(Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array())))
  })

  describe("status", () => {
    it("accepts status literals", () => {
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(Schema.String.pipe(HttpApiSchema.status("Created")).ast), 201)
      Assert.strictEquals(HttpApiSchema.getStatusError(Schema.String.pipe(HttpApiSchema.status("Conflict")).ast), 409)
    })

    it("uses the last of status and the httpApiStatus annotation", () => {
      const created = Schema.String.pipe(HttpApiSchema.status(201))
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(created.annotate({ httpApiStatus: 202 }).ast), 202)
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(created.annotate({ httpApiStatus: undefined }).ast), 200)
      const annotated = Schema.String.annotate({ httpApiStatus: 404 }).check(Schema.isMinLength(1))
      Assert.strictEquals(HttpApiSchema.getStatusError(annotated.ast), 404)
      Assert.strictEquals(HttpApiSchema.getStatusError(annotated.pipe(HttpApiSchema.status(409)).ast), 409)
    })

    it("preserves the status when adding checks", () => {
      const check = Schema.isMinLength(1)
      const created = Schema.String.check(check).pipe(HttpApiSchema.status(201)).check(check)
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(created.ast), 201)

      const annotated = created.annotate({ httpApiStatus: 202 }).check(check)
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(annotated.ast), 202)

      const updated = annotated.pipe(HttpApiSchema.status(203)).check(check)
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(updated.ast), 203)

      const cleared = updated.annotate({ httpApiStatus: undefined }).check(check)
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(cleared.ast), 200)
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(cleared.pipe(HttpApiSchema.status(201)).ast), 201)
    })

    it("resolves status annotations inside check groups", () => {
      const group = Schema.makeFilterGroup([
        Schema.isMinLength(1, { httpApiStatus: 201 }),
        Schema.makeFilterGroup([Schema.isMaxLength(100, { httpApiStatus: 202 })])
      ])
      const schema = Schema.String.check(group).check(Schema.isTrimmed())

      Assert.strictEquals(HttpApiSchema.getStatusSuccess(schema.ast), 202)
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(schema.pipe(HttpApiSchema.status(203)).ast), 203)

      const cleared = Schema.String.check(group.annotate({ httpApiStatus: undefined }))
      Assert.strictEquals(HttpApiSchema.getStatusSuccess(cleared.ast), 200)
    })
  })
})
