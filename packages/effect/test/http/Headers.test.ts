import { describe, it } from "@effect/vitest"
import { DateTime, Duration, Redacted, Result, Schema } from "effect"
import { Headers } from "effect/http"
import { Assert } from "effect/testing"

describe("Headers", () => {
  describe("Schema.Headers", () => {
    it("serializer annotation", () => {
      const _Accept = Schema.toIso(Schema.Headers).at("Accept")
      const headers = Headers.fromRecordUnsafe({
        "Accept": "application/json, text/plain, */*",
        "Cache-Control": "no-cache"
      })
      Assert.success(_Accept.getResult(headers), "application/json, text/plain, */*")
      Assert.success(
        _Accept.replaceResult("application/json", headers),
        Headers.fromRecordUnsafe({
          "accept": "application/json",
          "cache-control": "no-cache"
        })
      )
    })
  })

  it("does not expose inspectable prototype methods during for..in iteration", () => {
    const headers = Headers.fromInput({ foo: "bar" })
    const keys: Array<string> = []

    for (const key in headers) {
      keys.push(key)
    }

    Assert.equals(keys, ["foo"])
  })

  it("fromInput joins repeated names in iterable input", () => {
    const headers = Headers.fromInput([["Accept", "text/html"], ["accept", "application/json"]])
    Assert.equals({ ...headers }, { accept: "text/html, application/json" })
  })

  it("append creates, joins and ignores an empty value", () => {
    const created = Headers.append(Headers.empty, "Vary", "Accept")
    const joined = Headers.append(created, "vary", "Origin")
    Assert.equals({ ...created }, { vary: "Accept" })
    Assert.equals({ ...joined }, { vary: "Accept, Origin" })
    Assert.equals({ ...Headers.append(joined, "Vary", "") }, { vary: "Accept, Origin" })
  })

  it("remove", () => {
    const headers = Headers.fromInput({ foo: "bar", baz: "qux", hello: "world" })
    const result = Headers.remove(headers, "baz")
    Assert.equals({ ...result }, { foo: "bar", hello: "world" })
  })

  it("removeMany deletes multiple headers", () => {
    const headers = Headers.fromInput({ foo: "bar", baz: "qux", hello: "world" })
    const result = Headers.removeMany(headers, ["baz", "hello"])
    Assert.equals({ ...result }, { foo: "bar" })
  })

  it("removeMany normalizes keys to lowercase", () => {
    const headers = Headers.fromInput({ "Content-Type": "text/plain", "X-Custom": "value", keep: "me" })
    const result = Headers.removeMany(headers, ["Content-Type", "X-CUSTOM"])
    Assert.equals({ ...result }, { keep: "me" })
  })

  it("isRedactedName matches string patterns exactly, ignoring case, and regex patterns as given", () => {
    const patterns = ["X-Api-Key", /^x-secret-/]
    Assert.isTrue(Headers.isRedactedName("x-API-key", patterns))
    Assert.isFalse(Headers.isRedactedName("x-api-key-id", patterns))
    Assert.isTrue(Headers.isRedactedName("x-secret-one", patterns))
    Assert.isFalse(Headers.isRedactedName("X-Secret-One", patterns))
    // "İ" lower-cases to "i\u0307", which changes the length.
    Assert.isTrue(Headers.isRedactedName("x-İd", ["X-I\u0307D"]))
  })

  it("works with for..in based headers polyfills", () => {
    const effectHeaders = Headers.fromInput({ foo: "bar" })
    const nativeHeaders = new globalThis.Headers()

    Assert.doesNotThrow(() => {
      for (const key in effectHeaders) {
        nativeHeaders.append(key, effectHeaders[key])
      }
    })

    Assert.strictEquals(nativeHeaders.get("foo"), "bar")
  })

  it("get returns Option", () => {
    const headers = Headers.fromInput({ foo: "bar" })
    Assert.some(Headers.get(headers, "foo"), "bar")
    Assert.isNone(Headers.get(headers, "missing"))
  })

  it("redacts each header independently with a global pattern", () => {
    const result = Headers.redact(
      Headers.fromInput({ "x-secret-one": "one", "x-secret-two": "two" }),
      /^x-secret-/g
    )

    Assert.isTrue(Redacted.isRedacted(result["x-secret-one"]))
    Assert.isTrue(Redacted.isRedacted(result["x-secret-two"]))
  })

  it("checks each header independently with a sticky pattern", () => {
    const pattern = /^x-secret-/y

    Assert.isTrue(Headers.isRedactedName("x-secret-one", [pattern]))
    Assert.isTrue(Headers.isRedactedName("x-secret-two", [pattern]))
  })

  it("preserves caller-owned stateful pattern cursors", () => {
    const redactPattern = /^x-secret/g
    const namePattern = /^x-secret/y
    redactPattern.lastIndex = 3
    namePattern.lastIndex = 4

    Headers.redact(Headers.fromInput({ "x-secret": "value" }), redactPattern)
    Headers.isRedactedName("x-secret", [namePattern])

    Assert.strictEquals(redactPattern.lastIndex, 3)
    Assert.strictEquals(namePattern.lastIndex, 4)
  })
})

// 1994-11-06T08:49:37Z, the example date of RFC 9110 §5.6.7
const httpDateMillis = 784_111_777_000

const withTimeZone = <A>(timeZone: string, body: () => A): A => {
  const previous = process.env.TZ
  process.env.TZ = timeZone
  try {
    return body()
  } finally {
    if (previous === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = previous
    }
  }
}

describe("HttpDate", () => {
  it("parses every RFC 9110 format as UTC, whatever the process time zone", () => {
    withTimeZone("America/New_York", () => {
      for (
        const input of [
          "Sun, 06 Nov 1994 08:49:37 GMT",
          "Sunday, 06-Nov-94 08:49:37 GMT",
          "Sun Nov  6 08:49:37 1994"
        ]
      ) {
        const date = Result.getOrThrow(Headers.parseHttpDate(input))
        Assert.strictEquals(DateTime.toEpochMillis(date), httpDateMillis, input)
      }
    })
  })

  it("rejects values that are not HTTP dates", () => {
    for (const input of ["1994-11-06T08:49:37Z", "120", "", "Sun, 06 Nov 1994 08:49:37 PST"]) {
      const result = Headers.parseHttpDate(input)
      Assert.isTrue(Result.isFailure(result) && result.failure.reason._tag === "InvalidHttpDate", input)
    }
  })

  it("fails with a HeaderParseError", () => {
    const result = Headers.parseHttpDate("tomorrow")
    Assert.isFailure(result)
    Assert.strictEquals(result.failure._tag, "HeaderParseError")
    Assert.isTrue(Headers.isHeaderParseError(result.failure))
  })

  it("reads RFC 850 two-digit years with a fixed pivot: 70-99 as 19xx, 00-69 as 20xx", () => {
    const year = (input: string) => DateTime.toDateUtc(Result.getOrThrow(Headers.parseHttpDate(input))).getUTCFullYear()
    Assert.strictEquals(year("Thursday, 01-Jan-70 00:00:00 GMT"), 1970)
    Assert.strictEquals(year("Wednesday, 31-Dec-69 23:59:59 GMT"), 2069)
    Assert.strictEquals(year("Saturday, 01-Jan-00 00:00:00 GMT"), 2000)
  })

  it("reads a leap second as the following second", () => {
    const leap = Result.getOrThrow(Headers.parseHttpDate("Sat, 31 Dec 2016 23:59:60 GMT"))
    Assert.strictEquals(DateTime.formatIso(leap), "2017-01-01T00:00:00.000Z")
  })

  it("formats as IMF-fixdate", () => {
    Assert.strictEquals(Headers.formatHttpDate(DateTime.makeUnsafe(httpDateMillis)), "Sun, 06 Nov 1994 08:49:37 GMT")
  })

  it("Schema.DateTimeUtcFromHttpDate decodes any format and encodes IMF-fixdate", () => {
    const decoded = Schema.decodeSync(Schema.DateTimeUtcFromHttpDate)("Sun Nov  6 08:49:37 1994")
    Assert.strictEquals(DateTime.toEpochMillis(decoded), httpDateMillis)
    Assert.strictEquals(Schema.encodeSync(Schema.DateTimeUtcFromHttpDate)(decoded), "Sun, 06 Nov 1994 08:49:37 GMT")
    Assert.throws(() => Schema.decodeSync(Schema.DateTimeUtcFromHttpDate)("tomorrow"))
  })
})

describe("RetryAfter", () => {
  it("parses whole seconds", () => {
    const value = Result.getOrThrow(Headers.parseRetryAfter("120"))
    Assert.strictEquals(value._tag, "Duration")
    if (value._tag === "Duration") {
      Assert.strictEquals(Duration.toMillis(value.duration), 120_000)
    }
    Assert.strictEquals(Headers.formatRetryAfter(value), "120")
  })

  it("parses an HTTP date", () => {
    const value = Result.getOrThrow(Headers.parseRetryAfter("Sun Nov  6 08:49:37 1994"))
    Assert.strictEquals(value._tag, "DateTime")
    if (value._tag === "DateTime") {
      Assert.strictEquals(DateTime.toEpochMillis(value.dateTime), httpDateMillis)
    }
    Assert.strictEquals(Headers.formatRetryAfter(value), "Sun, 06 Nov 1994 08:49:37 GMT")
  })

  it("rejects negative, fractional, exponent and non-finite seconds", () => {
    for (const input of ["-5", "1.5", "1e3", "Infinity", "", "soon"]) {
      const result = Headers.parseRetryAfter(input)
      Assert.isTrue(Result.isFailure(result) && result.failure.reason._tag === "InvalidRetryAfter", input)
    }
  })

  it("parses and formats seconds beyond the safe integer range exactly", () => {
    const input = "1000000000000000000000"
    const value = Result.getOrThrow(Headers.parseRetryAfter(input))
    Assert.strictEquals(Duration.toNanosUnsafe(Headers.retryAfterDelay(value, 0)), 10n ** 30n)
    Assert.strictEquals(Headers.formatRetryAfter(value), input)
    Assert.strictEquals(
      Schema.encodeSync(Schema.RetryAfterFromString)(Schema.decodeSync(Schema.RetryAfterFromString)(input)),
      input
    )
  })

  it("retryAfterDuration rounds fractions up on the wire, clamps negatives and rejects infinity", () => {
    const fractional = Headers.retryAfterDuration(Duration.millis(1500))
    Assert.strictEquals(Headers.formatRetryAfter(fractional), "2")
    Assert.strictEquals(Duration.toMillis(Headers.retryAfterDelay(fractional, 0)), 1500)
    const negative = Headers.retryAfterDuration(Duration.seconds(-5))
    Assert.strictEquals(Headers.formatRetryAfter(negative), "0")
    Assert.strictEquals(Duration.toMillis(Headers.retryAfterDelay(negative, 0)), 0)
    Assert.throws(() => Headers.retryAfterDuration(Duration.infinity))
  })

  it("delay is measured from now and never negative", () => {
    const seconds = Result.getOrThrow(Headers.parseRetryAfter("120"))
    Assert.strictEquals(Duration.toMillis(Headers.retryAfterDelay(seconds, httpDateMillis)), 120_000)
    const date = Result.getOrThrow(Headers.parseRetryAfter("Sun, 06 Nov 1994 08:49:37 GMT"))
    Assert.strictEquals(Duration.toMillis(Headers.retryAfterDelay(date, httpDateMillis - 30_000)), 30_000)
    Assert.strictEquals(Duration.toMillis(Headers.retryAfterDelay(date, httpDateMillis + 30_000)), 0)
  })

  it("Schema.RetryAfterFromString round trips and rejects invalid values", () => {
    const decoded = Schema.decodeSync(Schema.RetryAfterFromString)("120")
    Assert.strictEquals(decoded._tag, "Duration")
    Assert.strictEquals(Schema.encodeSync(Schema.RetryAfterFromString)(decoded), "120")
    Assert.throws(() => Schema.decodeSync(Schema.RetryAfterFromString)("-5"))
  })

  it("Schema.RetryAfter accepts only finite, non-negative durations", () => {
    const is = Schema.is(Schema.RetryAfter)
    Assert.isTrue(is({ _tag: "Duration", duration: Duration.seconds(5) }))
    Assert.isFalse(is({ _tag: "Duration", duration: Duration.seconds(-5) }))
    Assert.isFalse(is({ _tag: "Duration", duration: Duration.infinity }))
  })
})

describe("Link", () => {
  it("parses quoted values containing commas and semicolons and multiple relation types", () => {
    Assert.equals(
      Headers.parseLink("</items?page=2>; title=\"Page 2, continued; details\"; rel=\"next last\""),
      [{ target: "/items?page=2", rel: ["next", "last"], params: { title: "Page 2, continued; details" } }]
    )
  })

  it("parses mixed case names, tokens, valueless and repeated parameters and title*", () => {
    Assert.equals(
      Headers.parseLink(
        "<https://a.example/app.js>; REL=Preload; AS=script; nopush, " +
          "<https://b.example/de>; rel=\"alternate\"; hreflang=de; hreflang=fr; title=\"plain\"; title*=UTF-8''Gr%C3%BC%C3%9Fe"
      ),
      [
        { target: "https://a.example/app.js", rel: ["preload"], params: { as: "script", nopush: "" } },
        { target: "https://b.example/de", rel: ["alternate"], params: { hreflang: "de", title: "Grüße" } }
      ]
    )
  })

  it("stops at malformed input and keeps the links read so far", () => {
    Assert.equals(Headers.parseLink("<a>; rel=\"next\", garbage"), [{ target: "a", rel: ["next"], params: {} }])
    Assert.equals(Headers.parseLink("garbage"), [])
    Assert.equals(Headers.parseLink("<a>; title=\"x\\"), [{ target: "a", rel: [], params: { title: "x" } }])
  })

  it("ends parameter names at whitespace and keeps the first rel and extended parameter", () => {
    Assert.equals(Headers.parseLink("<a>; rel=next; anchor junk, <b>; rel=last"), [
      { target: "a", rel: ["next"], params: { anchor: "" } }
    ])
    Assert.equals(
      Headers.parseLink("<a>; rel=prev; rel*=UTF-8''next; title=plain; title*=bad; title*=UTF-8''later"),
      [{ target: "a", rel: ["prev"], params: { title: "plain" } }]
    )
  })

  it("formatLink escapes quoted values, writes non-ASCII values as name* and round trips", () => {
    const links = [
      { target: "/a", rel: ["next", "https://example.com/rel;v=1,2"], params: { title: "say \"hi\" \\ there" } },
      { target: "/b", rel: ["alternate"], params: { title: "Grüße" } }
    ]
    const formatted = Headers.formatLink(links)
    Assert.strictEquals(
      formatted,
      "</a>; rel=\"next https://example.com/rel;v=1,2\"; title=\"say \\\"hi\\\" \\\\ there\", </b>; rel=\"alternate\"; title*=UTF-8''Gr%C3%BC%C3%9Fe"
    )
    Assert.equals(Headers.parseLink(formatted), links)
    Assert.strictEquals(
      Headers.formatLink([{ target: "/c", rel: ["x\"; a=\"b c"] }]),
      "</c>; rel=\"x%22;%20a=%22b%20c\""
    )
  })

  it("formatLink accepts URL targets", () => {
    const target = new URL("https://example.com/page")
    target.toString = () => target.pathname
    Assert.strictEquals(
      Headers.formatLink([{ target, rel: ["canonical"] }]),
      "<https://example.com/page>; rel=\"canonical\""
    )
  })

  it("Schema.LinkHeaderFromString decodes and encodes through Schema", () => {
    const header = "<https://example.com/>; rel=\"canonical\""
    const links = Schema.decodeUnknownSync(Schema.LinkHeaderFromString)(header)
    Assert.equals(links, [{ target: "https://example.com/", rel: ["canonical"], params: {} }])
    Assert.strictEquals(Schema.encodeSync(Schema.LinkHeaderFromString)(links), header)
  })
})
