import { describe, it } from "@effect/vitest"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Ref,
  Result,
  Schema,
  type SchemaAST,
  SchemaGetter,
  SchemaIssue,
  SchemaParser,
  SchemaTransformation
} from "effect"
import { Assert } from "effect/testing"
import { assertSchemaIssueError } from "./assertSchemaIssueError.ts"
describe("SchemaParser", () => {
  describe("synchronous root callback defects", () => {
    const defect = new Error("callback defect")
    const fail = (): never => {
      throw defect
    }
    const getter = SchemaGetter.transform<string, string>(fail)
    const middleware = (): Effect.Effect<never> => fail()
    const declaration = Schema.declareConstructor<unknown>()([], () => fail)
    const schemas = {
      transformation: Schema.String.pipe(Schema.decodeTo(Schema.String, { decode: getter, encode: getter })),
      filter: Schema.String.check(Schema.makeFilter(fail)),
      "declaration filter": Schema.declareConstructor<unknown>()([], () => (input) => Effect.succeed(input))
        .check(Schema.makeFilter(fail)),
      middleware: Schema.String.pipe(Schema.middlewareDecoding(middleware), Schema.middlewareEncoding(middleware)),
      declaration,
      "wrapped declaration": Schema.NullOr(Schema.suspend(() => declaration))
    }

    for (const [name, schema] of Object.entries(schemas)) {
      it(`preserves ${name} defects when decoding and encoding`, () => {
        Assert.exitDie(SchemaParser.decodeUnknownExit(schema)("value"), defect)
        Assert.exitDie(SchemaParser.encodeUnknownExit(schema)("value"), defect)
      })
    }

    it.effect("Effect adapters return defects instead of throwing", () => {
      const decoding = SchemaParser.decodeUnknownEffect(declaration)("value")
      const encoding = SchemaParser.encodeUnknownEffect(declaration)("value")

      return Effect.gen(function*() {
        Assert.equals(yield* Effect.exit(decoding), Exit.die(defect))
        Assert.equals(yield* Effect.exit(encoding), Exit.die(defect))
      })
    })

    it("Promise adapters reject with defects instead of throwing", async () => {
      for (
        const parse of [
          SchemaParser.decodeUnknownPromise(declaration),
          SchemaParser.encodeUnknownPromise(declaration)
        ]
      ) {
        const result = await parse("value").then(Result.succeed, Result.fail)
        Assert.isFailure(result)
        Assert.isTrue(result.failure instanceof Error)
        Assert.equals(result.failure.cause, Cause.die(defect))
      }
    })
  })

  describe("sequential parsing", () => {
    const cases = [
      {
        name: "Struct",
        make: (item: Schema.Codec<string>) => Schema.Struct({ a: item, b: item }),
        input: { a: "a", b: "b" }
      },
      { name: "Tuple", make: (item: Schema.Codec<string>) => Schema.Tuple([item, item]), input: ["a", "b"] },
      { name: "Array", make: (item: Schema.Codec<string>) => Schema.Array(item), input: ["a", "b"] },
      {
        name: "Record",
        make: (item: Schema.Codec<string>) => Schema.Record(Schema.String, item),
        input: { a: "a", b: "b" }
      }
    ]
    for (const { input, make, name } of cases) {
      for (const errors of ["first", "all"] as const) {
        it.effect(`${name} decodes and encodes asynchronous children sequentially (${errors})`, () =>
          Effect.gen(function*() {
            const calls: Array<string> = []
            const getter = SchemaGetter.transformEffect<string, string>((value) => {
              calls.push(`start ${value}`)
              return Effect.gen(function*() {
                yield* Effect.yieldNow
                calls.push(`end ${value}`)
                return value
              })
            })
            const schema = make(Schema.String.pipe(Schema.decode({ decode: getter, encode: getter })))
            Assert.equals(yield* SchemaParser.decodeUnknownEffect(schema)(input, { errors }), input)
            Assert.equals(calls, ["start a", "end a", "start b", "end b"])
            calls.length = 0
            Assert.equals(yield* SchemaParser.encodeUnknownEffect(schema)(input, { errors }), input)
            Assert.equals(calls, ["start a", "end a", "start b", "end b"])
          }))
      }
    }
  })

  describe("element reads", () => {
    it("an array reads its length and each element once, stopping at the first rejected element", () => {
      const reads: Array<string> = []
      const tracked = (items: ReadonlyArray<unknown>) =>
        new Proxy(items, {
          get: (target, key, receiver) => {
            reads.push(String(key))
            return Reflect.get(target, key, receiver)
          }
        })
      const decode = SchemaParser.decodeUnknownSync(Schema.Array(Schema.String))

      const input = tracked(["a", "b"])
      const output = decode(input)
      Assert.equals(output, ["a", "b"])
      Assert.isTrue(output !== input)
      Assert.equals(reads, ["length", "0", "1"])

      reads.length = 0
      {
        const error = Assert.throws(() => decode(tracked(["a", 1, "c", 2])))
        assertSchemaIssueError(error, `Expected string\n  at [1]`)
      }
      Assert.equals(reads, ["length", "0", "1"])

      reads.length = 0
      {
        const error = Assert.throws(() => decode(tracked(["a", 1, "c", 2]), { errors: "all" }))
        assertSchemaIssueError(error, `Expected string\n  at [1]\nExpected string\n  at [3]`)
      }
      Assert.equals(reads, ["length", "0", "1", "2", "3"])
    })

    it.effect("an array keeps unchanged, transformed and suspended elements in order", () =>
      Effect.gen(function*() {
        const calls: Array<string> = []
        const element = Schema.String.pipe(
          Schema.decode({
            decode: SchemaGetter.transformEffect((value) => {
              calls.push(value)
              if (value === "fail") return Effect.fail(new SchemaIssue.InvalidValue())
              if (value === "upper") return Effect.succeed(value.toUpperCase())
              return value === "yield" ? Effect.yieldNow.pipe(Effect.as(value)) : Effect.succeed(value)
            }),
            encode: SchemaGetter.passthrough()
          })
        )
        const decode = SchemaParser.decodeUnknownEffect(Schema.Array(element))

        const program = decode(["a", "upper", "yield", "upper", "b"])
        Assert.equals(yield* program, ["a", "UPPER", "yield", "UPPER", "b"])
        // The returned effect runs again from the first element
        Assert.equals(yield* program, ["a", "UPPER", "yield", "UPPER", "b"])
        Assert.equals(calls, ["a", "upper", "yield", "upper", "b", "a", "upper", "yield", "upper", "b"])

        calls.length = 0
        const issue = yield* Effect.flip(decode(["a", "yield", "fail", "b"]))
        Assert.strictEquals(SchemaIssue.defaultFormatter(issue), `Expected a valid value\n  at [2]`)
        Assert.equals(calls, ["a", "yield", "fail"])
      }))
  })

  describe("product concurrency", () => {
    const cases = [
      {
        name: "Struct",
        make: (item: Schema.Codec<string>) => Schema.Struct({ a: item, b: item, c: item }),
        input: { a: "a", b: "b", c: "c" }
      },
      { name: "Tuple", make: (item: Schema.Codec<string>) => Schema.Tuple([item, item, item]), input: ["a", "b", "c"] },
      { name: "Array", make: (item: Schema.Codec<string>) => Schema.Array(item), input: ["a", "b", "c"] },
      {
        name: "Record",
        make: (item: Schema.Codec<string>) => Schema.Record(Schema.String, item),
        input: { a: "a", b: "b", c: "c" }
      }
    ]

    for (const { input, make, name } of cases) {
      it.effect(`${name} uses Effect.forEach bounded concurrency when decoding and encoding`, () =>
        Effect.gen(function*() {
          for (const operation of ["decode", "encode"] as const) {
            const started = yield* Effect.forEach([0, 1, 2], () => Deferred.make<void>())
            const releases = yield* Effect.forEach([0, 1, 2], () => Deferred.make<void>())
            const getter = SchemaGetter.transformEffect<string, string>((value) => {
              const index = value.charCodeAt(0) - 97
              return Deferred.succeed(started[index], undefined).pipe(
                Effect.andThen(Deferred.await(releases[index])),
                Effect.as(value)
              )
            })
            const schema = make(Schema.String.pipe(Schema.decode({ decode: getter, encode: getter })))
            const parse = operation === "decode"
              ? SchemaParser.decodeUnknownEffect(schema)
              : SchemaParser.encodeUnknownEffect(schema)
            const fiber = yield* parse(input, { concurrency: 2 }).pipe(Effect.forkChild)

            yield* Deferred.await(started[0])
            yield* Deferred.await(started[1])
            Assert.isFalse(yield* Deferred.isDone(started[2]))

            yield* Deferred.succeed(releases[0], undefined)
            yield* Deferred.await(started[2])
            yield* Deferred.succeed(releases[1], undefined)
            yield* Deferred.succeed(releases[2], undefined)

            Assert.equals(yield* Fiber.join(fiber), input)
          }
        }))
    }

    it.effect(`supports concurrency: "unbounded"`, () =>
      Effect.gen(function*() {
        const started = yield* Effect.forEach([0, 1, 2], () => Deferred.make<void>())
        const release = yield* Deferred.make<void>()
        const getter = SchemaGetter.transformEffect<string, string>((value) => {
          const index = value.charCodeAt(0) - 97
          return Deferred.succeed(started[index], undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(value)
          )
        })
        const schema = Schema.Array(Schema.String.pipe(Schema.decode({ decode: getter, encode: getter })))
        const fiber = yield* SchemaParser.decodeUnknownEffect(schema)(["a", "b", "c"], {
          concurrency: "unbounded"
        }).pipe(Effect.forkChild)

        yield* Effect.forEach(started, Deferred.await, { discard: true })
        yield* Deferred.succeed(release, undefined)
        Assert.equals(yield* Fiber.join(fiber), ["a", "b", "c"])
      }))

    it.effect("uses the first concurrent failure to complete and interrupts pending children", () =>
      Effect.gen(function*() {
        const firstStarted = yield* Deferred.make<void>()
        const firstInterrupted = yield* Deferred.make<void>()
        const first = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect(() =>
            Deferred.succeed(firstStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(firstInterrupted, undefined).pipe(Effect.asVoid))
            )
          ),
          encode: SchemaGetter.passthrough()
        }))
        const second = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect(() =>
            Deferred.await(firstStarted).pipe(
              Effect.andThen(Effect.fail(new SchemaIssue.InvalidValue({ message: "second failed" })))
            )
          ),
          encode: SchemaGetter.passthrough()
        }))

        const exit = yield* SchemaParser.decodeUnknownEffect(Schema.Tuple([first, second]))(["a", "b"], {
          concurrency: 2
        }).pipe(Effect.exit)

        Assert.isExitFailure(exit)
        Assert.isTrue(yield* Deferred.isDone(firstInterrupted))
        if (Exit.isFailure(exit)) {
          const error = Cause.findError(exit.cause)
          Assert.isSuccess(error)
          if (Result.isSuccess(error)) {
            Assert.strictEquals(error.success._tag, "Composite")
            if (error.success._tag === "Composite") {
              Assert.strictEquals(error.success.issues[0]._tag, "Pointer")
              if (error.success.issues[0]._tag === "Pointer") {
                Assert.equals(error.success.issues[0].path, [1])
              }
            }
          }
        }
      }))

    it.effect(`accumulates concurrent errors in completion order with errors: "all"`, () =>
      Effect.gen(function*() {
        const releaseFirst = yield* Deferred.make<void>()
        const secondCompleted = yield* Deferred.make<void>()
        const failing = (effect: Effect.Effect<void>) =>
          Schema.String.pipe(Schema.decode({
            decode: SchemaGetter.transformEffect(() =>
              effect.pipe(Effect.andThen(Effect.fail(new SchemaIssue.InvalidValue())))
            ),
            encode: SchemaGetter.passthrough()
          }))
        const schema = Schema.Tuple([
          failing(Deferred.await(releaseFirst)),
          failing(Deferred.succeed(secondCompleted, undefined).pipe(Effect.asVoid))
        ])
        const fiber = yield* SchemaParser.decodeUnknownEffect(schema)(["a", "b"], {
          concurrency: 2,
          errors: "all"
        }).pipe(Effect.exit, Effect.forkChild)

        yield* Deferred.await(secondCompleted)
        yield* Effect.yieldNow
        yield* Deferred.succeed(releaseFirst, undefined)
        const exit = yield* Fiber.join(fiber)

        Assert.isExitFailure(exit)
        if (Exit.isFailure(exit)) {
          const error = Cause.findError(exit.cause)
          Assert.isSuccess(error)
          if (Result.isSuccess(error)) {
            Assert.strictEquals(error.success._tag, "Composite")
            if (error.success._tag === "Composite") {
              Assert.equals(
                error.success.issues.map((issue) => issue._tag === "Pointer" ? issue.path : []),
                [[1], [0]]
              )
            }
          }
        }
      }))

    it.effect("uses completion order for colliding transformed Record keys", () =>
      Effect.gen(function*() {
        const releaseFirst = yield* Deferred.make<void>()
        const secondCompleted = yield* Deferred.make<void>()
        const value = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect((value) =>
            value === "first"
              ? Deferred.await(releaseFirst).pipe(Effect.as(value))
              : Deferred.succeed(secondCompleted, undefined).pipe(Effect.as(value))
          ),
          encode: SchemaGetter.passthrough()
        }))
        const schema = Schema.Record(
          Schema.String.pipe(Schema.decode(SchemaTransformation.snakeToCamel())),
          value
        )
        const fiber = yield* SchemaParser.decodeUnknownEffect(schema)({ a_b: "first", aB: "second" }, {
          concurrency: 2
        }).pipe(Effect.forkChild)

        yield* Deferred.await(secondCompleted)
        yield* Effect.yieldNow
        yield* Deferred.succeed(releaseFirst, undefined)
        Assert.equals(yield* Fiber.join(fiber), { aB: "first" })
      }))

    it.effect("applies the concurrency limit independently to nested products", () =>
      Effect.gen(function*() {
        const started = yield* Ref.make(0)
        const allStarted = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        const item = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect((value) =>
            Ref.updateAndGet(started, (n) => n + 1).pipe(
              Effect.tap((n) => n === 4 ? Deferred.succeed(allStarted, undefined) : Effect.void),
              Effect.andThen(Deferred.await(release)),
              Effect.as(value)
            )
          ),
          encode: SchemaGetter.passthrough()
        }))
        const schema = Schema.Array(Schema.Array(item))
        const input = [["a", "b"], ["c", "d"]]
        const fiber = yield* SchemaParser.decodeUnknownEffect(schema)(input, { concurrency: 2 }).pipe(Effect.forkChild)

        yield* Deferred.await(allStarted)
        Assert.strictEquals(yield* Ref.get(started), 4)
        yield* Deferred.succeed(release, undefined)
        Assert.equals(yield* Fiber.join(fiber), input)
      }))

    it.effect("keeps Union member evaluation sequential", () =>
      Effect.gen(function*() {
        const firstStarted = yield* Deferred.make<void>()
        const releaseFirst = yield* Deferred.make<void>()
        const secondStarted = yield* Deferred.make<void>()
        const first = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect(() =>
            Deferred.succeed(firstStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseFirst)),
              Effect.as("first")
            )
          ),
          encode: SchemaGetter.passthrough()
        }))
        const second = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect(() =>
            Deferred.succeed(secondStarted, undefined).pipe(Effect.as("second"))
          ),
          encode: SchemaGetter.passthrough()
        }))
        const fiber = yield* SchemaParser.decodeUnknownEffect(Schema.Union([first, second]))("value", {
          concurrency: "unbounded"
        }).pipe(Effect.forkChild)

        yield* Deferred.await(firstStarted)
        yield* Effect.yieldNow
        Assert.isFalse(yield* Deferred.isDone(secondStarted))
        yield* Deferred.succeed(releaseFirst, undefined)
        Assert.strictEquals(yield* Fiber.join(fiber), "first")
        Assert.isFalse(yield* Deferred.isDone(secondStarted))
      }))

    it("keeps synchronous product parsers eager", () => {
      const result = SchemaParser.decodeUnknownEffect(Schema.Array(Schema.String))(["a", "b"], {
        concurrency: "unbounded"
      })
      Assert.isTrue(Exit.isExit(result))
      if (Exit.isSuccess(result)) {
        Assert.equals(result.value, ["a", "b"])
      }
    })

    it.effect("applies concurrency to constructor defaults", () =>
      Effect.gen(function*() {
        const firstStarted = yield* Deferred.make<void>()
        const secondStarted = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        const field = (value: string, started: Deferred.Deferred<void>) =>
          Schema.String.pipe(Schema.withConstructorDefault(
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(value)
            )
          ))
        const schema = Schema.Struct({
          a: field("a", firstStarted),
          b: field("b", secondStarted)
        })
        const fiber = yield* SchemaParser.makeEffect(schema)({}, {
          parseOptions: { concurrency: 2 }
        }).pipe(Effect.forkChild)

        yield* Deferred.await(firstStarted)
        yield* Deferred.await(secondStarted)
        yield* Deferred.succeed(release, undefined)
        Assert.equals(yield* Fiber.join(fiber), { a: "a", b: "b" })
      }))
  })

  describe("makeEffect", () => {
    it.effect("defers deriving the type AST until the maker is called and derives it once", () =>
      Effect.gen(function*() {
        let encodingReads = 0
        const ast = new Proxy(Schema.String.ast, {
          get(target, property, receiver) {
            if (property === "encoding") {
              encodingReads++
            }
            return Reflect.get(target, property, receiver)
          }
        })
        const schema: { ast: SchemaAST.AST } = { ast }
        const make = SchemaParser.makeEffect(schema as Schema.Codec<string>)
        schema.ast = Schema.Number.ast

        Assert.strictEquals(encodingReads, 0)
        const effect = make("a")
        Assert.isTrue(encodingReads > 0)
        Assert.strictEquals(yield* effect, "a")
        const reads = encodingReads
        Assert.strictEquals(yield* make("b"), "b")
        Assert.strictEquals(encodingReads, reads)
      }))
  })

  const makeMixedCause = () =>
    Cause.combine(
      Cause.fail(new SchemaIssue.InvalidValue({ message: "schema issue" })),
      Cause.die(new Error("defect"))
    )
  describe("make", () => {
    it("rejects valid fields when a class-level check fails", () => {
      class CheckedError extends Schema.TaggedError<CheckedError>()("CheckedError", {
        code: Schema.Number
      }) {}
      const schema = CheckedError.check(
        Schema.makeFilter(({ code }) => code > 0, { expected: "positive code" })
      )
      const make = SchemaParser.make(schema)
      const valid = new CheckedError({ code: 1 })
      const invalid = new CheckedError({ code: 0 })

      Assert.strictEquals(make(valid), valid)

      const error = Assert.throws(() => make(invalid))
      assertSchemaIssueError(error, "Expected positive code")
    })

    it("should throw an error when the input is invalid", () => {
      const schema = Schema.String
      const e = Assert.throws(() => SchemaParser.make(schema)(null as any))
      assertSchemaIssueError(e, "Expected string")
    })

    it("should throw an error when the cause contains both an Issue and a defect", () => {
      const schema = Schema.Struct({
        a: Schema.String.pipe(Schema.withConstructorDefault(Effect.failCause(makeMixedCause())))
      })

      const e = Assert.throws(() => SchemaParser.make(schema)({}), Error)
      Assert.strictEquals(e.message, "Constructor adapter can only throw schema issues")
      Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
    })
  })

  describe("makeOption", () => {
    it("should throw an error when the cause is not an Issue", () => {
      const schema = Schema.Struct({
        a: Schema.String.pipe(Schema.withConstructorDefault(Effect.die(new Error("make defect"))))
      })

      const e = Assert.throws(() => SchemaParser.makeOption(schema)({}), Error)
      Assert.strictEquals(e.message, "Option adapter can only return none for schema issues")
      Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
    })

    it("should throw an error when the cause contains both an Issue and a defect", () => {
      const schema = Schema.Struct({
        a: Schema.String.pipe(Schema.withConstructorDefault(Effect.failCause(makeMixedCause())))
      })

      const e = Assert.throws(() => SchemaParser.makeOption(schema)({}), Error)
      Assert.strictEquals(e.message, "Option adapter can only return none for schema issues")
      Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
    })
  })

  describe("decodeUnknownSync / encodeUnknownSync", () => {
    it("decodes inherited struct properties", () => {
      const schema = Schema.Struct({
        required: Schema.String,
        optional: Schema.optionalKey(Schema.String),
        defaulted: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("default"))),
        own: Schema.String
      })
      const input = Object.assign(
        Object.create({
          required: "required",
          optional: "optional",
          defaulted: "inherited"
        }),
        { own: "own" }
      )

      const output = SchemaParser.decodeUnknownSync(schema)(input)

      Assert.equals(output, {
        required: "required",
        optional: "optional",
        defaulted: "inherited",
        own: "own"
      })
      for (const key of ["required", "optional", "defaulted", "own"]) {
        Assert.isTrue(Object.hasOwn(output, key))
      }

      const encoded = SchemaParser.encodeUnknownSync(Schema.Struct({ required: Schema.String }))(
        Object.create({ required: "required" })
      )
      Assert.equals(encoded, { required: "required" })
      Assert.isTrue(Object.hasOwn(encoded, "required"))

      Assert.equals(SchemaParser.decodeUnknownSync(schema)({ required: "required", own: "own" }), {
        required: "required",
        defaulted: "default",
        own: "own"
      })
    })

    it("decodes inherited string, number, and symbol fields", () => {
      const symbol = Symbol("field")
      const schema = Schema.Struct({
        text: Schema.String,
        1: Schema.Number,
        [symbol]: Schema.Boolean
      })
      const output = SchemaParser.decodeUnknownSync(schema)(Object.create({ text: "a", 1: 1, [symbol]: true }))

      Assert.equals(output, { text: "a", 1: 1, [symbol]: true })
      for (const key of ["text", "1", symbol]) Assert.isTrue(Object.hasOwn(output, key))
    })

    it("distinguishes an inherited undefined property from a missing property", () => {
      const schema = Schema.Struct({
        value: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("default")))
      })
      const decode = SchemaParser.decodeUnknownSync(schema)

      Assert.equals(decode({}), { value: "default" })
      const error = Assert.throws(() => decode(Object.create({ value: undefined })))
      assertSchemaIssueError(error, `Expected string\n  at ["value"]`)
    })

    it("selects union members using inherited discriminants", () => {
      const schema = Schema.Union([
        Schema.Struct({ _tag: Schema.Literal("A"), value: Schema.String }),
        Schema.Struct({ _tag: Schema.Literal("B"), value: Schema.Number })
      ])
      const input = Object.assign(Object.create({ _tag: "A" }), { value: "value" })
      const output = SchemaParser.decodeUnknownSync(schema)(input)

      Assert.equals(output, { _tag: "A", value: "value" })
      Assert.isTrue(Object.hasOwn(output, "_tag"))
    })

    it("requires Object.prototype field names to be own properties", () => {
      const schema = Schema.Struct({
        constructor: Schema.optionalKey(Schema.String),
        toString: Schema.optional(Schema.String),
        valueOf: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("default")))
      })
      // TypeScript sees inherited members, so compare these runtime results as unknown.
      Assert.equals<unknown>(SchemaParser.decodeUnknownSync(schema)({}), { valueOf: "default" })
      Assert.equals<unknown>(SchemaParser.decodeUnknownSync(schema)(Object.create({ constructor: "inherited" })), {
        valueOf: "default"
      })
      const encodingInput = { constructor: "own", valueOf: "default" }
      Assert.equals<unknown>(SchemaParser.encodeUnknownSync(schema)(encodingInput), encodingInput)
      Assert.isFalse(SchemaParser.is(schema)({}))
      Assert.isTrue(SchemaParser.is(schema)({ valueOf: "default" }))
      const own = { constructor: "own", toString: "own", valueOf: "own" }
      Assert.equals(SchemaParser.decodeUnknownSync(schema)(own), own)
    })

    it("reports a missing required Object.prototype field", () => {
      const error = Assert.throws(() => SchemaParser.decodeUnknownSync(Schema.Struct({ toString: Schema.String }))({}))
      assertSchemaIssueError(error, `Missing key\n  at ["toString"]`)
    })

    it("requires __proto__ to be an own property", () => {
      const schema = Schema.Struct({ ["__proto__"]: Schema.String })
      Assert.throws(() => SchemaParser.decodeUnknownSync(schema)(Object.create({ __proto__: "value" })))
      Assert.equals(SchemaParser.decodeUnknownSync(schema)({ ["__proto__"]: "value" }), {
        ["__proto__"]: "value"
      })
    })

    it("keeps dynamic record properties own-only while finite record keys are declared", () => {
      const input = Object.assign(Object.create({ inherited: 1 }), { own: 2 })
      Assert.equals(SchemaParser.decodeUnknownSync(Schema.Record(Schema.String, Schema.Number))(input), { own: 2 })

      const finite = Schema.Record(Schema.Literal("inherited"), Schema.Number)
      Assert.equals(SchemaParser.decodeUnknownSync(finite)(input), { inherited: 1 })
    })

    it("should throw an error when the input is invalid", () => {
      const schema = Schema.String
      {
        const e = Assert.throws(() => SchemaParser.decodeUnknownSync(schema)(null))
        assertSchemaIssueError(e, "Expected string")
      }
      {
        const e = Assert.throws(() => SchemaParser.encodeUnknownSync(schema)(null))
        assertSchemaIssueError(e, "Expected string")
      }
    })

    it("should throw an error when the cause contains both an Issue and a defect", () => {
      const decodeSchema = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause())),
        encode: SchemaGetter.passthrough()
      }))
      const encodeSchema = Schema.String.pipe(Schema.encode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause()))
      }))

      {
        const e = Assert.throws(() => SchemaParser.decodeUnknownSync(decodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Sync adapter can only throw schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
      {
        const e = Assert.throws(() => SchemaParser.encodeUnknownSync(encodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Sync adapter can only throw schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
    })
  })

  describe("decodeUnknownPromise / encodeUnknownPromise", () => {
    it("should reject with an error when the input is invalid", async () => {
      const schema = Schema.String
      const r1 = await SchemaParser.decodeUnknownPromise(schema)(null).then(Result.succeed, Result.fail)
      Assert.isFailure(r1)
      assertSchemaIssueError(r1.failure, "Expected string")
      const r2 = await SchemaParser.encodeUnknownPromise(schema)(null).then(Result.succeed, Result.fail)
      Assert.isFailure(r2)
      assertSchemaIssueError(r2.failure, "Expected string")
    })

    it("should reject with an error when the cause contains both an Issue and a defect", async () => {
      const decodeSchema = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause())),
        encode: SchemaGetter.passthrough()
      }))
      const encodeSchema = Schema.String.pipe(Schema.encode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause()))
      }))

      const r1 = await SchemaParser.decodeUnknownPromise(decodeSchema)("a").then(Result.succeed, Result.fail)
      Assert.isFailure(r1)
      Assert.isTrue(r1.failure instanceof Error)
      Assert.strictEquals(r1.failure.message, "Promise adapter can only reject schema issues")
      Assert.isTrue(Cause.hasDies(r1.failure.cause as Cause.Cause<never>))

      const r2 = await SchemaParser.encodeUnknownPromise(encodeSchema)("a").then(Result.succeed, Result.fail)
      Assert.isFailure(r2)
      Assert.isTrue(r2.failure instanceof Error)
      Assert.strictEquals(r2.failure.message, "Promise adapter can only reject schema issues")
      Assert.isTrue(Cause.hasDies(r2.failure.cause as Cause.Cause<never>))
    })
  })

  describe("decodeUnknownOption / encodeUnknownOption", () => {
    it("should return none when the input is invalid", () => {
      const schema = Schema.String
      Assert.isSome(SchemaParser.decodeUnknownOption(schema)("a"))
      Assert.isNone(SchemaParser.decodeUnknownOption(schema)(null))
      Assert.isSome(SchemaParser.encodeUnknownOption(schema)("a"))
      Assert.isNone(SchemaParser.encodeUnknownOption(schema)(null))
    })

    it("should throw an error when the cause is not an Issue", () => {
      const decodeSchema = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.die(new Error("decode defect"))),
        encode: SchemaGetter.passthrough()
      }))
      const encodeSchema = Schema.String.pipe(Schema.encode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.transformOptionalEffect(() => Effect.die(new Error("encode defect")))
      }))

      {
        const e = Assert.throws(() => SchemaParser.decodeUnknownOption(decodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Option adapter can only return none for schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
      {
        const e = Assert.throws(() => SchemaParser.encodeUnknownOption(encodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Option adapter can only return none for schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
    })

    it("should throw an error when the cause contains both an Issue and a defect", () => {
      const decodeSchema = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause())),
        encode: SchemaGetter.passthrough()
      }))
      const encodeSchema = Schema.String.pipe(Schema.encode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause()))
      }))

      {
        const e = Assert.throws(() => SchemaParser.decodeUnknownOption(decodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Option adapter can only return none for schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
      {
        const e = Assert.throws(() => SchemaParser.encodeUnknownOption(encodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Option adapter can only return none for schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
    })
  })

  describe("is", () => {
    it("should return false when the input is invalid", () => {
      const is = SchemaParser.is(Schema.String)
      Assert.isTrue(is("a"))
      Assert.isFalse(is(null))
    })

    it("should throw an error when the cause is not an Issue", () => {
      const schema = Schema.declareConstructor<string>()(
        [],
        () => () => Effect.die(new Error("is defect"))
      )

      const e = Assert.throws(() => SchemaParser.is(schema)("a"), Error)
      Assert.strictEquals(e.message, "Type guard adapter can only return false for schema issues")
      Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
    })

    it("should throw an error when the cause contains both an Issue and a defect", () => {
      const schema = Schema.declareConstructor<string>()(
        [],
        () => () => Effect.failCause(makeMixedCause())
      )

      const e = Assert.throws(() => SchemaParser.is(schema)("a"), Error)
      Assert.strictEquals(e.message, "Type guard adapter can only return false for schema issues")
      Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
    })
  })

  describe("asserts", () => {
    it("should use the default parse options", () => {
      const schema = Schema.Struct({ a: Schema.String, b: Schema.String })

      // `errors: "all"` would report both keys
      const e = Assert.throws(() => SchemaParser.asserts(schema, { a: 1, b: 2 }))
      assertSchemaIssueError(e, `Expected string\n  at ["a"]`)

      // `onExcessProperty: "error"` would reject the excess key
      SchemaParser.asserts(schema, { a: "a", b: "b", c: 1 })
    })

    it("should assert the type side of the schema", () => {
      const schema = Schema.Struct({ a: Schema.FiniteFromString })

      SchemaParser.asserts(schema, { a: 1 })

      const e = Assert.throws(() => SchemaParser.asserts(schema, { a: "1" }))
      assertSchemaIssueError(e, `Expected number\n  at ["a"]`)
    })

    it("should throw an error when the cause is not an Issue", () => {
      const schema = Schema.declareConstructor<string>()(
        [],
        () => () => Effect.die(new Error("assert defect"))
      )

      const e = Assert.throws(() => SchemaParser.asserts(schema, "a"), Error)
      Assert.strictEquals(e.message, "Assertion adapter can only throw schema issues")
      Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
    })

    it("should throw an error when the cause contains both an Issue and a defect", () => {
      const schema = Schema.declareConstructor<string>()(
        [],
        () => () => Effect.failCause(makeMixedCause())
      )

      const e = Assert.throws(() => SchemaParser.asserts(schema, "a"), Error)
      Assert.strictEquals(e.message, "Assertion adapter can only throw schema issues")
      Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
    })
  })

  describe("decodeUnknownResult / encodeUnknownResult", () => {
    it("should throw an error when the cause is not an Issue", () => {
      const decodeSchema = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.die(new Error("decode defect"))),
        encode: SchemaGetter.passthrough()
      }))
      const encodeSchema = Schema.String.pipe(Schema.encode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.transformOptionalEffect(() => Effect.die(new Error("encode defect")))
      }))

      {
        const e = Assert.throws(() => SchemaParser.decodeUnknownResult(decodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Result adapter can only return schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
      {
        const e = Assert.throws(() => SchemaParser.encodeUnknownResult(encodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Result adapter can only return schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
    })

    it("should throw an error when the cause contains both an Issue and a defect", () => {
      const decodeSchema = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause())),
        encode: SchemaGetter.passthrough()
      }))
      const encodeSchema = Schema.String.pipe(Schema.encode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause()))
      }))

      {
        const e = Assert.throws(() => SchemaParser.decodeUnknownResult(decodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Result adapter can only return schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
      {
        const e = Assert.throws(() => SchemaParser.encodeUnknownResult(encodeSchema)("a"), Error)
        Assert.strictEquals(e.message, "Result adapter can only return schema issues")
        Assert.isTrue(Cause.hasDies(e.cause as Cause.Cause<never>))
      }
    })
  })

  describe("decodeUnknownExit", () => {
    it("preserves values that use Effect data protocols", () => {
      let executions = 0
      const suspended = Effect.sync(() => {
        executions++
        return "a"
      })
      const decode = SchemaParser.decodeUnknownExit(Schema.Unknown)
      const values = [Option.none(), Option.some("a"), Exit.succeed("a"), Exit.fail("a"), suspended]

      for (const value of values) {
        const result = decode(value)
        Assert.isExitSuccess(result)
        Assert.strictEquals(result.value, value)
      }
      Assert.strictEquals(executions, 0)

      const failure = Exit.fail("a")
      const unionResult = SchemaParser.decodeUnknownExit(Schema.Union([Schema.Unknown]))(failure)
      Assert.isExitSuccess(unionResult)
      Assert.strictEquals(unionResult.value, failure)
    })

    it("distinguishes missing tuple elements from undefined", () => {
      const decode = SchemaParser.decodeUnknownExit(
        Schema.Tuple([Schema.optionalKey(Schema.Undefined)])
      )

      const empty = decode([])
      Assert.isExitSuccess(empty)
      Assert.strictEquals(empty.value.length, 0)

      const present = decode([undefined])
      Assert.isExitSuccess(present)
      Assert.strictEquals(present.value.length, 1)
      Assert.isTrue(Object.hasOwn(present.value, 0))

      const sparse = decode(new Array(1))
      Assert.isExitSuccess(sparse)
      Assert.strictEquals(sparse.value.length, 1)
      Assert.isTrue(Object.hasOwn(sparse.value, 0))
    })

    it("preserves missing optional template literals", () => {
      const template = Schema.optionalKey(Schema.TemplateLiteral(["a", Schema.String]))
      const decodeTuple = SchemaParser.decodeUnknownExit(Schema.Tuple([template]))
      const decodeStruct = SchemaParser.decodeUnknownExit(Schema.Struct({ value: template }))

      const tuple = decodeTuple([])
      Assert.isExitSuccess(tuple)
      Assert.strictEquals(tuple.value.length, 0)

      const struct = decodeStruct({})
      Assert.isExitSuccess(struct)
      Assert.isTrue(!Object.hasOwn(struct.value, "value"))
    })

    it("reads property and index values once", () => {
      let propertyReads = 0
      let indexReads = 0
      const propertyInput = {
        get value(): unknown {
          propertyReads++
          return propertyReads === 1 ? "a" : 1
        }
      }
      const indexInput = {
        get value(): unknown {
          indexReads++
          return indexReads === 1 ? "a" : 1
        }
      }

      const property = SchemaParser.decodeUnknownExit(Schema.Struct({ value: Schema.String }))(propertyInput)
      Assert.isExitSuccess(property)
      Assert.strictEquals(property.value.value, "a")
      Assert.strictEquals(propertyReads, 1)

      const index = SchemaParser.decodeUnknownExit(Schema.Record(Schema.String, Schema.String))(indexInput)
      Assert.isExitSuccess(index)
      Assert.strictEquals(index.value.value, "a")
      Assert.strictEquals(indexReads, 1)

      let rejectedReads = 0
      const rejectedKey = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.fail(new SchemaIssue.InvalidValue())),
        encode: SchemaGetter.passthrough()
      }))
      const rejectedInput = {
        get value(): unknown {
          rejectedReads++
          return "a"
        }
      }
      const rejected = SchemaParser.decodeUnknownExit(Schema.Record(rejectedKey, Schema.String))(rejectedInput)
      Assert.isExitFailure(rejected)
      Assert.strictEquals(rejectedReads, 0)
    })

    it("keeps synchronous transformations eager", () => {
      const effect = SchemaParser.decodeUnknownEffect(Schema.NumberFromString)("1")
      Assert.isTrue(Exit.isExit(effect))
      Assert.isExitSuccess(effect)
      Assert.strictEquals(effect.value, 1)
    })

    it("rejects a missing root output", () => {
      const schema = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.succeedNone),
        encode: SchemaGetter.passthrough()
      }))
      const result = SchemaParser.decodeUnknownExit(schema)("value")

      Assert.isExitFailure(result)
    })

    it("rejects a missing root output after parsing structural schemas", () => {
      const missing = SchemaGetter.transformOptionalEffect<never, unknown>(() => Effect.succeedNone)
      const array = Schema.Array(Schema.String).pipe(Schema.decode({
        decode: missing,
        encode: missing
      }))
      const struct = Schema.Struct({ value: Schema.String }).pipe(Schema.decode({
        decode: missing,
        encode: missing
      }))

      Assert.isExitFailure(SchemaParser.decodeUnknownExit(array)(["value"]))
      Assert.isExitFailure(SchemaParser.encodeUnknownExit(array)(["value"]))
      Assert.isExitFailure(SchemaParser.decodeUnknownExit(struct)({ value: "value" }))
      Assert.isExitFailure(SchemaParser.encodeUnknownExit(struct)({ value: "value" }))
    })

    it("rejects an invalid root without compiling deeply nested structural parsers", () => {
      let array: Schema.Codec<unknown> = Schema.String
      let struct: Schema.Codec<unknown> = Schema.String
      for (let i = 0; i < 5_000; i++) {
        array = Schema.Array(array)
        struct = Schema.Struct({ value: struct })
      }

      Assert.isExitFailure(SchemaParser.decodeUnknownExit(array)(null))
      Assert.isExitFailure(SchemaParser.decodeUnknownExit(struct)(null))
    })

    it("stops outer checks after an aborting check in a FilterGroup", () => {
      let innerRuns = 0
      let outerRuns = 0
      const group = Schema.makeFilter(() => false).abort().and(
        Schema.makeFilter(() => {
          innerRuns++
          return false
        })
      )
      const schema = Schema.String.check(
        group,
        Schema.makeFilter(() => {
          outerRuns++
          return false
        })
      )

      const result = SchemaParser.decodeUnknownExit(schema, { errors: "all" })("value")

      Assert.isExitFailure(result)
      Assert.strictEquals(innerRuns, 0)
      Assert.strictEquals(outerRuns, 0)
    })

    it.effect("preserves unchanged values through asynchronous middleware", () =>
      Effect.gen(function*() {
        const schema = Schema.String.pipe(
          Schema.middlewareDecoding((effect) => Effect.yieldNow.pipe(Effect.andThen(effect)))
        )

        Assert.strictEquals(yield* SchemaParser.decodeUnknownEffect(schema)("value"), "value")
      }))

    it.effect("wraps an asynchronous failure from a uniquely selected union member", () =>
      Effect.gen(function*() {
        const failing = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformOptionalEffect(() =>
            Effect.yieldNow.pipe(
              Effect.andThen(Effect.fail(new SchemaIssue.InvalidValue()))
            )
          ),
          encode: SchemaGetter.passthrough()
        }))
        const schema = Schema.Union([
          Schema.Struct({ kind: Schema.Literal("a"), value: Schema.String }),
          Schema.Struct({ kind: Schema.Literal("b"), value: failing })
        ])

        const exit = yield* Effect.exit(
          SchemaParser.decodeUnknownEffect(schema)({ kind: "b", value: "value" })
        )
        Assert.isExitFailure(exit)
        const error = Cause.findError(exit.cause)
        Assert.isSuccess(error)
        Assert.strictEquals(error.success._tag, "AnyOf")
      }))

    it.effect("resolves an unchanged union candidate after an asynchronous failure", () =>
      Effect.gen(function*() {
        const delayedFailure = Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformOptionalEffect(() =>
            Effect.yieldNow.pipe(
              Effect.andThen(Effect.fail(new SchemaIssue.InvalidValue()))
            )
          ),
          encode: SchemaGetter.passthrough()
        }))
        const schema = Schema.Union([delayedFailure, Schema.String])

        Assert.strictEquals(
          yield* SchemaParser.decodeUnknownEffect(schema)("value"),
          "value"
        )
      }))

    it("does not replay eager fields after encountering a suspended transformation", () => {
      const calls: Array<string> = []
      const field = (name: string, suspended = false) =>
        Schema.String.pipe(Schema.decode({
          decode: SchemaGetter.transformOptionalEffect((input) => {
            calls.push(name)
            return suspended ? Effect.suspend(() => Effect.succeed(input)) : Effect.succeed(input)
          }),
          encode: SchemaGetter.passthrough()
        }))
      const schema = Schema.Struct({
        a: field("a"),
        b: field("b", true),
        c: field("c")
      })

      const exit = SchemaParser.decodeUnknownExit(schema)({ a: "a", b: "b", c: "c" })

      Assert.isExitSuccess(exit)
      Assert.strictEquals(calls.join(","), "a,b,c")
    })

    it.effect("keeps earlier results intact when a suspended Struct decoder is run again", () =>
      Effect.gen(function*() {
        let ids = 0
        let names = 0
        const id = Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect(() => Effect.sync(() => ++ids)),
          encode: SchemaGetter.passthrough()
        }))
        const schema = Schema.Struct({
          name: Schema.String.pipe(Schema.decode({
            decode: SchemaGetter.transform((name) => {
              names++
              return name.toUpperCase()
            }),
            encode: SchemaGetter.passthrough()
          })),
          id,
          nextId: id
        })
        const program = SchemaParser.decodeUnknownEffect(schema)({ name: "a", id: 0, nextId: 0 })
        const first = yield* program
        const second = yield* program
        Assert.equals([first, second], [
          { name: "A", id: 1, nextId: 2 },
          { name: "A", id: 3, nextId: 4 }
        ])
        Assert.strictEquals(names, 1)
      }))

    it("converts synchronous property parser throws into defects", () => {
      const field = Schema.declareConstructor<string>()([], () => () => {
        throw new Error("property defect")
      })
      const schema = Schema.Struct({ field })

      const exit = SchemaParser.decodeUnknownExit(schema)({ field: "value" })

      Assert.isExitFailure(exit)
      Assert.isTrue(Cause.hasDies(exit.cause))
    })

    it("keeps encoding-link parser compilation lazy for Suspend", () => {
      let evaluations = 0
      const schema = Schema.suspend(() => {
        evaluations++
        return Schema.String
      }).pipe(Schema.decode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.passthrough()
      }))

      const decode = SchemaParser.decodeUnknownExit(schema)
      Assert.strictEquals(evaluations, 0)
      Assert.strictEquals(decode("a")._tag, "Success")
      Assert.strictEquals(evaluations, 1)
      Assert.strictEquals(decode("b")._tag, "Success")
      Assert.strictEquals(evaluations, 1)
    })

    it("keeps direct Suspend parser compilation lazy", () => {
      let evaluations = 0
      const schema = Schema.suspend(() => {
        evaluations++
        return Schema.String
      })

      const decode = SchemaParser.decodeUnknownExit(schema)
      Assert.strictEquals(evaluations, 0)
      Assert.strictEquals(decode("a")._tag, "Success")
      Assert.strictEquals(evaluations, 1)
      Assert.strictEquals(decode("b")._tag, "Success")
      Assert.strictEquals(evaluations, 1)
    })

    it("supports mutually recursive Suspend parsers", () => {
      interface A {
        readonly _tag: "A"
        readonly next: string | B
      }
      interface B {
        readonly _tag: "B"
        readonly next: string | A
      }
      const A = Schema.Struct({
        _tag: Schema.Literal("A"),
        next: Schema.Union([Schema.String, Schema.suspend((): Schema.Codec<B> => B)])
      })
      const B = Schema.Struct({
        _tag: Schema.Literal("B"),
        next: Schema.Union([Schema.String, Schema.suspend((): Schema.Codec<A> => A)])
      })
      const decode = SchemaParser.decodeUnknownExit(A)

      Assert.strictEquals(decode({ _tag: "A", next: { _tag: "B", next: { _tag: "A", next: "end" } } })._tag, "Success")
    })

    it("keeps Declaration parser compilation lazy and shared by AST identity", () => {
      let evaluations = 0
      const schema = Schema.declareConstructor<unknown>()([], () => {
        evaluations++
        return (input) => Effect.succeed(input)
      })

      const decode = SchemaParser.decodeUnknownExit(schema)
      const decodeAgain = SchemaParser.decodeUnknownExit(schema)
      Assert.strictEquals(evaluations, 0)
      Assert.strictEquals(decode("a")._tag, "Success")
      Assert.strictEquals(evaluations, 1)
      Assert.strictEquals(decodeAgain("b")._tag, "Success")
      Assert.strictEquals(evaluations, 1)
    })

    it("keeps untried Declaration union members lazy", () => {
      let evaluations = 0
      const declaration = Schema.declareConstructor<unknown>()([], () => {
        evaluations++
        return (input) => Effect.succeed(input)
      })
      const decode = SchemaParser.decodeUnknownExit(Schema.Union([Schema.Literal("a"), declaration]))

      Assert.strictEquals(decode("a")._tag, "Success")
      Assert.strictEquals(evaluations, 0)
      Assert.strictEquals(decode("b")._tag, "Success")
      Assert.strictEquals(evaluations, 1)
    })

    it("keeps encode-side Declaration and Suspend parser compilation lazy", () => {
      let declarationEvaluations = 0
      let suspendEvaluations = 0
      const declaration = Schema.declareConstructor<unknown>()([], () => {
        declarationEvaluations++
        return (input) => Effect.succeed(input)
      })
      const suspend = Schema.suspend(() => {
        suspendEvaluations++
        return Schema.String
      })

      const encodeDeclaration = SchemaParser.encodeUnknownExit(declaration)
      const encodeSuspend = SchemaParser.encodeUnknownExit(suspend)
      Assert.strictEquals(declarationEvaluations, 0)
      Assert.strictEquals(suspendEvaluations, 0)
      Assert.strictEquals(encodeDeclaration("a")._tag, "Success")
      Assert.strictEquals(encodeSuspend("a")._tag, "Success")
      Assert.strictEquals(declarationEvaluations, 1)
      Assert.strictEquals(suspendEvaluations, 1)
      Assert.strictEquals(encodeDeclaration("b")._tag, "Success")
      Assert.strictEquals(encodeSuspend("b")._tag, "Success")
      Assert.strictEquals(declarationEvaluations, 1)
      Assert.strictEquals(suspendEvaluations, 1)
    })

    for (const operation of ["decode", "encode"] as const) {
      it(`${operation} retries failed factories and reuses eager parsers after defects`, () => {
        const factoryDefect = new Error("factory defect")
        const parserDefect = new Error("parser defect")
        let factories = 0
        const calls: Array<unknown> = []
        const schema = Schema.declareConstructor<unknown>()([], () => {
          if (++factories === 1) throw factoryDefect
          return (input) => {
            calls.push(input)
            if (input === "bad") throw parserDefect
            return Effect.succeed(input)
          }
        }).check(Schema.makeFilter(() => true))
        const parse = operation === "decode"
          ? SchemaParser.decodeUnknownEffect(schema)
          : SchemaParser.encodeUnknownEffect(schema)

        Assert.strictEquals(factories, 0)
        const error = Assert.throws(() => parse("value"))
        Assert.strictEquals(error, factoryDefect)
        Assert.equals(parse("bad"), Exit.die(parserDefect))
        Assert.equals(parse("good"), Exit.succeed("good"))
        Assert.equals(calls, ["bad", "good"])
        Assert.strictEquals(factories, 2)
      })

      for (const kind of ["Declaration", "Suspend"] as const) {
        it(`${operation} retries failed child ${kind} factories inside Option callbacks`, () => {
          const factoryDefect = new Error("factory defect")
          let factories = 0
          const child = kind === "Declaration"
            ? Schema.declareConstructor<unknown>()([], () => {
              if (++factories === 1) throw factoryDefect
              return (input) => Effect.succeed(input)
            })
            : Schema.suspend(() => {
              if (++factories === 1) throw factoryDefect
              return Schema.String
            })
          const schema = Schema.Option(child)
          const parse = operation === "decode"
            ? SchemaParser.decodeUnknownExit(schema)
            : SchemaParser.encodeUnknownExit(schema)

          Assert.strictEquals(factories, 0)
          const failure = parse(Option.some("value"))
          Assert.isExitFailure(failure)
          const defect = Cause.findDefect(failure.cause)
          Assert.isSuccess(defect)
          Assert.strictEquals(defect.success, factoryDefect)
          Assert.strictEquals(factories, 1)
          Assert.exitSuccess(parse(Option.some("value")), Option.some("value"))
          Assert.strictEquals(factories, 2)
        })
      }
    }

    it("retries lazy Suspend parser compilation after a synchronous thunk failure", () => {
      let evaluations = 0
      const schema = Schema.suspend(() => {
        if (++evaluations === 1) {
          throw new Error("thunk failure")
        }
        return Schema.String
      })
      const decode = SchemaParser.decodeUnknownExit(schema)

      const error = Assert.throws(() => decode("a"), Error)
      Assert.strictEquals(error.message, "thunk failure")
      Assert.strictEquals(decode("b")._tag, "Success")
      Assert.strictEquals(decode("c")._tag, "Success")
      Assert.strictEquals(evaluations, 2)
    })

    it("should preserve mixed causes in union candidates instead of trying later candidates", () => {
      const failure = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(makeMixedCause())),
        encode: SchemaGetter.passthrough()
      }))
      const schema = Schema.Union([
        failure,
        Schema.Literal("a")
      ])
      const taggedSchema = Schema.Union([
        Schema.Struct({ kind: Schema.Literal("a"), value: failure }),
        Schema.Struct({ kind: Schema.Literal("b"), value: Schema.String })
      ])

      for (
        const exit of [
          SchemaParser.decodeUnknownExit(schema)("a"),
          SchemaParser.decodeUnknownExit(taggedSchema)({ kind: "a", value: "a" })
        ] as ReadonlyArray<Exit.Exit<unknown, SchemaIssue.Issue>>
      ) {
        Assert.isExitFailure(exit)
        Assert.isTrue(Exit.hasDies(exit))
        const error = Cause.findError(exit.cause)
        Assert.isSuccess(error)
        Assert.isTrue(SchemaIssue.isIssue(error.success))
      }
    })
  })
})
