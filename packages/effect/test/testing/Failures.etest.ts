import { assert } from "@effect/vitest"
import {
  Cause,
  Data,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Redactable,
  Redacted,
  Schema,
  Stream
} from "effect"
import { RpcClient, type RpcMessage, RpcSerialization, RpcServer } from "effect/rpc"
import { RpcClientError } from "effect/rpc/RpcClientError"
import {
  Test,
  type TestEvent,
  TestFailure,
  TestLoader,
  TestProperty,
  TestReport,
  TestResult,
  TestRpc,
  TestRunner,
  TestState
} from "effect/testing"
import { WorkerError, WorkerReceiveError, WorkerSpawnError } from "effect/workers/WorkerError"
import * as nodeAssert from "node:assert"
import wireFailuresRoot from "./fixtures/failures/wire-failures.ts"
import { failureOf } from "./support.ts"

const wireFailuresUrl = new URL("./fixtures/failures/wire-failures.ts", import.meta.url).href
const invalidChildUrl = new URL("./fixtures/loaders/invalid-child.ts", import.meta.url).href
const notRootUrl = new URL("./fixtures/loaders/not-root.ts", import.meta.url).href
const noDefaultUrl = new URL("./fixtures/loaders/no-default.ts", import.meta.url).href
const throwsOnLoadUrl = new URL("./fixtures/loaders/throws-on-load.ts", import.meta.url).href
const missingUrl = new URL("./fixtures/loaders/does-not-exist.ts", import.meta.url).href

const boundedInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))

const firstFailure = (cause: Cause.Cause<TestFailure.TestFailure> | undefined): TestFailure.TestFailure => {
  assert.isDefined(cause)
  const items = TestFailure.failures(cause!)
  assert.isAbove(items.length, 0)
  return items[0]
}

const makeSerializedClientLayer = (
  serializationLayer: Layer.Layer<RpcSerialization.RpcSerialization>,
  loaderLayer: Layer.Layer<TestLoader.Loader> = TestLoader.layerNative
): Layer.Layer<TestRpc.Client> => {
  const protocols = Layer.effectContext(
    Effect.gen(function*() {
      const serialization = yield* RpcSerialization.RpcSerialization
      const clientParser = serialization.makeUnsafe()
      const serverParser = serialization.makeUnsafe()
      const toServer = yield* Queue.unbounded<Uint8Array | string>()
      const toClient = yield* Queue.unbounded<Uint8Array | string>()
      const disconnects = yield* Queue.make<number>()

      const server = yield* RpcServer.Protocol.make((writeRequest) =>
        Effect.gen(function*() {
          yield* Effect.forever(
            Effect.flatMap(Queue.take(toServer), (frame) =>
              Effect.forEach(
                serverParser.decode(frame) as ReadonlyArray<RpcMessage.FromClientEncoded>,
                (message) => writeRequest(0, message),
                { discard: true }
              ))
          ).pipe(Effect.forkScoped)
          return {
            disconnects,
            send: (_clientId, response) => {
              const frame = serverParser.encode(response)
              return frame === undefined ? Effect.void : Effect.asVoid(Queue.offer(toClient, frame))
            },
            end: () => Effect.void,
            clientIds: Effect.succeed(new Set([0])),
            initialMessage: Effect.succeed(Option.none()),
            supportsAck: true,
            supportsTransferables: false,
            supportsSpanPropagation: false,
            supportsNotifications: true,
            codecFor: serialization.codecFor
          }
        })
      )

      const client = yield* RpcClient.Protocol.make((writeResponse) =>
        Effect.gen(function*() {
          let activeClientId = 0
          yield* Effect.forever(
            Effect.flatMap(Queue.take(toClient), (frame) =>
              Effect.forEach(
                clientParser.decode(frame) as ReadonlyArray<RpcMessage.FromServerEncoded>,
                (message) => writeResponse(activeClientId, message),
                { discard: true }
              ))
          ).pipe(Effect.forkScoped)
          return {
            send: (clientId, request) => {
              activeClientId = clientId
              const frame = clientParser.encode(request)
              return frame === undefined ? Effect.void : Effect.asVoid(Queue.offer(toServer, frame))
            },
            supportsAck: true,
            supportsTransferables: false,
            codecFor: serialization.codecFor
          }
        })
      )

      return yield* Layer.build(
        Layer.mergeAll(
          Layer.succeed(RpcServer.Protocol, server),
          Layer.succeed(RpcClient.Protocol, client)
        )
      )
    })
  ).pipe(Layer.provide(serializationLayer))

  const importer = TestLoader.layerImport.pipe(Layer.provide(loaderLayer))
  const server = TestRpc.layerServer.pipe(Layer.provide(importer))
  return TestRpc.layerClient.pipe(
    Layer.provideMerge(server),
    Layer.provide(protocols)
  )
}

class CustomTaggedError extends Data.TaggedError("CustomTaggedError")<{
  readonly entityId: string
  readonly status: number
  readonly message: string
}> {}

class CustomRedactable {
  readonly secret: string
  constructor(secret: string) {
    this.secret = secret
  }
  [Redactable.symbolRedactable]() {
    return `${this.secret.slice(0, 2)}***`
  }
}

class NumberRange implements Iterable<number> {
  readonly count: number
  constructor(count: number) {
    this.count = count
  }
  *[Symbol.iterator]() {
    for (let i = 0; i < this.count; i++) yield i
  }
}

export default Test.root("Failures")(function*() {
  // ---------------------------------------------------------------------------
  // Value snapshots
  // ---------------------------------------------------------------------------

  yield* Test.suite("toValue")(function*() {
    yield* Test.test("snapshots primitives, symbols, bigints, and functions")(function*() {
      assert.deepStrictEqual(TestFailure.toValue(null), { text: "null", type: "null" })
      assert.deepStrictEqual(TestFailure.toValue(undefined), { text: "undefined", type: "undefined" })
      assert.deepStrictEqual(TestFailure.toValue(true), { text: "true", type: "boolean" })
      assert.deepStrictEqual(TestFailure.toValue(42), { text: "42", type: "number" })
      assert.deepStrictEqual(TestFailure.toValue("hello"), { text: "\"hello\"", type: "string" })
      assert.deepStrictEqual(TestFailure.toValue(123n), { text: "123n", type: "bigint" })
      assert.deepStrictEqual(TestFailure.toValue(Symbol("tok")), { text: "Symbol(tok)", type: "symbol" })
      function namedFn() {}
      assert.deepStrictEqual(TestFailure.toValue(namedFn), { text: "[Function: namedFn]", type: "function" })
      assert.deepStrictEqual(TestFailure.toValue(() => {}), { text: "[Function]", type: "function" })
    })

    yield* Test.test("snapshots arrays, plain objects, Maps, Sets, Iterables, Dates, RegExps, Errors, and TypedArrays")(
      function*() {
        const arr = TestFailure.toValue([1, "two"])
        assert.strictEqual(arr.type, "Array")
        assert.strictEqual(arr.text, "[\n  1,\n  \"two\"\n]")
        assert.deepStrictEqual(arr.children, [
          { value: { text: "1", type: "number" } },
          { value: { text: "\"two\"", type: "string" } }
        ])

        const obj = TestFailure.toValue({ a: 1, b: true, "~internal": "hidden" })
        assert.strictEqual(obj.type, "Object")
        assert.deepStrictEqual(obj.children, [
          { label: "a", value: { text: "1", type: "number" } },
          { label: "b", value: { text: "true", type: "boolean" } }
        ])

        const emptyObj = TestFailure.toValue({})
        assert.strictEqual(emptyObj.type, "Object")
        assert.isUndefined(emptyObj.children)

        const map = TestFailure.toValue(new Map<unknown, unknown>([["k", 1], [2, "v"]]))
        assert.strictEqual(map.type, "Map")
        assert.deepStrictEqual(map.children, [
          { label: "\"k\"", value: { text: "1", type: "number" } },
          { label: "2", value: { text: "\"v\"", type: "string" } }
        ])

        const set = TestFailure.toValue(new Set(["a", "b"]))
        assert.strictEqual(set.type, "Set")
        assert.deepStrictEqual(set.children, [
          { value: { text: "\"a\"", type: "string" } },
          { value: { text: "\"b\"", type: "string" } }
        ])

        const iter = TestFailure.toValue(new NumberRange(3))
        assert.strictEqual(iter.type, "NumberRange")
        assert.deepStrictEqual(iter.children, [
          { value: { text: "0", type: "number" } },
          { value: { text: "1", type: "number" } },
          { value: { text: "2", type: "number" } }
        ])

        const date = new Date("2026-01-02T03:04:05.000Z")
        assert.deepStrictEqual(TestFailure.toValue(date), { text: "2026-01-02T03:04:05.000Z", type: "Date" })
        assert.deepStrictEqual(TestFailure.toValue(/abc/gi), { text: "/abc/gi", type: "RegExp" })
        assert.strictEqual(TestFailure.toValue(new TypeError("bad")).type, "TypeError")
        assert.strictEqual(TestFailure.toValue(new Uint8Array([1, 2, 3])).type, "Uint8Array")
      }
    )

    yield* Test.test("redacts Redacted and Redactable values immediately")(function*() {
      const secret = Redacted.make("super-secret-password")
      const direct = TestFailure.toValue(secret)
      assert.deepStrictEqual(direct, { text: "<redacted>", type: "Redacted" })
      assert.isFalse(direct.text.includes("super-secret-password"))

      const nested = TestFailure.toValue({ token: secret, custom: new CustomRedactable("my-api-key") })
      assert.isFalse(nested.text.includes("super-secret-password"))
      assert.isFalse(nested.text.includes("my-api-key"))
      assert.deepStrictEqual(nested.children, [
        { label: "token", value: { text: "<redacted>", type: "Redacted" } },
        { label: "custom", value: { text: "\"my***\"", type: "string" } }
      ])
    })

    yield* Test.test("handles circular references without throwing")(function*() {
      const obj: Record<string, unknown> = { name: "loop" }
      obj.self = obj
      const snap = TestFailure.toValue(obj)
      assert.strictEqual(snap.type, "Object")
      assert.include(snap.text, "[Circular]")
      assert.deepStrictEqual(snap.children, [
        { label: "name", value: { text: "\"loop\"", type: "string" } },
        { label: "self", value: { text: "[Circular]", type: "Circular" } }
      ])

      const arr: Array<unknown> = [1]
      arr.push(arr)
      const arrSnap = TestFailure.toValue(arr)
      assert.deepStrictEqual(arrSnap.children?.[1]?.value, { text: "[Circular]", type: "Circular" })
    })

    yield* Test.test("enforces text, depth, and entry truncation bounds with truncated: true")(function*() {
      const longString = "x".repeat(20_000)
      const textSnap = TestFailure.toValue(longString)
      assert.strictEqual(textSnap.text.length, 16_384)
      assert.strictEqual(textSnap.truncated, true)

      const wideArray = Array.from({ length: 100 }, (_, i) => i)
      const arraySnap = TestFailure.toValue(wideArray)
      assert.strictEqual(arraySnap.children?.length, 64)
      assert.strictEqual(arraySnap.truncated, true)

      const wideObj = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]))
      const objSnap = TestFailure.toValue(wideObj)
      assert.strictEqual(objSnap.children?.length, 64)
      assert.strictEqual(objSnap.truncated, true)

      const wideMap = new Map(Array.from({ length: 80 }, (_, i) => [i, i]))
      const mapSnap = TestFailure.toValue(wideMap)
      assert.strictEqual(mapSnap.children?.length, 64)
      assert.strictEqual(mapSnap.truncated, true)

      const wideSet = new Set(Array.from({ length: 80 }, (_, i) => i))
      const setSnap = TestFailure.toValue(wideSet)
      assert.strictEqual(setSnap.children?.length, 64)
      assert.strictEqual(setSnap.truncated, true)

      const deep = { d1: { d2: { d3: { d4: { d5: "leaf" } } } } }
      const deepSnap = TestFailure.toValue(deep)
      const level4 = deepSnap.children?.[0]?.value.children?.[0]?.value.children?.[0]?.value.children?.[0]?.value
      assert.isDefined(level4)
      assert.isUndefined(level4?.children)
      assert.strictEqual(level4?.truncated, true)
    })
  })

  // ---------------------------------------------------------------------------
  // Foreign assertion errors
  // ---------------------------------------------------------------------------

  yield* Test.suite("foreign assertion errors")(function*() {
    yield* Test.test("classifies node:assert failures with expected, actual, assertion, location, and stack")(
      function*() {
        const report = yield* Test.run(
          Test.suite("node-assert")([
            Test.fn("strictEqual")(() => {
              nodeAssert.strictEqual(1, 2)
            }),
            Test.fn("strictEqual-undefined")(() => {
              nodeAssert.strictEqual(1 as unknown, undefined)
            }),
            Test.fn("deepStrictEqual")(() => {
              nodeAssert.deepStrictEqual({ a: 1 }, { a: 2 })
            }),
            Test.fn("ok")(() => {
              nodeAssert.ok(false, "expected truthy")
            }),
            Test.fn("fail")(() => {
              nodeAssert.fail("forced node fail")
            })
          ])
        )

        const strictEq = firstFailure(failureOf(TestReport.test(report, ["node-assert", "strictEqual"])?.result).cause)
        assert.strictEqual(strictEq._tag, "AssertionFailed")
        if (strictEq._tag === "AssertionFailed") {
          assert.strictEqual(strictEq.assertion, "strictEqual")
          assert.deepStrictEqual(strictEq.actual, { text: "1", type: "number" })
          assert.deepStrictEqual(strictEq.expected, { text: "2", type: "number" })
          assert.isDefined(strictEq.location)
          assert.include(strictEq.location!.file, "Failures.etest.ts")
          assert.isDefined(strictEq.stack)
        }

        const strictEqUndef = firstFailure(
          failureOf(TestReport.test(report, ["node-assert", "strictEqual-undefined"])?.result).cause
        )
        assert.strictEqual(strictEqUndef._tag, "AssertionFailed")
        if (strictEqUndef._tag === "AssertionFailed") {
          assert.deepStrictEqual(strictEqUndef.actual, { text: "1", type: "number" })
          assert.deepStrictEqual(strictEqUndef.expected, { text: "undefined", type: "undefined" })
        }

        const deepEq = firstFailure(
          failureOf(TestReport.test(report, ["node-assert", "deepStrictEqual"])?.result).cause
        )
        assert.strictEqual(deepEq._tag, "AssertionFailed")
        if (deepEq._tag === "AssertionFailed") {
          assert.strictEqual(deepEq.assertion, "deepStrictEqual")
          assert.strictEqual(deepEq.actual?.text, "{\"a\":1}")
          assert.strictEqual(deepEq.expected?.text, "{\"a\":2}")
        }

        const okFail = firstFailure(failureOf(TestReport.test(report, ["node-assert", "ok"])?.result).cause)
        assert.strictEqual(okFail._tag, "AssertionFailed")
        if (okFail._tag === "AssertionFailed") {
          assert.strictEqual(okFail.message, "expected truthy")
          assert.deepStrictEqual(okFail.actual, { text: "false", type: "boolean" })
          assert.deepStrictEqual(okFail.expected, { text: "true", type: "boolean" })
        }

        const forced = firstFailure(failureOf(TestReport.test(report, ["node-assert", "fail"])?.result).cause)
        assert.strictEqual(forced._tag, "AssertionFailed")
        if (forced._tag === "AssertionFailed") {
          assert.strictEqual(forced.message, "forced node fail")
          assert.isUndefined(forced.expected)
          assert.isUndefined(forced.actual)
        }
      }
    )

    yield* Test.test("classifies assert failures, respecting showDiff: false and undefined expected/actual")(
      function*() {
        const report = yield* Test.run(
          Test.suite("assert")([
            Test.fn("strictEqual")(() => {
              assert.strictEqual(1, 2)
            }),
            Test.fn("strictEqual-undefined")(() => {
              assert.strictEqual(1 as unknown, undefined)
            }),
            Test.fn("deepStrictEqual")(() => {
              assert.deepStrictEqual({ a: 1 }, { a: 2 })
            }),
            Test.fn("include")(() => {
              assert.include("abc", "z")
            }),
            Test.fn("isTrue")(() => {
              assert.isTrue(false)
            }),
            Test.fn("fail")(() => {
              assert.fail("forced assert fail")
            })
          ])
        )

        const strictEq = firstFailure(failureOf(TestReport.test(report, ["assert", "strictEqual"])?.result).cause)
        assert.strictEqual(strictEq._tag, "AssertionFailed")
        if (strictEq._tag === "AssertionFailed") {
          assert.strictEqual(strictEq.assertion, "strictEqual")
          assert.deepStrictEqual(strictEq.actual, { text: "1", type: "number" })
          assert.deepStrictEqual(strictEq.expected, { text: "2", type: "number" })
          assert.include(strictEq.location?.file ?? "", "Failures.etest.ts")
        }

        const strictEqUndef = firstFailure(
          failureOf(TestReport.test(report, ["assert", "strictEqual-undefined"])?.result).cause
        )
        assert.strictEqual(strictEqUndef._tag, "AssertionFailed")
        if (strictEqUndef._tag === "AssertionFailed") {
          assert.deepStrictEqual(strictEqUndef.actual, { text: "1", type: "number" })
          assert.deepStrictEqual(strictEqUndef.expected, { text: "undefined", type: "undefined" })
        }

        const deepEq = firstFailure(failureOf(TestReport.test(report, ["assert", "deepStrictEqual"])?.result).cause)
        assert.strictEqual(deepEq._tag, "AssertionFailed")
        if (deepEq._tag === "AssertionFailed") {
          assert.strictEqual(deepEq.assertion, "deepStrictEqual")
          assert.strictEqual(deepEq.actual?.text, "{\"a\":1}")
          assert.strictEqual(deepEq.expected?.text, "{\"a\":2}")
        }

        const inc = firstFailure(failureOf(TestReport.test(report, ["assert", "include"])?.result).cause)
        assert.strictEqual(inc._tag, "AssertionFailed")
        if (inc._tag === "AssertionFailed") {
          assert.isUndefined(inc.assertion)
          assert.deepStrictEqual(inc.actual, { text: "\"abc\"", type: "string" })
          assert.isUndefined(inc.expected)
        }

        const isTrueFail = firstFailure(failureOf(TestReport.test(report, ["assert", "isTrue"])?.result).cause)
        assert.strictEqual(isTrueFail._tag, "AssertionFailed")
        if (isTrueFail._tag === "AssertionFailed") {
          assert.deepStrictEqual(isTrueFail.actual, { text: "false", type: "boolean" })
          assert.deepStrictEqual(isTrueFail.expected, { text: "true", type: "boolean" })
        }

        const forced = firstFailure(failureOf(TestReport.test(report, ["assert", "fail"])?.result).cause)
        assert.strictEqual(forced._tag, "AssertionFailed")
        if (forced._tag === "AssertionFailed") {
          assert.strictEqual(forced.message, "forced assert fail")
          assert.isUndefined(forced.expected)
          assert.isUndefined(forced.actual)
        }
      }
    )
  })

  // ---------------------------------------------------------------------------
  // PropertyFailed
  // ---------------------------------------------------------------------------

  yield* Test.suite("PropertyFailed")(function*() {
    yield* Test.test(
      "captures Falsified for ReturnedFalse, thrown AssertionError, and Effect.fail with call-site location"
    )(
      function*() {
        const report = yield* Test.run(
          Test.suite("props")([
            Test.prop({ label: "returns-false", seed: 1, runs: 50 })([boundedInt], ([n]) => n < 5),
            Test.prop({ label: "throws-assertion", seed: 1, runs: 50 })([boundedInt], ([n]) => {
              assert.isBelow(n, 5)
            }),
            Test.prop({ label: "effect-fail", seed: 1, runs: 50 })(
              [boundedInt],
              ([n]) => n < 5 ? Effect.void : Effect.fail("too high")
            )
          ])
        )

        const retFalse = firstFailure(failureOf(TestReport.test(report, ["props", "returns-false"])?.result).cause)
        assert.strictEqual(retFalse._tag, "PropertyFailed")
        if (retFalse._tag === "PropertyFailed") {
          assert.strictEqual(retFalse.result._tag, "Falsified")
          assert.include(retFalse.location?.file ?? "", "Failures.etest.ts")
          if (retFalse.result._tag === "Falsified") {
            assert.strictEqual(retFalse.result.shrunkInput.text, "[5]")
            assert.isUndefined(retFalse.result.cause)
          }
        }

        const throwsAssert = firstFailure(
          failureOf(TestReport.test(report, ["props", "throws-assertion"])?.result).cause
        )
        assert.strictEqual(throwsAssert._tag, "PropertyFailed")
        if (throwsAssert._tag === "PropertyFailed" && throwsAssert.result._tag === "Falsified") {
          assert.isDefined(throwsAssert.result.cause)
          const inner = firstFailure(throwsAssert.result.cause)
          assert.strictEqual(inner._tag, "AssertionFailed")
        }

        const effectFail = firstFailure(failureOf(TestReport.test(report, ["props", "effect-fail"])?.result).cause)
        assert.strictEqual(effectFail._tag, "PropertyFailed")
        if (effectFail._tag === "PropertyFailed" && effectFail.result._tag === "Falsified") {
          assert.isDefined(effectFail.result.cause)
          assert.isTrue(Cause.hasFails(effectFail.result.cause!))
          const inner = firstFailure(effectFail.result.cause)
          assert.strictEqual(inner._tag, "UnexpectedError")
          if (inner._tag === "UnexpectedError") {
            assert.strictEqual(inner.message, "too high")
          }
        }
      }
    )

    yield* Test.test("captures Exhausted with UnsupportedPattern diagnostics and ReplayMismatch")(function*() {
      const unsupportedSchema = Schema.Struct({
        token: Schema.String.check(Schema.isPattern(/(?=a)b/))
      })

      const firstError = yield* Effect.flip(
        TestProperty.check([boundedInt], ([n]) => n < 5, { seed: 1, runs: 50 })
      )
      assert.strictEqual(firstError.result._tag, "Falsified")
      const replay = firstError.result._tag === "Falsified" ? firstError.result.replay : ""

      const report = yield* Test.run(
        Test.suite("outcomes")([
          Test.prop({ label: "exhausted", seed: 1, runs: 5 })([unsupportedSchema], () => true, { seed: 1 }),
          Test.test("replay-mismatch")(function*() {
            yield* TestProperty.check([boundedInt], () => true, { replay })
          })
        ])
      )

      const exhausted = firstFailure(failureOf(TestReport.test(report, ["outcomes", "exhausted"])?.result).cause)
      assert.strictEqual(exhausted._tag, "PropertyFailed")
      if (exhausted._tag === "PropertyFailed") {
        assert.strictEqual(exhausted.result._tag, "Exhausted")
        if (exhausted.result._tag === "Exhausted") {
          assert.strictEqual(exhausted.result.seed, 1)
          assert.isAbove(exhausted.result.discards, 0)
          assert.deepStrictEqual(exhausted.result.diagnostics, [
            { _tag: "UnsupportedPattern", path: ["token"], source: "(?=a)b", flags: "" }
          ])
        }
      }

      const mismatch = firstFailure(failureOf(TestReport.test(report, ["outcomes", "replay-mismatch"])?.result).cause)
      assert.strictEqual(mismatch._tag, "PropertyFailed")
      if (mismatch._tag === "PropertyFailed") {
        assert.deepStrictEqual(mismatch.result, { _tag: "ReplayMismatch", reason: "PropertyPassed" })
        assert.include(mismatch.location?.file ?? "", "Failures.etest.ts")
      }
    })
  })

  // ---------------------------------------------------------------------------
  // InvalidSpec (all 3 rules, including across worker Importer)
  // ---------------------------------------------------------------------------

  yield* Test.suite("InvalidSpec")(function*() {
    yield* Test.test("SuiteChild in a dynamic maker and DynamicResult with call-site location")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([
          Test.suite("bad-child")([
            Test.dynamic(Effect.sync(() => Test.suite("inner")([Effect.void as unknown as Test.Spec<never>])))
          ]),
          Test.suite("bad-dynamic")([
            Test.dynamic(Effect.succeed(Test.dynamic(Effect.succeed(Test.test("t")(Effect.void)))))
          ])
        ])
      )

      const childFail = firstFailure(TestReport.suite(report, ["root", "bad-child"])?.failure)
      assert.strictEqual(childFail._tag, "InvalidSpec")
      if (childFail._tag === "InvalidSpec") {
        assert.strictEqual(childFail.rule, "SuiteChild")
        assert.include(childFail.location?.file ?? "", "Failures.etest.ts")
      }

      const dynFail = firstFailure(TestReport.suite(report, ["root", "bad-dynamic"])?.failure)
      assert.strictEqual(dynFail._tag, "InvalidSpec")
      if (dynFail._tag === "InvalidSpec") {
        assert.strictEqual(dynFail.rule, "DynamicResult")
        assert.strictEqual(dynFail.given, "a Dynamic")
        assert.include(dynFail.location?.file ?? "", "Failures.etest.ts")
      }
    })

    yield* Test.test({
      label: "DefaultExport and SuiteChild preserve InvalidSpec across worker Importer into LoadFailed",
      layer: TestRpc.layerWorkersInProcess
    })(function*() {
      const summary = yield* TestRunner.run([
        { id: notRootUrl },
        { id: noDefaultUrl },
        { id: invalidChildUrl },
        { id: throwsOnLoadUrl },
        { id: missingUrl }
      ])

      assert.strictEqual(summary.failed, 5)
      const byId = new Map(summary.failures.map((f) => [f.file.id, firstFailure(f.file.failure)]))

      const notRoot = byId.get(notRootUrl)
      assert.strictEqual(notRoot?._tag, "LoadFailed")
      if (notRoot?._tag === "LoadFailed") {
        assert.strictEqual(notRoot.specifier, notRootUrl)
        assert.strictEqual(notRoot.cause._tag, "InvalidSpec")
        if (notRoot.cause._tag === "InvalidSpec") {
          assert.strictEqual(notRoot.cause.rule, "DefaultExport")
          assert.strictEqual(notRoot.cause.given, "a Suite")
        }
      }

      const noDefault = byId.get(noDefaultUrl)
      assert.strictEqual(noDefault?._tag, "LoadFailed")
      if (noDefault?._tag === "LoadFailed") {
        assert.strictEqual(noDefault.cause._tag, "InvalidSpec")
        if (noDefault.cause._tag === "InvalidSpec") {
          assert.strictEqual(noDefault.cause.rule, "DefaultExport")
          assert.strictEqual(noDefault.cause.given, "undefined")
        }
      }

      const invalidChild = byId.get(invalidChildUrl)
      assert.strictEqual(invalidChild?._tag, "LoadFailed")
      if (invalidChild?._tag === "LoadFailed") {
        assert.strictEqual(invalidChild.cause._tag, "InvalidSpec")
        if (invalidChild.cause._tag === "InvalidSpec") {
          assert.strictEqual(invalidChild.cause.rule, "SuiteChild")
        }
      }

      const throwsLoad = byId.get(throwsOnLoadUrl)
      assert.strictEqual(throwsLoad?._tag, "LoadFailed")
      if (throwsLoad?._tag === "LoadFailed") {
        assert.strictEqual(throwsLoad.cause._tag, "UnexpectedError")
        if (throwsLoad.cause._tag === "UnexpectedError") {
          assert.strictEqual(throwsLoad.cause.message, "boom while importing")
        }
      }

      const missing = byId.get(missingUrl)
      assert.strictEqual(missing?._tag, "LoadFailed")
    })
  })

  // ---------------------------------------------------------------------------
  // TimedOut (all 4 phases), FailingTestPassed, NoTestsFound, Incomplete, WorkerFailed
  // ---------------------------------------------------------------------------

  yield* Test.suite("runner and lifecycle failure variants")(function*() {
    yield* Test.test("TimedOut reports setup, test, cleanup, and file phases")(function*() {
      const gate = yield* Deferred.make<void>()
      const report = yield* Test.run(
        Test.suite("timeouts")([
          Test.suite({ label: "setup-timeout", timeout: "20 millis" })([
            Test.beforeAll(Effect.never),
            Test.test("t")(Effect.void)
          ]),
          Test.test({ label: "test-timeout", timeout: "20 millis" })(Effect.never),
          Test.suite({ label: "cleanup-timeout", timeout: "20 millis" })([
            Test.afterAll(Deferred.await(gate)),
            Test.test("t")(Effect.void)
          ])
        ])
      )
      yield* Deferred.succeed(gate, undefined)

      const setupFail = firstFailure(
        failureOf(TestReport.test(report, ["timeouts", "setup-timeout", "t"])?.result).cause
      )
      assert.strictEqual(setupFail._tag, "TimedOut")
      if (setupFail._tag === "TimedOut") {
        assert.strictEqual(setupFail.phase, "setup")
        assert.isTrue(Duration.equals(setupFail.timeout, Duration.millis(20)))
      }

      const testFail = firstFailure(failureOf(TestReport.test(report, ["timeouts", "test-timeout"])?.result).cause)
      assert.strictEqual(testFail._tag, "TimedOut")
      if (testFail._tag === "TimedOut") {
        assert.strictEqual(testFail.phase, "test")
        assert.isTrue(Duration.equals(testFail.timeout, Duration.millis(20)))
      }

      const cleanupFail = firstFailure(TestReport.suite(report, ["timeouts", "cleanup-timeout"])?.failure)
      assert.strictEqual(cleanupFail._tag, "TimedOut")
      if (cleanupFail._tag === "TimedOut") {
        assert.strictEqual(cleanupFail.phase, "cleanup")
        assert.isTrue(Duration.equals(cleanupFail.timeout, Duration.millis(20)))
      }

      const hangingWorker = Layer.succeed(
        TestRunner.Workers,
        TestRunner.Workers.of({
          capacity: 1,
          spawn: () =>
            Effect.succeed(TestRpc.Client.of({
              codecFor: RpcSerialization.json.codecFor,
              Run: () =>
                Stream.fromIterable<TestEvent.PartialEvent>([
                  { _tag: "SuiteStarted", id: "", labels: ["slow"], timestamp: 1 },
                  { _tag: "TestStarted", id: "0", labels: ["slow", "hangs"], annotations: {}, timestamp: 2 }
                ]).pipe(Stream.concat(Stream.never))
            }))
        })
      )

      const runnerSummary = yield* TestRunner.run([{ id: "slow.ts", timeout: "25 millis" }]).pipe(
        Effect.provide(hangingWorker)
      )
      assert.strictEqual(runnerSummary.failed, 2)
      const testF = runnerSummary.failures.find((f) => f._tag === "Test")
      const fileF = runnerSummary.failures.find((f) => f._tag === "File")
      assert.isDefined(testF)
      assert.isDefined(fileF)
      if (testF?._tag === "Test" && testF.test.result?._tag === "Failed") {
        assert.deepStrictEqual(firstFailure(testF.test.result.cause), TestFailure.Incomplete.make({}))
      }
      if (fileF?._tag === "File") {
        const ff = firstFailure(fileF.file.failure)
        assert.strictEqual(ff._tag, "TimedOut")
        if (ff._tag === "TimedOut") {
          assert.strictEqual(ff.phase, "file")
          assert.isTrue(Duration.equals(ff.timeout, Duration.millis(25)))
        }
      }
    })

    yield* Test.test(
      "produces FailingTestPassed, NoTestsFound, and WorkerFailed (both WorkerError and RpcClientError)"
    )(
      function*() {
        const passing = yield* Test.run(Test.test({ label: "t", failing: true })(Effect.void))
        assert.deepStrictEqual(
          firstFailure(failureOf(TestReport.test(passing, ["t"])?.result).cause),
          TestFailure.FailingTestPassed.make({})
        )

        const empty = yield* Test.run(Test.suite("empty")([]))
        assert.deepStrictEqual(
          firstFailure(TestReport.suite(empty, "")?.failure),
          TestFailure.NoTestsFound.make({})
        )

        const spawnFailure = TestFailure.fromUnknown(
          new WorkerError({ reason: new WorkerSpawnError({ message: "spawn failed", cause: new Error("enoent") }) })
        )
        assert.strictEqual(spawnFailure._tag, "WorkerFailed")
        if (spawnFailure._tag === "WorkerFailed") {
          assert.strictEqual(spawnFailure.message, "spawn failed")
          assert.strictEqual(spawnFailure.cause?._tag, "UnexpectedError")
          if (spawnFailure.cause?._tag === "UnexpectedError") {
            assert.strictEqual(spawnFailure.cause.message, "enoent")
          }
        }

        const rpcFailure = TestFailure.fromUnknown(
          new RpcClientError({ reason: new WorkerReceiveError({ message: "channel closed" }) })
        )
        assert.strictEqual(rpcFailure._tag, "WorkerFailed")
        if (rpcFailure._tag === "WorkerFailed") {
          assert.include(rpcFailure.message, "channel closed")
        }
      }
    )
  })

  // ---------------------------------------------------------------------------
  // UnexpectedError & Effect.fn stack trace fallback
  // ---------------------------------------------------------------------------

  yield* Test.suite("UnexpectedError")(function*() {
    yield* Test.test(
      "captures plain Error, nested cause chain, circular cause, TaggedError fields, and non-Error values"
    )(
      function*() {
        const plain = TestFailure.fromUnknown(new TypeError("bad arg"))
        assert.strictEqual(plain._tag, "UnexpectedError")
        if (plain._tag === "UnexpectedError") {
          assert.strictEqual(plain.name, "TypeError")
          assert.strictEqual(plain.message, "bad arg")
          assert.isUndefined(plain.value)
          assert.include(plain.location?.file ?? "", "Failures.etest.ts")
          assert.isDefined(plain.stack)
        }

        const inner = new Error("root cause")
        const outer = new Error("wrapper", { cause: inner })
        const chained = TestFailure.fromUnknown(outer)
        assert.strictEqual(chained._tag, "UnexpectedError")
        if (chained._tag === "UnexpectedError") {
          assert.strictEqual(chained.message, "wrapper")
          assert.strictEqual(chained.cause?._tag, "UnexpectedError")
          if (chained.cause?._tag === "UnexpectedError") {
            assert.strictEqual(chained.cause.message, "root cause")
          }
        }

        const cycleA = new Error("cycle A") as Error & { cause?: unknown }
        const cycleB = new Error("cycle B") as Error & { cause?: unknown }
        cycleA.cause = cycleB
        cycleB.cause = cycleA
        const cyclic = TestFailure.fromUnknown(cycleA)
        assert.strictEqual(cyclic._tag, "UnexpectedError")
        if (cyclic._tag === "UnexpectedError") {
          assert.strictEqual(cyclic.message, "cycle A")
          assert.strictEqual(cyclic.cause?._tag, "UnexpectedError")
          if (cyclic.cause?._tag === "UnexpectedError") {
            assert.strictEqual(cyclic.cause.message, "cycle B")
            assert.isUndefined(cyclic.cause.cause)
          }
        }

        const tagged = TestFailure.fromUnknown(
          new CustomTaggedError({ entityId: "u_1", status: 404, message: "not found" })
        )
        assert.strictEqual(tagged._tag, "UnexpectedError")
        if (tagged._tag === "UnexpectedError") {
          assert.strictEqual(tagged.name, "CustomTaggedError")
          assert.strictEqual(tagged.message, "not found")
          assert.strictEqual(tagged.value?.type, "CustomTaggedError")
          const labels = tagged.value?.children?.map((c) => c.label)
          assert.include(labels ?? [], "entityId")
          assert.include(labels ?? [], "status")
        }

        const strVal = TestFailure.fromUnknown("plain string")
        assert.strictEqual(strVal._tag, "UnexpectedError")
        if (strVal._tag === "UnexpectedError") {
          assert.strictEqual(strVal.message, "plain string")
          assert.isUndefined(strVal.name)
          assert.deepStrictEqual(strVal.value, { text: "\"plain string\"", type: "string" })
        }

        const objVal = TestFailure.fromUnknown({ _tag: "PlainTag", count: 3 })
        assert.strictEqual(objVal._tag, "UnexpectedError")
        if (objVal._tag === "UnexpectedError") {
          assert.strictEqual(objVal.name, "PlainTag")
          assert.strictEqual(objVal.value?.type, "PlainTag")
        }

        const numVal = TestFailure.fromUnknown(404)
        assert.strictEqual(numVal._tag, "UnexpectedError")
        if (numVal._tag === "UnexpectedError") {
          assert.strictEqual(numVal.message, "404")
          assert.deepStrictEqual(numVal.value, { text: "404", type: "number" })
        }
      }
    )

    yield* Test.test("fills missing location and stack on non-Error failures from Effect.fn Cause.StackTrace")(
      function*() {
        const tracedHelper = Effect.fn("tracedHelper")(function*() {
          return yield* Effect.fail("traced non-error")
        })

        const report = yield* Test.run(Test.test("traced")(tracedHelper()))
        const item = firstFailure(failureOf(TestReport.test(report, ["traced"])?.result).cause)
        assert.strictEqual(item._tag, "UnexpectedError")
        if (item._tag === "UnexpectedError") {
          assert.strictEqual(item.message, "traced non-error")
          assert.isDefined(item.location)
          assert.include(item.location!.file, "Failures.etest.ts")
          assert.isDefined(item.stack)
        }
      }
    )
  })

  // ---------------------------------------------------------------------------
  // 1-based UTF-16 Location columns (including surrogate-pair characters)
  // ---------------------------------------------------------------------------

  yield* Test.suite("Location")(function*() {
    yield* Test.test("reports 1-based line and 1-based UTF-16 code unit column across surrogate pairs")(function*() {
      const makeErrorWithEmoji = () => {
        // Each comment differs in UTF-16 code units: "aa" = 2, "😀" = 2 (surrogate pair), "a" = 1
        // prettier-ignore
        const a = /*aa*/ new Error("two-ascii")
        // prettier-ignore
        const b = /*😀*/ new Error("surrogate-pair")
        // prettier-ignore
        const c = /*a*/ new Error("one-ascii")
        return { a, b, c }
      }
      const { a, b, c } = makeErrorWithEmoji()
      const fa = TestFailure.fromUnknown(a)
      const fb = TestFailure.fromUnknown(b)
      const fc = TestFailure.fromUnknown(c)
      assert.strictEqual(fa._tag, "UnexpectedError")
      assert.strictEqual(fb._tag, "UnexpectedError")
      assert.strictEqual(fc._tag, "UnexpectedError")
      if (fa._tag === "UnexpectedError" && fb._tag === "UnexpectedError" && fc._tag === "UnexpectedError") {
        assert.isDefined(fa.location)
        assert.isDefined(fb.location)
        assert.isDefined(fc.location)
        assert.include(fa.location!.file, "Failures.etest.ts")
        assert.isAbove(fa.location!.line, 0)
        assert.strictEqual(fb.location!.line - fa.location!.line, 2)
        assert.strictEqual(fc.location!.line - fb.location!.line, 2)
        assert.strictEqual(fb.location!.column, fa.location!.column)
        assert.strictEqual(fb.location!.column - fc.location!.column, 1)
      }
    })
  })

  // ---------------------------------------------------------------------------
  // Guards, failures(), and message()
  // ---------------------------------------------------------------------------

  yield* Test.suite("isTestFailure, failures, and message")(function*() {
    const allSamples: ReadonlyArray<readonly [TestFailure.TestFailure, string]> = [
      [TestFailure.AssertionFailed.make({ message: "1 !== 2" }), "1 !== 2"],
      [
        TestFailure.PropertyFailed.make({
          result: TestFailure.Falsified.make({
            shrunkInput: TestFailure.toValue([5]),
            initialInput: TestFailure.toValue([42]),
            runs: 3,
            discards: 0,
            shrinks: 2,
            replay: "r1"
          })
        }),
        "Property falsified after 3 run(s) and 2 shrink(s) (shrunk input: [5], replay: r1)"
      ],
      [
        TestFailure.PropertyFailed.make({
          result: TestFailure.Exhausted.make({
            runs: 0,
            discards: 100,
            seed: 7,
            diagnostics: []
          })
        }),
        "Property exhausted after 0 run(s) and 100 discard(s) (seed: 7)"
      ],
      [
        TestFailure.PropertyFailed.make({
          result: TestFailure.ReplayMismatch.make({ reason: "PropertyPassed" })
        }),
        "Property replay mismatch: PropertyPassed"
      ],
      [
        TestFailure.TimedOut.make({ timeout: Duration.millis(25), phase: "test" }),
        "Timeout of 25ms exceeded"
      ],
      [
        TestFailure.TimedOut.make({ timeout: Duration.millis(25), phase: "setup" }),
        "Timeout of 25ms exceeded in setup"
      ],
      [TestFailure.FailingTestPassed.make({}), "Expected the test to fail, but it passed"],
      [
        TestFailure.InvalidSpec.make({ rule: "SuiteChild", given: "42" }),
        "A suite holds specs and hooks only, received 42"
      ],
      [
        TestFailure.InvalidSpec.make({ rule: "DynamicResult", given: "a Dynamic" }),
        "Test.dynamic must make a suite or a test, received a Dynamic"
      ],
      [
        TestFailure.InvalidSpec.make({ rule: "DefaultExport", given: "undefined" }),
        "The default export of a test file must be made by Test.root, received undefined"
      ],
      [TestFailure.NoTestsFound.make({}), "No tests found"],
      [
        TestFailure.LoadFailed.make({
          specifier: "bad.ts",
          cause: TestFailure.InvalidSpec.make({ rule: "DefaultExport", given: "42" })
        }),
        "Could not load bad.ts: The default export of a test file must be made by Test.root, received 42"
      ],
      [TestFailure.Incomplete.make({}), "Test did not finish before its file ended"],
      [TestFailure.WorkerFailed.make({ message: "worker exited" }), "worker exited"],
      [TestFailure.UnexpectedError.make({ message: "boom" }), "boom"]
    ]

    yield* Test.test("isTestFailure accepts every TestFailure variant and rejects Errors and malformed values")(
      function*() {
        for (const [sample] of allSamples) {
          assert.isTrue(TestFailure.isTestFailure(sample))
        }
        const collidingError = Object.assign(new Error("fake"), { _tag: "NoTestsFound" })
        assert.isFalse(TestFailure.isTestFailure(collidingError))
        assert.isFalse(TestFailure.isTestFailure({ _tag: "AssertionFailed" }))
        assert.isFalse(TestFailure.isTestFailure("not a failure"))
        assert.isFalse(TestFailure.isTestFailure(null))
      }
    )

    yield* Test.test("message formats every TestFailure variant")(function*() {
      for (const [sample, expected] of allSamples) {
        assert.strictEqual(TestFailure.message(sample), expected)
      }
    })

    yield* Test.test("failures extracts from both Fail and Die reasons and skips Interrupt reasons")(function*() {
      const f1 = TestFailure.AssertionFailed.make({ message: "a" })
      const f2 = TestFailure.UnexpectedError.make({ message: "b" })
      const combined = Cause.fromReasons([
        Cause.makeFailReason(f1),
        Cause.makeInterruptReason(1),
        Cause.makeDieReason(f2)
      ])
      assert.deepStrictEqual(TestFailure.failures(combined), [f1, f2])
      assert.deepStrictEqual(TestFailure.failures(Cause.interrupt(1)), [])
    })
  })

  // ---------------------------------------------------------------------------
  // Wire round-trips: JSON, SchemaBinary, structuredClone, and end-to-end RPC
  // ---------------------------------------------------------------------------

  yield* Test.suite("wire round-trips")(function*() {
    const richFailures: ReadonlyArray<TestFailure.TestFailure> = [
      TestFailure.AssertionFailed.make({
        message: "expected 1 to equal 2",
        assertion: "strictEqual",
        expected: TestFailure.toValue(2),
        actual: TestFailure.toValue(1),
        location: { file: "/repo/test.ts", line: 10, column: 5 },
        stack: "Error: expected 1 to equal 2\n    at /repo/test.ts:10:5",
        cause: TestFailure.UnexpectedError.make({ message: "inner" })
      }),
      TestFailure.PropertyFailed.make({
        result: TestFailure.Falsified.make({
          shrunkInput: TestFailure.toValue([5]),
          initialInput: TestFailure.toValue([99]),
          runs: 4,
          discards: 1,
          shrinks: 3,
          replay: "seed:1",
          cause: Cause.die(TestFailure.AssertionFailed.make({ message: "too big" }))
        }),
        location: { file: "/repo/prop.ts", line: 3, column: 1 }
      }),
      TestFailure.PropertyFailed.make({
        result: TestFailure.Exhausted.make({
          runs: 0,
          discards: 50,
          seed: 42,
          diagnostics: [{ _tag: "UnsupportedPattern", path: [0, "x"], source: "(?=a)b", flags: "" }]
        })
      }),
      TestFailure.PropertyFailed.make({
        result: TestFailure.ReplayMismatch.make({ reason: "ShrinkPassed" })
      }),
      TestFailure.TimedOut.make({ timeout: Duration.millis(150), phase: "cleanup" }),
      TestFailure.FailingTestPassed.make({}),
      TestFailure.InvalidSpec.make({
        rule: "SuiteChild",
        given: "42",
        location: { file: "/a.ts", line: 1, column: 1 }
      }),
      TestFailure.NoTestsFound.make({}),
      TestFailure.LoadFailed.make({
        specifier: "file:///a.ts",
        cause: TestFailure.InvalidSpec.make({ rule: "DefaultExport", given: "a Suite" })
      }),
      TestFailure.Incomplete.make({}),
      TestFailure.WorkerFailed.make({
        message: "worker crashed",
        cause: TestFailure.UnexpectedError.make({ message: "oom" })
      }),
      TestFailure.UnexpectedError.make({
        message: "boom",
        name: "DomainError",
        value: TestFailure.toValue({ code: 500 }),
        location: { file: "/repo/app.ts", line: 99, column: 12 },
        stack: "DomainError: boom\n    at /repo/app.ts:99:12",
        cause: TestFailure.UnexpectedError.make({ message: "root" })
      })
    ]

    const normalizeFailure = (failure: TestFailure.TestFailure): TestFailure.TestFailure =>
      failure._tag === "TimedOut"
        ? { ...failure, timeout: Duration.millis(Duration.toMillis(failure.timeout)) }
        : failure

    yield* Test.test("all 10 TestFailure variants round-trip through JSON, SchemaBinary, and structuredClone")(
      function*() {
        const jsonCodec = RpcSerialization.json.codecFor(TestResult.FailureCause)
        const binSerialization = yield* RpcSerialization.RpcSerialization.pipe(
          Effect.provide(RpcSerialization.layerSchemaBinary())
        )
        const binCodec = binSerialization.codecFor(TestResult.FailureCause)

        for (const failure of richFailures) {
          const cause = Cause.fail(failure)

          const jsonEncoded = yield* Schema.encodeEffect(jsonCodec)(cause)
          const jsonDecoded = yield* Schema.decodeUnknownEffect(jsonCodec)(JSON.parse(JSON.stringify(jsonEncoded)))
          assert.deepStrictEqual(TestFailure.failures(jsonDecoded).map(normalizeFailure), [normalizeFailure(failure)])

          const binEncoded = yield* Schema.encodeEffect(binCodec)(cause)
          const binDecoded = yield* Schema.decodeUnknownEffect(binCodec)(binEncoded)
          const binItems = TestFailure.failures(binDecoded)
          if (failure._tag === "TimedOut" && binItems[0]?._tag === "TimedOut") {
            assert.isTrue(Duration.equals(binItems[0].timeout, failure.timeout))
          }
          assert.deepStrictEqual(binItems.map(normalizeFailure), [normalizeFailure(failure)])

          const clonedEncoded = structuredClone(jsonEncoded)
          const clonedDecoded = yield* Schema.decodeUnknownEffect(jsonCodec)(clonedEncoded)
          assert.deepStrictEqual(TestFailure.failures(clonedDecoded).map(normalizeFailure), [normalizeFailure(failure)])
        }
      }
    )

    const extractById = (events: ReadonlyArray<TestEvent.Event<unknown>>) =>
      Object.fromEntries(
        events.flatMap((event) =>
          event._tag === "TestEnded" && event.result._tag === "Failed"
            ? [[event.id, TestFailure.failures(event.result.cause).map(normalizeFailure)]]
            : []
        )
      )

    const transports = [
      ["JSON (NDJSON)", RpcSerialization.layerNdjson],
      ["SchemaBinary", RpcSerialization.layerSchemaBinary()]
    ] as const

    for (const [name, serializationLayer] of transports) {
      yield* Test.test({
        label: `in-process Test.run and ${name} RPC worker produce identical TestFailure data`,
        layer: makeSerializedClientLayer(serializationLayer)
      })(function*() {
        const inProcess = yield* Test.run(wireFailuresRoot)
        const client = yield* TestRpc.Client
        const remote = yield* Stream.runCollect(
          client.Run({ module: TestLoader.Native.make({ url: wireFailuresUrl }) })
        )

        assert.deepStrictEqual(extractById(remote), extractById(inProcess.events))
      })
    }

    yield* Test.test({
      label:
        "in-process Test.run and structuredClone workers (layerWorkersInProcess) produce identical TestFailure data",
      layer: TestRpc.layerWorkersInProcess
    })(function*() {
      const inProcess = yield* Test.run(wireFailuresRoot)
      let state = TestState.empty
      yield* TestRunner.run([{ id: wireFailuresUrl }], {
        onEvent: (event) =>
          Effect.sync(() => {
            state = TestState.update(state, event)
          })
      })

      const file = state.files.get(0)
      assert.isDefined(file)
      const remoteById = Object.fromEntries(
        Array.from(file!.tests.values()).flatMap((test) =>
          test.result?._tag === "Failed"
            ? [[test.id, TestFailure.failures(test.result.cause).map(normalizeFailure)]]
            : []
        )
      )
      assert.deepStrictEqual(remoteById, extractById(inProcess.events))
    })
  })
})
