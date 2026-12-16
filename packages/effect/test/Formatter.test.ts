import { describe, it } from "@effect/vitest"
import {
  Context,
  Effect,
  Inspectable,
  Option,
  Redactable,
  Redacted,
  Schema,
  SchemaGetter,
  SchemaIssue,
  SchemaParser
} from "effect"
import { format, formatJson } from "effect/Formatter"
import { Assert } from "effect/testing"
import { runInNewContext } from "node:vm"

class SensitiveData implements Redactable.Redactable {
  constructor(private secret: string) {}

  f(s: string) {
    this.secret += s
  }

  toString() {
    return this.secret
  }

  toJSON() {
    return { secret: this.secret }
  }

  [Redactable.symbolRedactable]() {
    return { secret: "[REDACTED]" }
  }
}

const data = new SensitiveData("my-secret-key")

describe("Formatter", () => {
  describe("format", () => {
    it("null", () => {
      Assert.strictEquals(format(null), `null`)
    })

    it("undefined", () => {
      Assert.strictEquals(format(undefined), `undefined`)
    })

    it("string", () => {
      Assert.strictEquals(format("a"), `"a"`)
    })

    it("number", () => {
      Assert.strictEquals(format(123), `123`)
      Assert.strictEquals(format([-0, 0]), `[-0,0]`)
    })

    it("boolean", () => {
      Assert.strictEquals(format(true), `true`)
    })

    it("symbol", () => {
      Assert.strictEquals(format(Symbol("a")), `Symbol(a)`)
    })

    it("bigint", () => {
      Assert.strictEquals(format(BigInt(123)), `123n`)
    })

    it("custom toString method", () => {
      Assert.strictEquals(format({ toString: () => "custom" }), `custom`)
    })

    it("handles throwing property getters", () => {
      const value = Object.defineProperty({ safe: 1 }, "unsafe", {
        enumerable: true,
        get() {
          throw new Error("getter defect")
        }
      })

      Assert.strictEquals(format(value), `{"safe":1,"unsafe":"[property access threw]"}`)
    })

    it("handles hostile Proxies", () => {
      const { proxy, revoke } = Proxy.revocable({}, {})
      revoke()

      Assert.strictEquals(format(proxy), `[inspection threw]`)
    })

    it("does not expose a value when redaction throws", () => {
      const value = {
        toString: () => "secret",
        [Redactable.symbolRedactable]() {
          throw new Error("redaction defect")
        }
      }

      Assert.strictEquals(format(value), `[inspection threw]`)
    })

    it("array", () => {
      Assert.strictEquals(format([1, 2, 3n]), `[1,2,3n]`)
    })

    it("circular array", () => {
      const arr: any = [1]
      arr.push(arr)
      Assert.strictEquals(format(arr), `[1,[Circular]]`)
    })

    it("circular Map contents", () => {
      const obj: any = { a: 1 }
      const map = new Map([["obj", obj]])
      obj.map = map
      Assert.strictEquals(format(map), `Map([["obj",{"a":1,"map":[Circular]}]])`)
    })

    it("circular Set contents", () => {
      const obj: any = { a: 1 }
      const set = new Set([obj])
      obj.set = set
      Assert.strictEquals(format(set), `Set([{"a":1,"set":[Circular]}])`)
    })

    it("object", () => {
      Assert.strictEquals(format({ a: 1 }), `{"a":1}`)
      Assert.strictEquals(format({ a: 1, b: 2 }), `{"a":1,"b":2}`)
      Assert.strictEquals(format({ [Symbol.for("a")]: 1 }), `{Symbol(a):1}`)
      Assert.strictEquals(format({ a: 1, b: [1, 2, 3n] }), `{"a":1,"b":[1,2,3n]}`)
    })

    it("circular object", () => {
      const obj: any = { a: 1 }
      obj.b = obj
      Assert.strictEquals(format(obj), `{"a":1,"b":[Circular]}`)
    })

    it("preserves repeated non-circular references", () => {
      const shared = { value: 1 }
      Assert.strictEquals(format({ first: shared, second: shared }), `{"first":{"value":1},"second":{"value":1}}`)
    })

    it("object with null prototype", () => {
      Assert.strictEquals(format(Object.create(null)), `{}`)
      Assert.strictEquals(format(Object.create(null, { a: { value: 1 } })), `{"a":1}`)
    })

    it("function", () => {
      Assert.strictEquals(
        format(() => {}),
        `() => {}`
      )
      Assert.strictEquals(
        format(() => {
          return 1
        }),
        `() => {\n\t\t\t\treturn 1;\n\t\t\t}`
      )
    })

    it("Error", () => {
      Assert.strictEquals(format(new Error("a")), `Error: a`)
      Assert.strictEquals(format(new Error("a", { cause: "b" })), `Error: a (cause: "b")`)
      Assert.strictEquals(format(new Error("a", { cause: 0 })), `Error: a (cause: 0)`)
      Assert.strictEquals(format(new Error("a", { cause: false })), `Error: a (cause: false)`)
      Assert.strictEquals(format(new Error("a", { cause: "" })), `Error: a (cause: "")`)
      Assert.strictEquals(format(new Error("a", { cause: null })), `Error: a (cause: null)`)
      Assert.strictEquals(format(new Error("a", { cause: 0n })), `Error: a (cause: 0n)`)
      Assert.strictEquals(format(new Error("a", { cause: Number.NaN })), `Error: a (cause: NaN)`)
      Assert.strictEquals(format(new Error("a", { cause: undefined })), `Error: a`)
    })

    it("Date", () => {
      Assert.strictEquals(format(new Date(0)), `1970-01-01T00:00:00.000Z`)
      Assert.strictEquals(format(new Date("invalid")), `Invalid Date`)
    })

    it("RegExp", () => {
      Assert.strictEquals(format(/a/), `/a/`)
    })

    it("Set", () => {
      Assert.strictEquals(format(new Set([1, 2, 3])), `Set([1,2,3])`)
    })

    it("Map", () => {
      Assert.strictEquals(format(new Map([["a", 1], ["b", 2]])), `Map([["a",1],["b",2]])`)
    })

    it("FormData", () => {
      const formData = new FormData()
      formData.append("a", "1")
      Assert.strictEquals(format(formData), `FormData([["a","1"]])`)
    })

    it("Uint8Array", () => {
      const uint8Array = new Uint8Array([1, 2, 3])
      Assert.strictEquals(format(uint8Array), `Uint8Array([1,2,3])`)
    })

    it("Redacted", () => {
      Assert.strictEquals(format(Redacted.make("a")), `<redacted>`)
    })

    it("Option", () => {
      Assert.strictEquals(
        format(Option.some(1)),
        `some(1)`
      )
      Assert.strictEquals(
        format(Option.none()),
        `none()`
      )
    })

    it("Schema.Class", () => {
      class A extends Schema.Class<A>("A")({
        a: Schema.String
      }) {}
      Assert.strictEquals(format(new A({ a: "a" })), `A({"a":"a"})`)
    })

    it("Schema.Error", () => {
      class E extends Schema.Error<E>("E")({
        a: Schema.String
      }) {}
      Assert.strictEquals(format(new E({ a: "a" })), `E`)
    })

    it("Context.Service", () => {
      const MyService = Context.Service<{ readonly value: number }>("MyService")
      Assert.isTrue(format(MyService).includes(`"key": "MyService"`))
    })

    describe("whitespace", () => {
      it("object", () => {
        Assert.strictEquals(format({ a: 1 }, { space: 2 }), `{"a":1}`)
        Assert.strictEquals(
          format({ a: 1, b: 2 }, { space: 2 }),
          `{
  "a": 1,
  "b": 2
}`
        )
        Assert.strictEquals(
          format({ a: 1, b: [1, 2, 3n] }, { space: 2 }),
          `{
  "a": 1,
  "b": [
    1,
    2,
    3n
  ]
}`
        )
        Assert.strictEquals(format({ [Symbol.for("a")]: 1 }, { space: 2 }), `{Symbol(a):1}`)
      })

      it("circular object", () => {
        const obj: any = { a: 1 }
        obj.b = obj
        Assert.strictEquals(
          format(obj, { space: 2 }),
          `{
  "a": 1,
  "b": [Circular]
}`
        )
      })

      it("object with null prototype", () => {
        Assert.strictEquals(format(Object.create(null), { space: 2 }), `{}`)
        Assert.strictEquals(
          format(Object.create(null, { a: { value: 1 } }), { space: 2 }),
          `{"a":1}`
        )
      })
    })

    it("should redact sensitive data", () => {
      Assert.strictEquals(format(data), `{"secret":"[REDACTED]"}`)
      Assert.strictEquals(format({ a: data }), `{"a":{"secret":"[REDACTED]"}}`)
    })

    it("redacts before specialized representations", () => {
      const array = Object.assign(["secret"], {
        [Redactable.symbolRedactable]: () => ["[REDACTED]"]
      })
      const date = Object.assign(new Date(0), {
        [Redactable.symbolRedactable]: () => "[REDACTED]"
      })

      Assert.strictEquals(format(array), `["[REDACTED]"]`)
      Assert.strictEquals(format(date), `"[REDACTED]"`)
    })

    it("preserves formatting options for redacted representations", () => {
      let toStringCalls = 0
      const value = {
        [Redactable.symbolRedactable]: () => ({
          a: 1,
          b: 2,
          toString() {
            toStringCalls++
            return "custom"
          }
        })
      }

      Assert.isTrue(format(value, { space: 2, ignoreToString: true }).startsWith(`{\n  "a": 1,\n  "b": 2,`))
      Assert.strictEquals(toStringCalls, 0)
    })

    it("tracks circular references through redacted representations", () => {
      const value: Redactable.Redactable = {
        [Redactable.symbolRedactable]: () => ({ value })
      }

      Assert.strictEquals(format(value), `{"value":[Circular]}`)
    })
  })

  describe("formatJson", () => {
    it("returns valid JSON for undefined input", () => {
      Assert.strictEquals(formatJson(undefined), `null`)
    })

    it("should omit circular references", () => {
      const obj: any = { a: 1 }
      obj.self = obj
      Assert.strictEquals(formatJson(obj), `{"a":1}`)
    })

    it("preserves repeated non-circular references", () => {
      const shared = { a: 1 }
      Assert.strictEquals(formatJson({ left: shared, right: shared }), `{"left":{"a":1},"right":{"a":1}}`)
    })

    it.each([
      ["Number", Object(42), `42`],
      ["Boolean", Object(false), `false`],
      ["String", Object("abc"), `"abc"`],
      ["cross-realm Number", runInNewContext("new Number(42)"), `42`],
      ["cross-realm Boolean", runInNewContext("new Boolean(false)"), `false`],
      ["cross-realm String", runInNewContext("new String(\"abc\")"), `"abc"`]
    ])("should serialize boxed %s values", (_, value, expected) => {
      Assert.strictEquals(formatJson(value), expected)
      Assert.strictEquals(formatJson({ value }), `{"value":${expected}}`)
      // JSON.stringify unboxes wrappers and ignores their own properties
      Object.defineProperty(value, "extra", { get: () => 1, enumerable: true })
      Assert.strictEquals(formatJson(value), expected)
      Assert.strictEquals(formatJson({ value }), `{"value":${expected}}`)
    })

    it("should stringify BigInt values", () => {
      Assert.strictEquals(formatJson(123n), `"123n"`)
      Assert.strictEquals(formatJson({ value: 123n }), `{"value":"123n"}`)
      Assert.strictEquals(formatJson([1n, 2n]), `["1n","2n"]`)
    })

    it("should serialize Error objects with name, message, and enumerable fields", () => {
      Assert.strictEquals(formatJson(new Error("boom")), `{"name":"Error","message":"boom"}`)
      Assert.strictEquals(formatJson({ error: new Error("boom") }), `{"error":{"name":"Error","message":"boom"}}`)

      const nodeErr = Object.assign(new Error("ENOENT: no such file or directory"), {
        errno: -2,
        code: "ENOENT",
        syscall: "open",
        path: "/tmp/foo"
      })
      Assert.strictEquals(
        formatJson(nodeErr),
        `{"errno":-2,"code":"ENOENT","syscall":"open","path":"/tmp/foo","name":"Error","message":"ENOENT: no such file or directory"}`
      )

      const circularErr = new Error("boom")
      ;(circularErr as any).self = circularErr
      Assert.strictEquals(formatJson(circularErr), `{"name":"Error","message":"boom"}`)
    })

    it("should keep structured serialization for Errors that define toJSON", () => {
      class Tagged extends Error {
        toJSON() {
          return { _tag: "Tagged", message: "boom" }
        }
      }
      Assert.strictEquals(formatJson(new Tagged("boom")), `{"_tag":"Tagged","message":"boom"}`)
    })

    it("should redact sensitive data", () => {
      const date = Object.assign(new Date(0), {
        [Redactable.symbolRedactable]: () => "[REDACTED]"
      })

      Assert.strictEquals(formatJson(data), `{"secret":"[REDACTED]"}`)
      Assert.strictEquals(formatJson({ a: data }), `{"a":{"secret":"[REDACTED]"}}`)
      Assert.strictEquals(formatJson([data]), `[{"secret":"[REDACTED]"}]`)
      Assert.strictEquals(formatJson(date), `"[REDACTED]"`)
    })

    it("should redact sensitive data returned from a getter", () => {
      Assert.strictEquals(
        formatJson({
          get a() {
            return data
          }
        }),
        `{"a":{"secret":"[REDACTED]"}}`
      )
    })

    it("should read getters once with the original receiver", () => {
      let receiverIsHolder = false
      let reads = 0
      const holder = {
        get a() {
          receiverIsHolder = Object.is(this, holder)
          // unstable getter: a second read would leak the raw secret
          return reads++ === 0 ? data : { secret: "my-secret-key" }
        }
      }

      Assert.strictEquals(formatJson(holder), `{"a":{"secret":"[REDACTED]"}}`)
      Assert.strictEquals(reads, 1)
      Assert.isTrue(receiverIsHolder)
    })

    it("should redact sensitive data returned from a frozen accessor", () => {
      Assert.strictEquals(
        formatJson(Object.freeze({
          get a() {
            return data
          }
        })),
        `{"a":{"secret":"[REDACTED]"}}`
      )
    })

    it("should redact sensitive data returned from a non-enumerable array index getter", () => {
      const array: Array<unknown> = []
      // JSON.stringify reads array indices regardless of enumerability
      Object.defineProperty(array, "0", { get: () => data })
      Assert.strictEquals(formatJson(array), `[{"secret":"[REDACTED]"}]`)
    })

    it("should ignore an own keys property on arrays with getters", () => {
      const array: Array<unknown> = []
      Object.defineProperty(array, "0", { get: () => 1 })
      Object.defineProperty(array, "keys", { value: null })
      Assert.strictEquals(formatJson(array), `[1]`)
    })

    it("should read getters after earlier siblings are serialized", () => {
      let state = 0
      Assert.strictEquals(
        formatJson({
          first: {
            toJSON() {
              state = 2
              return 1
            }
          },
          get second() {
            return state
          }
        }),
        `{"first":1,"second":2}`
      )
    })

    it("should redact data properties replaced by an earlier getter", () => {
      const value = {
        get first() {
          this.secret = data
          return 1
        },
        secret: "my-secret-key" as unknown
      }
      Assert.strictEquals(formatJson(value), `{"first":1,"secret":{"secret":"[REDACTED]"}}`)
    })

    it("should redact a stored Redactable that a Proxy unwraps on read", () => {
      const value = new Proxy({ secret: data }, {
        get: (target, key) => key === "secret" ? "my-secret-key" : Reflect.get(target, key)
      })
      Assert.strictEquals(formatJson(value), `{"secret":{"secret":"[REDACTED]"}}`)
    })

    it("should keep a __proto__ getter as an own key", () => {
      Assert.strictEquals(
        formatJson({
          get __proto__() {
            return { keep: true }
          }
        }),
        `{"__proto__":{"keep":true}}`
      )
    })

    it("should format and redact getters on engines without Proxy", () => {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Proxy")!
      // Simulate an engine without Proxy (e.g. Chrome < 49)
      delete (globalThis as { Proxy?: ProxyConstructor }).Proxy
      try {
        Assert.strictEquals(
          formatJson({
            nested: {
              get a() {
                return 1
              }
            }
          }),
          `{"nested":{"a":1}}`
        )
        Assert.strictEquals(
          formatJson({
            get a() {
              return data
            }
          }),
          `{"a":{"secret":"[REDACTED]"}}`
        )
      } finally {
        Object.defineProperty(globalThis, "Proxy", descriptor)
      }
    })
  })

  describe("Inspectable.toJson", () => {
    it("redacts before toJSON", () => {
      Assert.equals(
        Inspectable.toJson(data),
        { secret: "[REDACTED]" }
      )
    })

    it("preserves plain objects as structured values", () => {
      const value: any = { count: 1n }
      value.self = value

      Assert.strictEquals(Inspectable.toJson(value), value)
    })
  })

  describe("Inspectable.toStringUnknown", () => {
    it("should stringify BigInt values", () => {
      Assert.strictEquals(Inspectable.toStringUnknown(123n), `123n`)
      Assert.strictEquals(
        Inspectable.toStringUnknown({ value: 123n }),
        `{
  "value": "123n"
}`
      )
    })
  })

  describe("SchemaIssue reportInput", () => {
    const formatIssue = SchemaIssue.makeFormatterDefault()

    it("supports every value-bearing issue constructor", () => {
      const input = { value: "secret" }
      const options = { reportInput: true } as const
      const invalidValue = new SchemaIssue.InvalidValue()
      const union = Schema.Union([Schema.String, Schema.Number]).ast
      const issues: ReadonlyArray<SchemaIssue.Issue> = [
        new SchemaIssue.InvalidType(Schema.String.ast, input, options),
        new SchemaIssue.InvalidValue(undefined, input, options),
        new SchemaIssue.UnexpectedKey(Schema.String.ast, input, options),
        new SchemaIssue.Forbidden(undefined, input, options),
        new SchemaIssue.OneOf(union, [Schema.String.ast], input, options),
        new SchemaIssue.Filter(Schema.isMinLength(1), invalidValue, input, options),
        new SchemaIssue.Encoding(Schema.String.ast, invalidValue, input, options),
        new SchemaIssue.Composite(Schema.String.ast, [invalidValue], input, options),
        new SchemaIssue.AnyOf(union, [invalidValue], input, options)
      ]

      for (const issue of issues) {
        Assert.isTrue(SchemaIssue.hasInput(issue))
        Assert.strictEquals(issue.input, input)
        Assert.isTrue(Object.keys(issue).includes("input"))
      }

      Assert.isFalse(SchemaIssue.hasInput(new SchemaIssue.InvalidType(Schema.String.ast)))
      Assert.isFalse(SchemaIssue.hasInput(new SchemaIssue.Pointer([], invalidValue)))
      Assert.isFalse(SchemaIssue.hasInput(new SchemaIssue.MissingKey(undefined)))
    })

    it("reports input only when enabled", () => {
      const input = { secret: "value" }
      const disabled = SchemaParser.decodeUnknownResult(Schema.String)(input)

      Assert.isFailure(disabled)
      Assert.isTrue(disabled.failure._tag === "InvalidType")
      Assert.isFalse(SchemaIssue.hasInput(disabled.failure))
      Assert.strictEquals(formatIssue(disabled.failure), "Expected string")

      const enabled = SchemaParser.decodeUnknownResult(Schema.String)(input, { reportInput: true })
      Assert.isFailure(enabled)
      Assert.isTrue(enabled.failure._tag === "InvalidType")
      Assert.isTrue(SchemaIssue.hasInput(enabled.failure))
      Assert.strictEquals(enabled.failure.input, input)
      Assert.isTrue(Object.keys(enabled.failure).includes("input"))
      Assert.isTrue(JSON.stringify(enabled.failure).includes("secret"))
      Assert.equals(Object.getOwnPropertyDescriptor(enabled.failure, "input"), {
        value: input,
        enumerable: true,
        writable: true,
        configurable: true
      })
      Assert.strictEquals(formatIssue(enabled.failure), `Expected string, got {"secret":"value"}`)
    })

    it("distinguishes undefined input from missing input", () => {
      const undefinedResult = SchemaParser.decodeUnknownResult(Schema.String)(undefined, { reportInput: true })
      Assert.isFailure(undefinedResult)
      Assert.isTrue(SchemaIssue.hasInput(undefinedResult.failure))
      Assert.strictEquals(undefinedResult.failure.input, undefined)
      Assert.strictEquals(formatIssue(undefinedResult.failure), "Expected string, got undefined")

      const missingResult = SchemaParser.decodeUnknownResult(Schema.Struct({ value: Schema.String }))(
        {},
        { reportInput: true }
      )
      Assert.isFailure(missingResult)
      Assert.isTrue(missingResult.failure._tag === "Composite")
      const pointer = missingResult.failure.issues[0]
      Assert.isTrue(pointer._tag === "Pointer")
      Assert.isFalse(SchemaIssue.hasInput(pointer))
      Assert.isTrue(pointer.issue._tag === "MissingKey")
      Assert.isFalse(SchemaIssue.hasInput(pointer.issue))
      Assert.strictEquals(formatIssue(pointer.issue), "Missing key")
    })

    it("reports local inputs for structs", () => {
      const input = { value: "not a number", extra: "secret" }
      const result = SchemaParser.decodeUnknownResult(Schema.Struct({ value: Schema.Number }))(input, {
        errors: "all",
        onExcessProperty: "error",
        reportInput: true
      })

      Assert.isFailure(result)
      Assert.isTrue(result.failure._tag === "Composite")
      Assert.strictEquals(result.failure.input, input)

      const extraPointer = result.failure.issues[0]
      Assert.isTrue(extraPointer._tag === "Pointer")
      Assert.isFalse(SchemaIssue.hasInput(extraPointer))
      Assert.isTrue(extraPointer.issue._tag === "UnexpectedKey")
      Assert.strictEquals(extraPointer.issue.input, "secret")

      const valuePointer = result.failure.issues[1]
      Assert.isTrue(valuePointer._tag === "Pointer")
      Assert.isFalse(SchemaIssue.hasInput(valuePointer))
      Assert.isTrue(valuePointer.issue._tag === "InvalidType")
      Assert.strictEquals(valuePointer.issue.input, "not a number")
    })

    it("reports filter input on parser-created issues", () => {
      const result = SchemaParser.decodeUnknownResult(Schema.String.check(Schema.isMinLength(1)))("", {
        reportInput: true
      })

      Assert.isFailure(result)
      Assert.isTrue(result.failure._tag === "Composite")
      const filter = result.failure.issues[0]
      Assert.isTrue(filter._tag === "Filter")
      Assert.strictEquals(filter.input, "")
      Assert.isTrue(filter.issue._tag === "InvalidValue")
      Assert.strictEquals(filter.issue.input, "")
      Assert.strictEquals(formatIssue(filter), `Expected a value with a length of at least 1, got ""`)
    })

    it("allows user-provided transformations to report their input", () => {
      const schema = Schema.String.pipe(
        Schema.decode({
          decode: SchemaGetter.transformEffect((input, options) =>
            Effect.fail(new SchemaIssue.InvalidValue(undefined, input, options))
          ),
          encode: SchemaGetter.passthrough()
        })
      )
      const result = SchemaParser.decodeUnknownResult(schema)("secret", { reportInput: true })

      Assert.isFailure(result)
      Assert.isTrue(result.failure._tag === "Encoding")
      Assert.isTrue(result.failure.issue._tag === "InvalidValue")
      Assert.strictEquals(result.failure.issue.input, "secret")
      Assert.strictEquals(formatIssue(result.failure), `Invalid data "secret"`)
    })

    it("reports input from effectful checks", () => {
      const schema = Schema.String.pipe(
        Schema.decode({
          decode: SchemaGetter.checkEffect(() => Effect.succeed(false)),
          encode: SchemaGetter.passthrough()
        })
      )
      const result = SchemaParser.decodeUnknownResult(schema)("secret", { reportInput: true })

      Assert.isFailure(result)
      Assert.isTrue(result.failure._tag === "Encoding")
      Assert.isTrue(result.failure.issue._tag === "InvalidValue")
      Assert.strictEquals(result.failure.issue.input, "secret")
      Assert.strictEquals(formatIssue(result.failure), `Invalid data "secret"`)
    })

    it("does not infer input through a user-provided pointer", () => {
      const inner = new SchemaIssue.InvalidValue()
      const pointer = new SchemaIssue.Pointer(["value"], inner)
      const schema = Schema.String.check(Schema.makeFilter(() => pointer))
      const result = SchemaParser.decodeUnknownResult(schema)("secret", { reportInput: true })

      Assert.isFailure(result)
      Assert.isTrue(result.failure._tag === "Composite")
      const filter = result.failure.issues[0]
      Assert.isTrue(filter._tag === "Filter")
      Assert.strictEquals(filter.input, "secret")
      Assert.strictEquals(filter.issue, pointer)
      Assert.isFalse(SchemaIssue.hasInput(pointer))
      Assert.isFalse(SchemaIssue.hasInput(inner))
    })

    it("reports input for union wrappers", () => {
      const anyOf = SchemaParser.decodeUnknownResult(Schema.Union([Schema.Literal("a"), Schema.Literal("b")]))(
        "c",
        { reportInput: true }
      )
      Assert.isFailure(anyOf)
      Assert.isTrue(anyOf.failure._tag === "AnyOf")
      Assert.strictEquals(anyOf.failure.input, "c")
      Assert.strictEquals(formatIssue(anyOf.failure), `Expected "a" | "b", got "c"`)

      const oneOf = SchemaParser.decodeUnknownResult(
        Schema.Union([Schema.Literal("a"), Schema.Literal("a")], { mode: "oneOf" })
      )("a", { reportInput: true })
      Assert.isFailure(oneOf)
      Assert.isTrue(oneOf.failure._tag === "OneOf")
      Assert.strictEquals(oneOf.failure.input, "a")
      Assert.strictEquals(formatIssue(oneOf.failure), `Expected exactly one member to match the input "a"`)
    })

    it("runtime reportInput overrides preset options and reaches nested schemas", () => {
      const enabledResult = SchemaParser.decodeUnknownResult(Schema.String, { reportInput: false })(1, {
        reportInput: true
      })
      Assert.isFailure(enabledResult)
      Assert.strictEquals(enabledResult.failure.input, 1)

      const disabledResult = SchemaParser.decodeUnknownResult(Schema.String, { reportInput: true })(1, {
        reportInput: false
      })
      Assert.isFailure(disabledResult)
      Assert.isFalse(SchemaIssue.hasInput(disabledResult.failure))

      const nested = Schema.Struct({ value: Schema.String })
      const nestedInput = { value: 1 }
      const nestedResult = SchemaParser.decodeUnknownResult(nested)(nestedInput, { reportInput: true })
      Assert.isFailure(nestedResult)
      Assert.isTrue(nestedResult.failure._tag === "Composite")
      Assert.strictEquals(nestedResult.failure.input, nestedInput)
      const pointer = nestedResult.failure.issues[0]
      Assert.isTrue(pointer._tag === "Pointer")
      Assert.isTrue(SchemaIssue.hasInput(pointer.issue))
      Assert.strictEquals(pointer.issue.input, 1)
    })

    it.effect("distinguishes present undefined from absent input in forbidden", () =>
      Effect.gen(function*() {
        const getter = SchemaGetter.forbidden<never, undefined>(() => "not allowed")
        Assert.isTrue(getter._tag === "TransformOptionalEffect")
        const present = yield* getter.transform(Option.some(undefined), { reportInput: true }).pipe(Effect.flip)
        Assert.isTrue(present._tag === "Forbidden")
        Assert.isTrue(SchemaIssue.hasInput(present))
        Assert.strictEquals(present.input, undefined)
        Assert.strictEquals(formatIssue(present), "not allowed")

        const absent = yield* getter.transform(Option.none(), { reportInput: true }).pipe(Effect.flip)
        Assert.isTrue(absent._tag === "Forbidden")
        Assert.isFalse(SchemaIssue.hasInput(absent))
      }))

    it("formats reported inputs with the historical templates", () => {
      const options = { reportInput: true } as const
      const invalidValue = new SchemaIssue.InvalidValue()
      const union = Schema.Union([Schema.String, Schema.Number]).ast

      Assert.strictEquals(
        formatIssue(new SchemaIssue.InvalidType(Schema.String.ast, 1, options)),
        "Expected string, got 1"
      )
      Assert.strictEquals(formatIssue(new SchemaIssue.InvalidValue(undefined, 1, options)), "Invalid data 1")
      Assert.strictEquals(
        formatIssue(new SchemaIssue.UnexpectedKey(Schema.String.ast, 1, options)),
        "Unexpected key with value 1"
      )
      Assert.strictEquals(
        formatIssue(new SchemaIssue.OneOf(union, [Schema.String.ast], 1, options)),
        "Expected exactly one member to match the input 1"
      )
      Assert.strictEquals(formatIssue(new SchemaIssue.Forbidden(undefined, 1, options)), "Forbidden operation")
      Assert.strictEquals(
        formatIssue(new SchemaIssue.Filter(Schema.isMinLength(1), invalidValue, 1, options)),
        "Expected a value with a length of at least 1, got 1"
      )
      Assert.strictEquals(formatIssue(new SchemaIssue.AnyOf(union, [], 1, options)), "Expected string | number, got 1")
    })

    it("does not inherit input from wrappers", () => {
      const options = { reportInput: true } as const
      const inner = new SchemaIssue.InvalidValue()

      Assert.strictEquals(
        formatIssue(new SchemaIssue.Encoding(Schema.String.ast, inner, "secret", options)),
        "Expected a valid value"
      )
      Assert.strictEquals(
        formatIssue(new SchemaIssue.Composite(Schema.String.ast, [inner], "secret", options)),
        "Expected a valid value"
      )
      Assert.strictEquals(
        formatIssue(
          new SchemaIssue.Filter(
            Schema.isMinLength(1),
            new SchemaIssue.InvalidValue(undefined, "secret", options)
          )
        ),
        "Expected a value with a length of at least 1"
      )
    })

    it("uses expected annotations only for InvalidValue", () => {
      Assert.strictEquals(
        formatIssue(new SchemaIssue.InvalidValue({ expected: "a valid value" })),
        "Expected a valid value"
      )
      Assert.strictEquals(
        formatIssue(new SchemaIssue.InvalidValue({ expected: "a valid value" }, "secret", { reportInput: true })),
        `Expected a valid value, got "secret"`
      )
      Assert.strictEquals(
        formatIssue(
          new SchemaIssue.InvalidValue(
            { expected: "ignored", message: "custom message" },
            "secret",
            { reportInput: true }
          )
        ),
        "custom message"
      )
      Assert.strictEquals(
        formatIssue(new SchemaIssue.Forbidden({ expected: "a permitted operation" }, "secret", { reportInput: true })),
        "Forbidden operation"
      )
      const filter = new SchemaIssue.Filter(
        Schema.isMinLength(1),
        new SchemaIssue.InvalidValue({ expected: "a custom value" }, "secret", { reportInput: true })
      )
      Assert.strictEquals(formatIssue(filter), `Expected a custom value, got "secret"`)
      Assert.equals(
        SchemaIssue.makeFormatterStandardSchemaV1({ checkHook: () => undefined })(filter).issues,
        [{ message: `Expected a custom value, got "secret"`, path: [] }]
      )
    })

    it("uses expected annotations in built-ins", () => {
      const disabled = SchemaParser.decodeUnknownResult(Schema.URLFromString)("invalid")
      Assert.isFailure(disabled)
      Assert.strictEquals(formatIssue(disabled.failure), "Expected a valid URL string")

      const enabled = SchemaParser.decodeUnknownResult(Schema.URLFromString)("invalid", { reportInput: true })
      Assert.isFailure(enabled)
      Assert.strictEquals(formatIssue(enabled.failure), `Expected a valid URL string, got "invalid"`)
    })

    it("keeps Redacted input redacted", () => {
      const input = Redacted.make("secret", { label: "password" })
      const result = SchemaParser.decodeUnknownResult(Schema.Redacted(Schema.Number))(input, { reportInput: true })

      Assert.isFailure(result)
      Assert.isTrue(result.failure._tag === "Composite")
      const pointer = result.failure.issues[0]
      Assert.isTrue(pointer._tag === "Pointer")
      Assert.isTrue(pointer.issue._tag === "InvalidValue")
      Assert.strictEquals(pointer.issue.input, input)
      Assert.strictEquals(formatIssue(result.failure), "Invalid data <redacted:password>\n  at [\"value\"]")
    })

    it("preserves custom messages and hooks", () => {
      const options = { reportInput: true } as const
      const invalidType = new SchemaIssue.InvalidType(
        Schema.String.annotate({ message: "custom message" }).ast,
        "secret",
        options
      )
      Assert.strictEquals(formatIssue(invalidType), "custom message")

      const leafFormatter = SchemaIssue.makeFormatterStandardSchemaV1({ leafHook: () => "redacted leaf" })
      Assert.equals(leafFormatter(invalidType).issues, [{ message: "redacted leaf", path: [] }])

      const filter = new SchemaIssue.Filter(Schema.isMinLength(1), new SchemaIssue.InvalidValue(), "secret", options)
      const checkFormatter = SchemaIssue.makeFormatterStandardSchemaV1({ checkHook: () => "redacted check" })
      Assert.equals(checkFormatter(filter).issues, [{ message: "redacted check", path: [] }])
    })

    it("reports input in Standard Schema messages without adding an input field", () => {
      const standardSchema = Schema.toStandardSchemaV1(Schema.String, {
        parseOptions: { reportInput: true }
      })
      const result = standardSchema["~standard"].validate(1)
      if (result instanceof Promise) {
        throw new Error("Expected synchronous validation")
      }
      Assert.equals(result, {
        issues: [{ message: "Expected string, got 1", path: [] }]
      })
    })
  })
})
