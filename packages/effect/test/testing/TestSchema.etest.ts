import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Ref,
  Result,
  Schema,
  SchemaGetter,
  SchemaIssue
} from "effect"
import * as SchemaTransformation from "effect/SchemaTransformation"
import { Assert, Test, TestClock, TestSchema } from "effect/testing"
import { AssertionError, rejects, throws } from "node:assert"
import { withIgnoredProperties } from "../utils/structFields.ts"

export default Test.root("TestSchema")(function*() {
  yield* Test.suite("ast.fields.equals")(function*() {
    const equals = TestSchema.Asserts.ast.fields.equals

    yield* Test.fn("compares string and symbol fields by AST")(() => {
      const key = Symbol("field")
      const fields = () => ({ field: Schema.Literal("value"), [key]: Schema.Literal("value") })
      const left = fields()
      const right = fields()
      Assert.notStrictEquals(left[key], right[key])
      equals(left, right)
    })

    yield* Test.fn("rejects missing or structurally different symbol fields")(() => {
      const key = Symbol("field")
      Assert.throws(() => equals({ [key]: Schema.Literal("left") }, { [key]: Schema.Literal("right") }))
      Assert.throws(() => equals({ [key]: Schema.Literal("value") }, {}))
      Assert.throws(() =>
        equals(
          { [key]: Schema.Literal("value").annotate({ title: "Field" }) },
          { [key]: Schema.Literal("value") }
        )
      )
      Assert.throws(() =>
        equals({ [key]: Schema.optionalKey(Schema.Literal("value")) }, { [key]: Schema.Literal("value") })
      )
    })

    yield* Test.fn("preserves symbol identity even with equal descriptions")(() => {
      const left: symbol = Symbol("field")
      const right: symbol = Symbol("field")
      const schema = Schema.Literal("value")
      Assert.notStrictEquals(left, right)
      Assert.throws(() => equals({ [left]: schema }, { [right]: schema }))
    })

    yield* Test.fn("preserves own __proto__ and constructor fields")(() => {
      const fields = () => ({ ["__proto__"]: Schema.Literal("proto"), constructor: Schema.Literal("ctor") })
      const left = fields()
      Assert.isTrue(Object.hasOwn(left, "__proto__"))
      Assert.isTrue(Object.hasOwn(left, "constructor"))
      equals(left, fields())
      Assert.throws(() => equals(left, { constructor: Schema.Literal("ctor") }))
      Assert.throws(() => equals(left, { ["__proto__"]: Schema.Literal("other"), constructor: Schema.Literal("ctor") }))
    })

    yield* Test.fn("ignores non-enumerable and inherited field definitions on both sides")(() => {
      const key = Symbol("field")
      const fields = { a: Schema.String, [key]: Schema.Number }
      const ignored = withIgnoredProperties({ ...fields })

      equals(ignored, fields)
      equals(fields, ignored)
      equals(withIgnoredProperties({}), {})
    })
  })

  yield* Test.fn("decoding")(async () => {
    const schema = Schema.FiniteFromString.check(Schema.isGreaterThan(0))
    const asserts = new TestSchema.Asserts(schema)
    const decoding = asserts.decoding()
    await decoding.succeed("1", 1)
    await decoding.fail("-1", `Expected a value greater than 0`)
    await decoding.fail("a", `Expected a finite number`)
  })

  yield* Test.fn("encoding")(async () => {
    const schema = Schema.FiniteFromString.check(Schema.isGreaterThan(0))
    const asserts = new TestSchema.Asserts(schema)
    const encoding = asserts.encoding()
    await encoding.succeed(1, "1")
    await encoding.fail(-1, `Expected a value greater than 0`)
  })

  yield* Test.fn("encoding.provide")(async () => {
    class Service extends Context.Service<Service, { fallback: Effect.Effect<string> }>()("Service") {}

    const schema = Schema.String.pipe(
      Schema.decode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.checkEffect((s) =>
          Effect.gen(function*() {
            yield* Service
            if (s.length === 0) {
              return new SchemaIssue.InvalidValue({
                message: "input should not be empty string"
              })
            }
          })
        )
      })
    )
    const asserts = new TestSchema.Asserts(schema)

    const encoding = asserts.encoding().provide(Service, { fallback: Effect.succeed("b") })
    await encoding.succeed("a")
    await encoding.fail("", "input should not be empty string")
  })

  yield* Test.fn("verifyRoundTrip")(async () => {
    const schema = Schema.FiniteFromString.check(Schema.isGreaterThan(0))
    const asserts = new TestSchema.Asserts(schema)
    await asserts.verifyRoundTrip({ runs: 20, seed: "lossless" })
  })

  yield* Test.test("round trips accept equivalent struct objects regardless of prototype")(
    new TestSchema.Asserts(Schema.Struct({ a: Schema.String })).verifyRoundTripEffect({ runs: 100, seed: 1 })
  )

  yield* Test.test("round trips accept a negative zero that decodes back to positive zero")(function*() {
    const dropsSign = Schema.Literal(-0).pipe(Schema.decode({
      encode: SchemaGetter.succeed(0),
      decode: SchemaGetter.passthrough()
    }))
    yield* new TestSchema.Asserts(dropsSign).verifyRoundTripEffect({ runs: 1 })
  })

  yield* Test.fn("decoding and encoding compare exactly: -0 is not 0")(async () => {
    const asserts = new TestSchema.Asserts(Schema.NumberFromString)
    await asserts.decoding().succeed("-0", -0)
    await rejects(asserts.decoding().succeed("-0", 0), AssertionError)
    await rejects(asserts.decoding().succeed("0", -0), AssertionError)
    await asserts.encoding().succeed(-0, "-0")
    const struct = new TestSchema.Asserts(Schema.Struct({ n: Schema.Number }))
    await rejects(struct.decoding().succeed({ n: 0 }, { n: -0 }), AssertionError)
  })

  yield* Test.fn("verifyRoundTrip reports a shrunk input and replay")(async () => {
    const schema = Schema.Number.pipe(
      Schema.decodeTo(
        Schema.Number,
        SchemaTransformation.transform({ decode: (value) => value, encode: () => 0 })
      )
    )
    const asserts = new TestSchema.Asserts(schema)

    await rejects(
      () => asserts.verifyRoundTrip({ runs: 20, seed: "lossy" }),
      (error) => {
        Assert.instanceOf(error, Error)
        Assert.match(error.message, /Property falsified/)
        Assert.match(error.message, /Shrunk input:/)
        Assert.match(error.message, /Replay:/)
        return true
      }
    )
  })

  yield* Test.fn("verifyGeneration bounds residual discards")(() => {
    const schema = Schema.Null.check(Schema.makeFilter(() => false))
    const asserts = new TestSchema.Asserts(schema)

    throws(
      () => asserts.arbitrary().verifyGeneration({ runs: 1, maxDiscards: 2, seed: "exhausted" }),
      /Property exhausted after 0 run\(s\) and 3 discard\(s\)/
    )
  })

  for (const method of ["decoding", "encoding", "make"] as const) {
    yield* Test.suite(`${method} Effect assertions`)(function*() {
      yield* Test.test("defers parsing and reruns it on every execution")(function*() {
        let calls = 0
        const schema = Schema.String.check(Schema.makeFilter((value) => {
          calls++
          return value === "ok" || "Expected ok"
        }))
        const assertions = new TestSchema.Asserts(schema)[method]()
        const success = assertions.succeedEffect("ok")
        const failure = assertions.failEffect("bad", "Expected ok")
        Assert.strictEquals(calls, 0)

        yield* success
        yield* success
        yield* failure
        Assert.strictEquals(calls, 3)
      })

      yield* Test.test("preserves explicit undefined and reports mismatches as defects")(function*() {
        const assertions = new TestSchema.Asserts(Schema.Unknown)[method]()
        yield* assertions.succeedEffect("value")
        yield* assertions.succeedEffect(undefined)
        const exit = yield* Effect.exit(assertions.succeedEffect("value", undefined))
        Assert.isExitFailure(exit)
        Assert.isFalse(Cause.hasFails(exit.cause))
        const found = Cause.findDefect(exit.cause)
        Assert.isSuccess(found)
        const error = found.success
        Assert.instanceOf(error, AssertionError)
        Assert.equals(error.actual, Result.succeed("value"))
        Assert.equals(error.expected, Result.succeed(undefined))

        const strings = new TestSchema.Asserts(
          Schema.String.check(Schema.makeFilter((value) => value.length > 0 || "Expected nonempty string"))
        )[method]()
        for (
          const effect of [
            strings.succeedEffect(""),
            strings.failEffect("valid", "Expected string"),
            strings.failEffect(123, "wrong message")
          ]
        ) {
          const exit = yield* Effect.exit(effect)
          Assert.isExitFailure(exit)
          Assert.isFalse(Cause.hasFails(exit.cause))
          const defect = Cause.findDefect(exit.cause)
          Assert.isSuccess(defect)
          Assert.instanceOf(defect.success, AssertionError)
        }
      })

      yield* Test.fn("preserves Promise assertion errors and explicit undefined")(async () => {
        const assertions = new TestSchema.Asserts(Schema.Unknown)[method]()
        await assertions.succeed("value")
        await rejects(() => assertions.succeed("value", undefined), (error) => {
          Assert.instanceOf(error, AssertionError)
          Assert.equals(error.actual, Result.succeed("value"))
          Assert.equals(error.expected, Result.succeed(undefined))
          Assert.strictEquals(error.operator, "deepStrictEqual")
          return true
        })
        await rejects(() => assertions.fail("value", "wrong message"), (error) => {
          Assert.instanceOf(error, AssertionError)
          return true
        })
      })

      yield* Test.test("forwards parsing options")(function*() {
        const schema = Schema.String.check(
          Schema.makeFilter((_, __, options) => options.errors === "all" || "Expected all errors")
        )
        const asserts = new TestSchema.Asserts(schema)
        yield* asserts[method]({ parseOptions: { errors: "all" } }).succeedEffect("value")
        yield* asserts[method]().failEffect("value", "Expected all errors")
      })

      yield* Test.test("preserves thrown schema defects in success and failure assertions")(function*() {
        const defect = new Error("schema defect")
        const schema = Schema.String.check(Schema.makeFilter(() => {
          throw defect
        }))
        const assertions = new TestSchema.Asserts(schema)[method]()
        const success = assertions.succeedEffect("value")
        const failure = assertions.failEffect("value", "schema defect")

        Assert.equals(yield* Effect.exit(success), Exit.die(defect))
        Assert.equals(yield* Effect.exit(failure), Exit.die(defect))
      })
    })
  }

  yield* Test.test("asserts decoded and encoded transformations")(function*() {
    const asserts = new TestSchema.Asserts(Schema.NumberFromString)
    yield* asserts.decoding().succeedEffect("42", 42)
    yield* asserts.encoding().succeedEffect(42, "42")
    yield* asserts.decoding().failEffect(null, "Expected string")
    yield* asserts.encoding().failEffect(null, "Expected number")
  })

  yield* Test.test("make uses constructor defaults from the test environment and honors disableChecks")(function*() {
    const schema = Schema.Struct({
      time: Schema.Number.pipe(Schema.withConstructorDefault(Clock.currentTimeMillis))
    })
    const make = new TestSchema.Asserts(schema).make()
    const assertion = make.succeedEffect({}, { time: 123 })
    yield* TestClock.setTime(123)
    yield* assertion

    const checked = new TestSchema.Asserts(Schema.Number.check(Schema.isGreaterThan(0)))
    yield* checked.make().failEffect(-1, "Expected a value greater than 0")
    yield* checked.make({ disableChecks: true }).succeedEffect(-1)
  })

  for (const method of ["decoding", "encoding"] as const) {
    yield* Test.test(`${method} preserves validation failures and defective finalizers`)(function*() {
      const defect = new Error("cleanup failed")
      const finalize = Effect.ensuring(Effect.die(defect))
      const schema = method === "decoding"
        ? Schema.String.pipe(Schema.middlewareDecoding(finalize))
        : Schema.String.pipe(Schema.middlewareEncoding(finalize))
      const assertions = new TestSchema.Asserts(schema)[method]()

      for (
        const effect of [
          assertions.succeedEffect(123, "value"),
          assertions.failEffect(123, "Expected string")
        ]
      ) {
        const exit = yield* Effect.exit(effect)
        Assert.isExitFailure(exit)
        Assert.equals(exit.cause.reasons.map((reason) => reason._tag), ["Die", "Die"])
        const [validation, cleanup] = exit.cause.reasons
        Assert.hasTag(validation, "Die")
        Assert.isTrue(SchemaIssue.isIssue(validation.defect))
        Assert.hasTag(cleanup, "Die")
        Assert.strictEquals(cleanup.defect, defect)
      }

      const asserts = new TestSchema.Asserts(schema)
      yield* Effect.promise(() =>
        rejects(
          () =>
            method === "decoding"
              ? asserts.decoding().fail(123, "Expected string")
              : asserts.encoding().fail(123, "Expected string"),
          (error) => {
            Assert.isTrue(SchemaIssue.isIssue(error))
            return true
          }
        )
      )
    })

    yield* Test.test(`${method} preserves interruption alongside annotated validation failures`)(function*() {
      class Metadata extends Context.Service<Metadata, string>()("Metadata") {}
      const annotations = Context.make(Metadata, "validation")
      const issue = new SchemaIssue.InvalidValue({ message: "schema issue" })
      const interrupt = Cause.makeInterruptReason(123)
      const failure = Effect.failCause(Cause.fromReasons([
        Cause.makeFailReason(issue).annotate(annotations),
        interrupt
      ]))
      const schema = method === "decoding"
        ? Schema.String.pipe(Schema.middlewareDecoding(() => failure))
        : Schema.String.pipe(Schema.middlewareEncoding(() => failure))
      const assertions = new TestSchema.Asserts(schema)[method]()

      for (
        const effect of [
          assertions.succeedEffect("value"),
          assertions.failEffect("value", "schema issue")
        ]
      ) {
        const exit = yield* Effect.exit(effect)
        Assert.isExitFailure(exit)
        Assert.equals(exit.cause.reasons.map((reason) => reason._tag), ["Die", "Interrupt"])
        const [validation, interruption] = exit.cause.reasons
        Assert.hasTag(validation, "Die")
        Assert.isTrue(SchemaIssue.isIssue(validation.defect))
        Assert.strictEquals(SchemaIssue.defaultFormatter(validation.defect), "schema issue")
        Assert.strictEquals(Context.getOrUndefined(Cause.reasonAnnotations(validation), Metadata), "validation")
        Assert.equals(interruption, interrupt)
      }
    })

    yield* Test.test(`round trips preserve mixed causes from ${method}`)(function*() {
      const issue = new SchemaIssue.InvalidValue({ message: "schema issue" })
      const defect = new Error("cleanup failed")
      const failure = Effect.fail(issue).pipe(Effect.ensuring(Effect.die(defect)))
      const schema = method === "decoding"
        ? Schema.String.pipe(Schema.middlewareDecoding(() => failure))
        : Schema.String.pipe(Schema.middlewareEncoding(() => failure))

      const exit = yield* Effect.exit(new TestSchema.Asserts(schema).verifyRoundTripEffect({ runs: 1, seed: 1 }))
      Assert.isExitFailure(exit)
      Assert.equals(exit.cause.reasons.map((reason) => reason._tag), ["Die", "Die"])
      const [validation, cleanup] = exit.cause.reasons
      Assert.hasTag(validation, "Die")
      Assert.isTrue(SchemaIssue.isIssue(validation.defect))
      Assert.strictEquals(SchemaIssue.defaultFormatter(validation.defect), "schema issue")
      Assert.hasTag(cleanup, "Die")
      Assert.strictEquals(cleanup.defect, defect)
    })

    yield* Test.test(`${method} inherits layer services and supports provide`)(function*() {
      class Expected extends Context.Service<Expected, string>()("Expected") {}
      const check = SchemaGetter.checkEffect((value: string) =>
        Effect.map(
          Expected,
          (expected) => value === expected ? undefined : new SchemaIssue.InvalidValue({ message: "Unexpected value" })
        )
      )
      const schema = Schema.String.pipe(Schema.decode({ decode: check, encode: check }))
      const assertions = new TestSchema.Asserts(schema)[method]()

      yield* Effect.gen(function*() {
        yield* assertions.succeedEffect("provided")
        yield* assertions.failEffect("wrong", "Unexpected value")
      }).pipe(Effect.provide(Layer.succeed(Expected, "provided")))

      yield* assertions.provide(Expected, "local").succeedEffect("local")
      yield* assertions.provide(Expected, "local").failEffect("wrong", "Unexpected value")
    })

    yield* Test.test(`${method} reads the test clock`)(function*() {
      const check = SchemaGetter.checkEffect((value: number) =>
        Effect.map(
          Clock.currentTimeMillis,
          (now) => value === now ? undefined : new SchemaIssue.InvalidValue({ message: "Unexpected time" })
        )
      )
      const schema = Schema.Number.pipe(Schema.decode({ decode: check, encode: check }))
      const assertions = new TestSchema.Asserts(schema)[method]()
      yield* TestClock.setTime(123)
      yield* assertions.succeedEffect(123)
      yield* assertions.failEffect(0, "Unexpected time")
    })
  }

  yield* Test.test("make preserves mixed causes from constructor defaults")(function*() {
    const issue = new SchemaIssue.InvalidValue({ message: "schema issue" })
    const defect = new Error("cleanup failed")
    const schema = Schema.Struct({
      value: Schema.String.pipe(
        Schema.withConstructorDefault(Effect.fail(issue).pipe(Effect.ensuring(Effect.die(defect))))
      )
    })
    const assertions = new TestSchema.Asserts(schema).make()

    const exit = yield* Effect.exit(assertions.failEffect({}, "schema issue"))
    Assert.isExitFailure(exit)
    Assert.equals(exit.cause.reasons.map((reason) => reason._tag), ["Die", "Die"])
    const [validation, cleanup] = exit.cause.reasons
    Assert.hasTag(validation, "Die")
    Assert.isTrue(SchemaIssue.isIssue(validation.defect))
    Assert.includes(SchemaIssue.defaultFormatter(validation.defect), "schema issue")
    Assert.hasTag(cleanup, "Die")
    Assert.strictEquals(cleanup.defect, defect)
  })

  for (const method of ["decoding", "encoding", "roundTrip"] as const) {
    yield* Test.test(`${method} propagates interruption and runs finalizers`)(function*() {
      const started = yield* Deferred.make<void>()
      const finalized = yield* Ref.make(false)
      const check = SchemaGetter.checkEffect<string>(() =>
        Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
          Effect.ensuring(Ref.set(finalized, true))
        )
      )
      const schema = Schema.String.pipe(Schema.decode({ decode: check, encode: check }))
      const asserts = new TestSchema.Asserts(schema)
      const effect = method === "roundTrip"
        ? asserts.verifyRoundTripEffect({ runs: 1, seed: 1 })
        : asserts[method]().failEffect("value", "should not pass")
      const fiber = yield* Effect.forkChild(effect)
      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)
      Assert.isTrue(yield* Ref.get(finalized))
      const exit = yield* Fiber.await(fiber)
      Assert.isExitFailure(exit)
      Assert.isTrue(Cause.hasInterruptsOnly(exit.cause))
    })
  }

  yield* Test.test("round trips use both decoding and encoding services lazily")(function*() {
    class Decoding extends Context.Service<Decoding, Ref.Ref<number>>()("Decoding") {}
    class Encoding extends Context.Service<Encoding, Ref.Ref<number>>()("Encoding") {}
    const schema = Schema.String.pipe(Schema.decode({
      decode: SchemaGetter.checkEffect(() =>
        Effect.flatMap(Decoding, (ref) => Ref.update(ref, (n) => n + 1)).pipe(Effect.as(true))
      ),
      encode: SchemaGetter.checkEffect(() =>
        Effect.flatMap(Encoding, (ref) => Ref.update(ref, (n) => n + 1)).pipe(Effect.as(true))
      )
    }))
    const decoding = yield* Ref.make(0)
    const encoding = yield* Ref.make(0)
    const assertion = new TestSchema.Asserts(schema).verifyRoundTripEffect({ runs: 3, seed: 1 })
    Assert.strictEquals(yield* Ref.get(decoding), 0)
    Assert.strictEquals(yield* Ref.get(encoding), 0)
    yield* assertion.pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Decoding, decoding),
      Layer.succeed(Encoding, encoding)
    )))
    Assert.strictEquals(yield* Ref.get(decoding), 3)
    Assert.strictEquals(yield* Ref.get(encoding), 3)
  })

  yield* Test.test("round-trip assertion defects report shrunk inputs and replay")(function*() {
    const schema = Schema.Number.pipe(Schema.decodeTo(
      Schema.Number,
      SchemaTransformation.transform({ decode: (value) => value, encode: () => 0 })
    ))
    const exit = yield* Effect.exit(
      new TestSchema.Asserts(schema).verifyRoundTripEffect({ runs: 20, seed: "lossy" })
    )
    Assert.isExitFailure(exit)
    const error = Cause.squash(exit.cause)
    Assert.instanceOf(error, AssertionError)
    Assert.match(error.message, /Property falsified/)
    Assert.match(error.message, /Shrunk input:/)
    Assert.match(error.message, /Replay:/)
  })

  yield* Test.test("round trips preserve schema defects")(function*() {
    const defect = new Error("round-trip defect")
    const schema = Schema.String.pipe(Schema.decode({
      decode: SchemaGetter.passthrough(),
      encode: SchemaGetter.checkEffect(() => Effect.die(defect))
    }))
    const assertion = new TestSchema.Asserts(schema).verifyRoundTripEffect({ runs: 1, seed: 1 })
    Assert.equals(yield* Effect.exit(assertion), Exit.die(defect))
  })
})
