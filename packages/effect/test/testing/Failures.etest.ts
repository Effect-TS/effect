import { Cause, Effect, type Layer, Redacted, Schema, Stream } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestFailure, TestProperty } from "effect/testing"
import { type TestEvent, TestReport, TestResult, TestRpc, TestRunner } from "effect/testing/runner"
import failingSpecs, { foreign, known, thrown, userError } from "./fixtures/failures/failing-specs.ts"
import { failureOf } from "./support.ts"

const failingSpecsUrl = new URL("./fixtures/failures/failing-specs.ts", import.meta.url).href

// The errors of `TestFailure` and `TestProperty`
const Known = Schema.Union([
  TestFailure.AssertionError,
  TestFailure.TimeoutError,
  TestFailure.NoTestsError,
  TestFailure.UnexpectedPassError,
  TestFailure.IncompleteError,
  TestProperty.CheckError
])

const equivalent = Schema.toEquivalence(Known)

// The error or defect a test of a report failed with
const failureIn = (report: TestReport.Report, label: string): unknown =>
  Cause.squash(failureOf(TestReport.test(report, ["failures", label])?.result).cause)

// The error or defect a test of `failingSpecs` failed with, run on a worker in
// this process: its events cross the worker channel by `structuredClone`
const failureOnWorker = (label: string) =>
  Effect.map(Stream.runCollect(TestRunner.stream([{ id: failingSpecsUrl }])), (events) => {
    const ended = events.find((event): event is TestEvent.FileEvent =>
      event._tag === "FileEvent" && event.event._tag === "TestEnded" && event.event.labels.at(-1) === label
    )?.event
    return Cause.squash(failureOf(ended?._tag === "TestEnded" ? ended.result : undefined).cause)
  })

// A cause, encoded with the codec of `serialization`, through the bytes or
// text it sends, and decoded again
const across = (serialization: Layer.Layer<RpcSerialization.RpcSerialization>) => (cause: Cause.Cause<unknown>) =>
  Effect.gen(function*() {
    const codec = (yield* RpcSerialization.RpcSerialization).codecFor(TestResult.FailureCause)
    const encoded: unknown = yield* Schema.encodeEffect(codec)(cause)
    const sent = encoded instanceof Uint8Array ? encoded : JSON.parse(JSON.stringify(encoded))
    return yield* Schema.decodeUnknownEffect(codec)(sent)
  }).pipe(Effect.provide(serialization))

// An error arrived as an instance of the class of the one sent, with equal
// fields, its message, and the stack of an assertion error
const assertArrived = (arrived: unknown, sent: typeof Known.Type): void => {
  Assert.strictEquals(Object.getPrototypeOf(arrived), Object.getPrototypeOf(sent))
  const error = arrived as typeof Known.Type
  Assert.strictEquals(error.message, sent.message)
  if (sent._tag === "AssertionError") Assert.strictEquals(error.stack, sent.stack)
  Assert.equals(error, sent, { equivalence: equivalent })
}

// What a foreign assertion error arrives with, besides its message and stack
const compared: Record<string, Record<string, unknown>> = {
  "ERR_ASSERTION": { actual: 1, expected: 2, operator: "strictEqual" },
  "assert strictEqual": { actual: 1, expected: 2, operator: "strictEqual" },
  "assert deepStrictEqual": { actual: { a: [1] }, expected: { a: [2] }, operator: "deepStrictEqual" },
  // Assertions opting out of diffs send neither compared value.
  "assert include": {},
  "assert fail": {}
}

export default Test.root("Failures")(function*() {
  yield* Test.suite("in the process it failed in")(function*() {
    yield* Test.test("a test fails with the very error or value it failed with")(function*() {
      const report = yield* Test.run(failingSpecs)
      for (const [label, error] of known) Assert.strictEquals(failureIn(report, label), error, label)
      for (const [label] of foreign) Assert.strictEquals(failureIn(report, label), thrown.get(label), label)
      Assert.strictEquals(failureIn(report, "a user NoTestsError"), userError)
    })

    yield* Test.test("a value that is not an error is kept as it is")(function*() {
      const value = { not: "an error" }
      const report = yield* Test.run(Test.test("t")(Effect.die(value)))
      Assert.strictEquals(Cause.squash(failureOf(TestReport.test(report, ["t"])?.result).cause), value)
    })

    yield* Test.test("a CheckError holds the input the property was falsified with")(function*() {
      const seen = new Set<unknown>()
      const report = yield* Test.run(
        Test.test("t")(TestProperty.check([Schema.Struct({ n: Schema.Int })], (values) => {
          seen.add(values)
          return values[0].n < 5
        }))
      )
      const error = Cause.squash(failureOf(TestReport.test(report, ["t"])?.result).cause)
      Assert.instanceOf(error, TestProperty.CheckError)
      const result = error.result
      Assert.hasTag(result, "Falsified")
      Assert.contains(seen, result.shrunkInput)
    })
  })

  yield* Test.suite("across a process boundary")(function*() {
    const transports = [
      ["JSON", across(RpcSerialization.layerNdjson)],
      ["SchemaBinary", across(RpcSerialization.layerSchemaBinary())]
    ] as const

    for (const [name, send] of transports) {
      yield* Test.test(`inspects assertion fields without executing user code over ${name}`)(function*() {
        let reads = 0
        const value = {
          get lazy(): string {
            reads++
            throw new Error("getter")
          },
          secret: Redacted.make("hidden"),
          cycle: {} as unknown,
          items: Array.from({ length: 200 }, (_, i) => i),
          toJSON() {
            reads++
            return "hidden"
          }
        }
        value.cycle = value
        const error = Assert.throws(() => Assert.strictEquals(value, null), Assert.AssertionError)
        const arrived = Cause.squash(yield* send(Cause.die(error)))
        Assert.instanceOf(arrived, TestFailure.AssertionError)
        const actual = arrived.actual as typeof value
        Assert.strictEquals(actual.lazy, "<accessor>")
        Assert.strictEquals(actual.cycle, "[Circular]")
        Assert.strictEquals(String(actual.secret), "<redacted>")
        Assert.isTrue(actual.items.length <= 100)
        Assert.strictEquals(reads, 0)
      })
      for (const [label, error] of known) {
        yield* Test.test(`a ${label} arrives as itself with ${name}`)(function*() {
          assertArrived(Cause.squash(yield* send(Cause.fail(error))), error)
        })
      }
    }

    yield* Test.suite({ label: "from a worker", layer: TestRpc.layerWorkersInProcess() })(function*() {
      for (const [label, error] of known) {
        yield* Test.test(`a ${label} arrives as itself`)(function*() {
          assertArrived(yield* failureOnWorker(label), error)
        })
      }

      for (const [label] of foreign) {
        yield* Test.test(`an assertion error of ${label} arrives as a TestFailure.AssertionError`)(function*() {
          const arrived = yield* failureOnWorker(label)
          const sent = thrown.get(label) as Error
          Assert.instanceOf(arrived, TestFailure.AssertionError)
          Assert.equals([arrived.message, arrived.stack], [sent.message, sent.stack])
          const keys = ["actual", "expected", "operator"] as const
          Assert.equals(
            Object.fromEntries(keys.flatMap((key) => Object.hasOwn(arrived, key) ? [[key, arrived[key]]] : [])),
            compared[label]
          )
        })
      }

      yield* Test.test("a user error tagged NoTestsError arrives as an Error, not a TestFailure.NoTestsError")(
        function*() {
          const arrived = yield* failureOnWorker("a user NoTestsError")
          Assert.notInstanceOf(arrived, TestFailure.NoTestsError)
          Assert.instanceOf(arrived, Error)
          Assert.strictEquals(arrived.name, "NoTestsError")
        }
      )
    })
  })
})
