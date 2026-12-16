import { describe, it } from "@effect/vitest"
import { Effect, Formatter, Redacted, Schema } from "effect"
import { UrlParams } from "effect/http"
import { Assert } from "effect/testing"

describe("UrlParams", () => {
  describe("fromInput", () => {
    it("coerces null to a string", () => {
      Assert.equals(UrlParams.fromInput({ filter: null }).params, [["filter", "null"]])
    })

    it("sends Redacted values but hides them from inspection", () => {
      const params = UrlParams.fromInput({ remote: Redacted.make("param-secret"), q: "visible" })
      Assert.strictEquals(UrlParams.toString(params), "remote=param-secret&q=visible")
      const output = Formatter.format(params)
      Assert.notIncludes(output, "param-secret")
      Assert.includes(output, "visible")
    })
  })

  describe("transform", () => {
    it("preserves redaction when rebuilding pairs", () => {
      const params = UrlParams.transform(
        UrlParams.fromInput({ remote: Redacted.make("param-secret") }),
        (pairs) => pairs.map(([key, value]) => [key, value])
      )
      Assert.strictEquals(UrlParams.toString(params), "remote=param-secret")
      Assert.notIncludes(Formatter.format(params), "param-secret")
    })
  })

  describe("setAll", () => {
    it("does not retain parameters when reusing UrlParams overrides", () => {
      const overrides = UrlParams.fromInput({ sort: "name" })

      UrlParams.setAll(UrlParams.fromInput({ page: 1 }), overrides)
      Assert.strictEquals(
        UrlParams.toString(UrlParams.setAll(UrlParams.fromInput({ page: 2 }), overrides)),
        "sort=name&page=2"
      )
    })
  })

  describe("redactUrl", () => {
    it.each([
      {
        url: "https://api.test/path?sig=secret&page=1#sig=fragment",
        names: undefined,
        expected: "https://api.test/path?sig=REDACTED&page=1#sig=fragment"
      },
      {
        url: "/path?%73ig=a&Sig=b&sig&page=1",
        names: undefined,
        expected: "/path?%73ig=REDACTED&Sig=REDACTED&sig&page=1"
      },
      {
        url: "/file?X-Amz-Credential=a&X-Amz-Expires=60&X-Amz-Security-Token=b&X-Amz-Signature=c",
        names: undefined,
        expected:
          "/file?X-Amz-Credential=REDACTED&X-Amz-Expires=60&X-Amz-Security-Token=REDACTED&X-Amz-Signature=REDACTED"
      },
      { url: "/path/@user?page=a@b", names: undefined, expected: "/path/@user?page=a@b" },
      {
        url: "https://user:password@api.test/path",
        names: undefined,
        expected: "https://REDACTED:REDACTED@api.test/path"
      },
      {
        url: "https://user:password@api.test/path?sig=secret",
        names: [],
        expected: "https://REDACTED:REDACTED@api.test/path?sig=secret"
      },
      {
        url: " https://user:password@api.test/path",
        names: undefined,
        expected: " https://REDACTED:REDACTED@api.test/path"
      },
      {
        url: "https:////user:password@api.test/path",
        names: [],
        expected: "https:////REDACTED:REDACTED@api.test/path"
      },
      {
        url: "ht\ttps:\n//user:password@api.test/path",
        names: undefined,
        expected: "ht\ttps:\n//REDACTED:REDACTED@api.test/path"
      },
      { url: "https:/\\user:password@api.test/path", names: [], expected: "https:/\\REDACTED:REDACTED@api.test/path" }
    ])("redacts $url", ({ expected, names, url }) => {
      Assert.strictEquals(UrlParams.redactUrl(url, names), expected)
    })
  })

  describe("CurrentRedactedNames", () => {
    it.effect("replaces the default names when provided", () =>
      Effect.gen(function*() {
        const output = Formatter.format(UrlParams.fromInput({ token: "token-secret", sig: "sig-visible" }))
        Assert.notIncludes(output, "token-secret")
        Assert.includes(output, "sig-visible")
      }).pipe(Effect.provideService(UrlParams.CurrentRedactedNames, ["token"])))
  })

  describe("Schema.UrlParams", () => {
    it("round-trips ordered pairs with the serializer annotation", () => {
      const iso = Schema.toIso(Schema.UrlParams)
      const params = UrlParams.make([["a", "1"], ["b", "2"]])
      Assert.success(iso.getResult(params), [["a", "1"], ["b", "2"]])
      Assert.success(iso.replaceResult([["a", "1"], ["b", "3"]], params), UrlParams.make([["a", "1"], ["b", "3"]]))
    })
  })

  it("getFirst and getLast return Option", () => {
    const params = UrlParams.fromInput([[
      "foo",
      "a"
    ], [
      "foo",
      "b"
    ]])
    Assert.some(UrlParams.getFirst(params, "foo"), "a")
    Assert.some(UrlParams.getLast(params, "foo"), "b")
    Assert.isNone(UrlParams.getFirst(params, "bar"))
    Assert.isNone(UrlParams.getLast(params, "bar"))
  })

  it("JsonFromUrlParamsField applies a JSON reviver", () => {
    const schema = Schema.JsonFromUrlParamsField("json", {
      reviver: (key, value) => key === "value" ? "revived" : value
    }).pipe(Schema.decodeTo(Schema.Struct({ value: Schema.String })))

    Assert.equals(
      Schema.decodeSync(schema)(UrlParams.fromInput({ json: "{\"value\":\"original\"}" })),
      { value: "revived" }
    )
  })

  it("RecordFromUrlParams preserves single and repeated values", () => {
    const params = UrlParams.make([["a", "1"], ["a", "2"], ["b", "3"]])

    Assert.equals(Schema.decodeSync(Schema.RecordFromUrlParams)(params), {
      a: ["1", "2"],
      b: "3"
    })
    Assert.equals(
      Schema.encodeSync(Schema.RecordFromUrlParams)({ a: ["1", "2"], b: "3" }),
      params
    )
  })
})
