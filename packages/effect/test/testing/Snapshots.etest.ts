import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Cause, Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Redacted, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestFailure, TestSnapshot } from "effect/testing"
import { TestExecutor, TestReport } from "effect/testing/runner"
import { deepStrictEqual } from "node:assert"
import { failureOf, failureText, outcomes } from "./support.ts"

const nodeFsLayer = Layer.merge(NodeFileSystem.layer, NodePath.layer)

const snapshotResultsOf = (test: TestReport.Test | undefined): ReadonlyArray<TestSnapshot.Result> =>
  test === undefined ? [] : TestAnnotation.get(test.annotations, TestSnapshot.results)

const firstErrorOf = (test: TestReport.Test | undefined): unknown => {
  const found = Cause.findError(failureOf(test?.result).cause)
  Assert.isSuccess(found)
  return found.success
}

const makeAsyncMemoryStore = (
  entries?: Readonly<Record<string, string>>,
  files?: Readonly<Record<string, Uint8Array | string>>
): TestSnapshot.Store => {
  const inner = TestSnapshot.makeMemory(entries, files)
  return {
    get: (key) => Effect.andThen(Effect.yieldNow, inner.get(key)),
    set: (key, text) => Effect.andThen(Effect.yieldNow, inner.set(key, text)),
    remove: (key) => Effect.andThen(Effect.yieldNow, inner.remove(key)),
    keys: Effect.andThen(Effect.yieldNow, inner.keys),
    getFile: (filePath) => Effect.andThen(Effect.yieldNow, inner.getFile(filePath)),
    setFile: (filePath, bytes) => Effect.andThen(Effect.yieldNow, inner.setFile(filePath, bytes))
  }
}

export default Test.root({ label: "TestSnapshot", shared: nodeFsLayer })(function*() {
  // ---------------------------------------------------------------------------
  // 1. Keys, CurrentTest, and serialization
  // ---------------------------------------------------------------------------

  yield* Test.suite("keys and serialization")(function*() {
    yield* Test.test("keys join the running test's labels with › and optional name")(function*() {
      const store = TestSnapshot.makeMemory()
      const spec = Test.root("invoice")(function*() {
        yield* Test.test("renders the total")(function*() {
          yield* TestSnapshot.check("total: 42.00 EUR")
        })
        yield* Test.suite("parsing")(function*() {
          yield* Test.test("parses a config")(function*() {
            yield* TestSnapshot.check("a=1", { name: "one entry" })
            yield* TestSnapshot.check("a=1\nb=2", { name: "two entries" })
          })
        })
        yield* Test.suite([
          Test.test("under nameless suite")(function*() {
            yield* TestSnapshot.check("nameless")
          })
        ])
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      Assert.strictEquals(TestReport.summarize(report).failed, 0)
      Assert.equals(yield* store.keys, [
        "invoice › parsing › parses a config › one entry",
        "invoice › parsing › parses a config › two entries",
        "invoice › renders the total",
        "invoice › under nameless suite"
      ])
      Assert.some(yield* store.get("invoice › renders the total"), "total: 42.00 EUR")
      Assert.some(yield* store.get("invoice › parsing › parses a config › two entries"), "a=1\nb=2")
    })

    yield* Test.test("CurrentTest exposes only id and labels inside a test body and is undefined in hooks")(
      function*() {
        const observed: Record<string, unknown> = {}
        const spec = Test.root("identity")(function*() {
          yield* Test.beforeAll(function*() {
            observed.beforeAll = yield* TestExecutor.CurrentTest
          })
          yield* Test.afterAll(function*() {
            observed.afterAll = yield* TestExecutor.CurrentTest
          })
          yield* Test.beforeEach(function*() {
            observed.beforeEach = yield* TestExecutor.CurrentTest
            observed.beforeEachCheck = yield* Effect.flip(TestSnapshot.check("in hook"))
          })
          yield* Test.afterEach(function*() {
            observed.afterEach = yield* TestExecutor.CurrentTest
          })
          yield* Test.test("body")(function*() {
            const current = yield* TestExecutor.CurrentTest
            observed.body = current
            observed.bodyKeys = current === undefined ? [] : Object.keys(current).sort()
          })
        })

        const report = yield* Test.run(spec).pipe(Effect.provide(TestSnapshot.layerMemory()))
        Assert.strictEquals(TestReport.summarize(report).passed, 1)
        Assert.strictEquals(observed.beforeAll, undefined)
        Assert.strictEquals(observed.afterAll, undefined)
        Assert.strictEquals(observed.beforeEach, undefined)
        Assert.strictEquals(observed.afterEach, undefined)
        Assert.instanceOf(observed.beforeEachCheck, TestSnapshot.SnapshotError)
        Assert.includes((observed.beforeEachCheck as TestSnapshot.SnapshotError).message, "inside a running test")
        Assert.equals(observed.body, {
          id: TestExecutor.idOf(["identity", "body"]),
          labels: ["identity", "body"]
        })
        Assert.equals(observed.bodyKeys, ["id", "labels"])
      }
    )

    yield* Test.test("normalizes CRLF in string values, formats objects with Formatter, and encodes schemas as JSON")(
      function*() {
        const Event = Schema.Struct({
          name: Schema.String,
          at: Schema.Date
        })
        const store = TestSnapshot.makeMemory()
        const spec = Test.root("format")(function*() {
          yield* Test.test("string")(function*() {
            yield* TestSnapshot.check("line1\r\nline2\r\n")
          })
          yield* Test.test("object")(function*() {
            yield* TestSnapshot.check({
              b: 1,
              a: 2,
              secret: Redacted.make("top-secret")
            })
          })
          yield* Test.test("schema")(function*() {
            yield* TestSnapshot.check(
              { name: "launch", at: new Date("2026-01-02T03:04:05.000Z") },
              { schema: Event }
            )
          })
        })

        const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
          Effect.provideService(TestSnapshot.Store, store)
        )

        Assert.strictEquals(TestReport.summarize(report).failed, 0)
        Assert.some(yield* store.get("format › string"), "line1\nline2\n")
        const formattedObj = Assert.present(Option.getOrUndefined(yield* store.get("format › object")))
        Assert.includes(formattedObj, "<redacted>")
        Assert.notIncludes(formattedObj, "top-secret")
        Assert.lessThan(formattedObj.indexOf("\"b\""), formattedObj.indexOf("\"a\""))
        Assert.some(
          yield* store.get("format › schema"),
          JSON.stringify({ name: "launch", at: "2026-01-02T03:04:05.000Z" }, null, 2)
        )
      }
    )

    yield* Test.test("fails cleanly when called outside a running test")(function*() {
      const error = yield* Effect.promise(() =>
        Effect.runPromise(
          Effect.flip(TestSnapshot.check("hello").pipe(Effect.provide(TestSnapshot.layerMemory())))
        )
      )
      Assert.instanceOf(error, TestSnapshot.SnapshotError)
      Assert.includes(error.message, "inside a running test")
    })
  })

  // ---------------------------------------------------------------------------
  // 2. Duplicate keys, shared files, and concurrency
  // ---------------------------------------------------------------------------

  yield* Test.suite("duplicate keys, shared files, and concurrency")(function*() {
    yield* Test.test("checks and acceptance keep the bytes at the time of each check")(function*() {
      const store = TestSnapshot.makeMemory()
      const file = "image.bin"
      const bytes = new Uint8Array([0, 1, 0]).subarray(1, 2)
      const changed = Test.test("conflict")(function*() {
        yield* TestSnapshot.check(bytes, { file })
        bytes[0] = 2
        yield* TestSnapshot.check(bytes, { file })
      })
      const result = yield* Test.run(changed, { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )
      Assert.equals(outcomes(result), { conflict: "Failed" })
      Assert.some(yield* store.getFile(file), new Uint8Array([1]))
      const report = yield* Test.run(Test.test("accept")(TestSnapshot.check(bytes, { file }))).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )
      bytes[0] = 3
      yield* TestSnapshot.accept(report).pipe(Effect.provideService(TestSnapshot.Store, store))
      Assert.some(yield* store.getFile(file), new Uint8Array([2]))
    })

    yield* Test.test("a repeated check detects drift in a reused buffer")(function*() {
      const bytes = new Uint8Array([0])
      const spec = Test.test({ label: "drift", repeats: 2 })(function*() {
        bytes[0]++
        yield* TestSnapshot.check(bytes, { file: "data.bin" })
      })
      const result = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(Effect.provide(TestSnapshot.layerMemory()))
      Assert.includes(failureText(TestReport.test(result, ["drift"])), "different value on repeat")
    })

    yield* Test.test("taking the same key twice with identical text passes and records once")(function*() {
      const spec = Test.root("dup")(function*() {
        yield* Test.test("same twice")(function*() {
          yield* TestSnapshot.check("same")
          yield* TestSnapshot.check("same")
        })
      })

      const report = yield* Test.run(spec).pipe(
        Effect.provide(TestSnapshot.layerMemory({ "dup › same twice": "same" }))
      )

      Assert.strictEquals(TestReport.summarize(report).passed, 1)
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["dup", "same twice"])), [
        { key: "dup › same twice", status: "matched" }
      ])
    })

    yield* Test.test("taking the same key twice with different text fails with AssertionError")(function*() {
      const spec = Test.root("dup")(function*() {
        yield* Test.test("different twice")(function*() {
          yield* TestSnapshot.check("first")
          yield* TestSnapshot.check("second")
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provide(TestSnapshot.layerMemory())
      )

      Assert.strictEquals(TestReport.summarize(report).failed, 1)
      const error = firstErrorOf(TestReport.test(report, ["dup", "different twice"]))
      Assert.instanceOf(error, TestFailure.AssertionError)
      Assert.strictEquals(error.operator, "snapshot")
      Assert.includes(error.message, "taken twice with different values")
      Assert.strictEquals(error.expected, "first")
      Assert.strictEquals(error.actual, "second")
      Assert.includes(Assert.present(error.stack), "Snapshots.etest.ts")
    })

    yield* Test.test(
      "concurrent fibers taking the same key with different values fail deterministically under updateSnapshots: all"
    )(function*() {
      const store = makeAsyncMemoryStore()
      const spec = Test.root("concurrent")(function*() {
        yield* Test.test("conflict")(function*() {
          yield* Effect.all([
            TestSnapshot.check("first"),
            TestSnapshot.check("second")
          ], { concurrency: "unbounded" })
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      Assert.strictEquals(TestReport.summarize(report).failed, 1)
      const error = firstErrorOf(TestReport.test(report, ["concurrent", "conflict"]))
      Assert.instanceOf(error, TestFailure.AssertionError)
      Assert.strictEquals(error.operator, "snapshot")
      Assert.includes(error.message, "taken twice with different values")
    })

    yield* Test.test("concurrent fibers taking the same key with identical values pass and record once")(function*() {
      const store = makeAsyncMemoryStore()
      const spec = Test.root("concurrent")(function*() {
        yield* Test.test("same")(function*() {
          yield* Effect.all([
            TestSnapshot.check("same"),
            TestSnapshot.check("same")
          ], { concurrency: "unbounded" })
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      Assert.strictEquals(TestReport.summarize(report).passed, 1)
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["concurrent", "same"])), [
        { key: "concurrent › same", status: "added" }
      ])
    })

    yield* Test.test("two tests sharing a snapshot key fail with AssertionError")(function*() {
      const spec = Test.root("dup")(function*() {
        yield* Test.suite("a")(function*() {
          yield* Test.test("b › c")(function*() {
            yield* TestSnapshot.check("one")
          })
        })
        yield* Test.suite("a › b")(function*() {
          yield* Test.test("c")(function*() {
            yield* TestSnapshot.check("two")
          })
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provide(TestSnapshot.layerMemory())
      )

      const summary = TestReport.summarize(report)
      Assert.strictEquals(summary.passed, 1)
      Assert.strictEquals(summary.failed, 1)
      const error = firstErrorOf(TestReport.test(report, ["dup", "a › b", "c"]))
      Assert.instanceOf(error, TestFailure.AssertionError)
      Assert.strictEquals(error.operator, "snapshot")
      Assert.includes(error.message, "share the snapshot key")
    })

    yield* Test.test("two tests taking the same { file } with identical content both pass")(function*() {
      const store = TestSnapshot.makeMemory()
      const spec = Test.root("shared-file")(function*() {
        yield* Test.test("first")(function*() {
          yield* TestSnapshot.check("{\"version\":1}\n", { file: "schema.json" })
        })
        yield* Test.test("second")(function*() {
          yield* TestSnapshot.check("{\"version\":1}\n", { file: "schema.json" })
        })
      })

      const created = yield* Test.run(spec, { updateSnapshots: "new" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )
      Assert.equals([TestReport.summarize(created).passed, TestReport.summarize(created).failed], [2, 0])

      const checked = yield* Test.run(spec).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )
      Assert.equals([TestReport.summarize(checked).passed, TestReport.summarize(checked).failed], [2, 0])
    })

    yield* Test.test("two tests taking the same { file } with different content fail the second test")(function*() {
      const store = TestSnapshot.makeMemory()
      const spec = Test.root("shared-file")(function*() {
        yield* Test.test("first")(function*() {
          yield* TestSnapshot.check("{\"version\":1}\n", { file: "schema.json" })
        })
        yield* Test.test("second")(function*() {
          yield* TestSnapshot.check("{\"version\":2}\n", { file: "schema.json" })
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      const summary = TestReport.summarize(report)
      Assert.strictEquals(summary.passed, 1)
      Assert.strictEquals(summary.failed, 1)
      const error = firstErrorOf(TestReport.test(report, ["shared-file", "second"]))
      Assert.instanceOf(error, TestFailure.AssertionError)
      Assert.strictEquals(error.operator, "snapshot")
      Assert.includes(error.message, "Two tests share the snapshot file \"schema.json\"; give each a distinct file")
    })
  })

  // ---------------------------------------------------------------------------
  // 3. updateSnapshots modes: none, new, all
  // ---------------------------------------------------------------------------

  yield* Test.suite("updateSnapshots modes")(function*() {
    const makeSpec = () =>
      Test.root("modes")(function*() {
        yield* Test.test("existing matches")(function*() {
          yield* TestSnapshot.check("keep")
        })
        yield* Test.test("existing mismatches")(function*() {
          yield* TestSnapshot.check("changed")
        })
        yield* Test.test("missing")(function*() {
          yield* TestSnapshot.check("brand new")
        })
      })

    const initial = {
      "modes › existing matches": "keep",
      "modes › existing mismatches": "original"
    }

    yield* Test.test("none (default) fails missing and mismatched without modifying the store")(function*() {
      const store = TestSnapshot.makeMemory(initial)
      const report = yield* Test.run(makeSpec()).pipe(Effect.provideService(TestSnapshot.Store, store))

      Assert.equals(outcomes(report), {
        "modes › existing matches": "Succeeded",
        "modes › existing mismatches": "Failed",
        "modes › missing": "Failed"
      })

      Assert.equals(snapshotResultsOf(TestReport.test(report, ["modes", "existing matches"])), [
        { key: "modes › existing matches", status: "matched" }
      ])
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["modes", "existing mismatches"])), [
        { key: "modes › existing mismatches", status: "mismatched", actual: "changed" }
      ])
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["modes", "missing"])), [
        { key: "modes › missing", status: "missing", actual: "brand new" }
      ])

      const mismatchError = firstErrorOf(TestReport.test(report, ["modes", "existing mismatches"]))
      Assert.instanceOf(mismatchError, TestFailure.AssertionError)
      Assert.strictEquals(mismatchError.operator, "snapshot")
      Assert.includes(mismatchError.message, "modes › existing mismatches")
      Assert.strictEquals(mismatchError.expected, "original")
      Assert.strictEquals(mismatchError.actual, "changed")
      Assert.includes(Assert.present(mismatchError.stack), "Snapshots.etest.ts")

      const missingError = firstErrorOf(TestReport.test(report, ["modes", "missing"]))
      Assert.instanceOf(missingError, TestFailure.AssertionError)
      Assert.strictEquals(missingError.operator, "snapshot")
      Assert.strictEquals(missingError.expected, undefined)
      Assert.strictEquals(missingError.actual, "brand new")

      Assert.equals(yield* store.keys, ["modes › existing matches", "modes › existing mismatches"])
      Assert.some(yield* store.get("modes › existing mismatches"), "original")
    })

    yield* Test.test("new writes missing snapshots and fails mismatches")(function*() {
      const store = TestSnapshot.makeMemory(initial)
      const report = yield* Test.run(makeSpec(), { updateSnapshots: "new" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      Assert.equals(outcomes(report), {
        "modes › existing matches": "Succeeded",
        "modes › existing mismatches": "Failed",
        "modes › missing": "Succeeded"
      })
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["modes", "missing"])), [
        { key: "modes › missing", status: "added" }
      ])
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["modes", "existing mismatches"])), [
        { key: "modes › existing mismatches", status: "mismatched", actual: "changed" }
      ])
      Assert.some(yield* store.get("modes › missing"), "brand new")
      Assert.some(yield* store.get("modes › existing mismatches"), "original")
    })

    yield* Test.test("all writes missing and updates mismatched snapshots")(function*() {
      const store = TestSnapshot.makeMemory(initial)
      const report = yield* Test.run(makeSpec(), { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      Assert.equals(outcomes(report), {
        "modes › existing matches": "Succeeded",
        "modes › existing mismatches": "Succeeded",
        "modes › missing": "Succeeded"
      })
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["modes", "existing mismatches"])), [
        { key: "modes › existing mismatches", status: "updated" }
      ])
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["modes", "missing"])), [
        { key: "modes › missing", status: "added" }
      ])
      Assert.some(yield* store.get("modes › existing mismatches"), "changed")
      Assert.some(yield* store.get("modes › missing"), "brand new")
    })
  })

  // ---------------------------------------------------------------------------
  // 4. Retries, repeats, and properties
  // ---------------------------------------------------------------------------

  yield* Test.suite("retries, repeats, and properties")(function*() {
    yield* Test.test("each retry starts with no keys taken and compares against what an earlier attempt wrote")(
      function*() {
        let attempts = 0
        const store = TestSnapshot.makeMemory()
        const spec = Test.root("retry")(function*() {
          yield* Test.test({ label: "flaky", retries: 1 })(function*() {
            attempts++
            yield* TestSnapshot.check("stable")
            if (attempts === 1) return yield* Effect.fail("transient")
          })
        })

        const report = yield* Test.run(spec, { updateSnapshots: "new" }).pipe(
          Effect.provideService(TestSnapshot.Store, store)
        )

        Assert.strictEquals(attempts, 2)
        Assert.strictEquals(TestReport.summarize(report).passed, 1)
        // Attempt 1 wrote "stable", so attempt 2 matched it.
        Assert.equals(snapshotResultsOf(TestReport.test(report, ["retry", "flaky"])), [
          { key: "retry › flaky", status: "matched" }
        ])
      }
    )

    yield* Test.test("a retry under new mode fails if its value differs from what attempt 1 wrote")(function*() {
      let attempts = 0
      const store = TestSnapshot.makeMemory()
      const spec = Test.root("retry")(function*() {
        yield* Test.test({ label: "drifts", retries: 1 })(function*() {
          attempts++
          yield* TestSnapshot.check(`attempt-${attempts}`)
          if (attempts === 1) return yield* Effect.fail("first fails")
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "new" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      Assert.strictEquals(attempts, 2)
      Assert.strictEquals(TestReport.summarize(report).failed, 1)
      Assert.some(yield* store.get("retry › drifts"), "attempt-1")
    })

    yield* Test.test("repeats check the same baseline and fail on drift even under updateSnapshots: all")(function*() {
      let count = 0
      const store = TestSnapshot.makeMemory()
      const spec = Test.root("repeat")(function*() {
        yield* Test.test({ label: "consistent", repeats: 3 })(function*() {
          yield* TestSnapshot.check("always the same")
        })
        yield* Test.test({ label: "non-deterministic", repeats: 2 })(function*() {
          count++
          yield* TestSnapshot.check(`run-${count}`)
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )

      Assert.equals(outcomes(report), {
        "repeat › consistent": "Succeeded",
        "repeat › non-deterministic": "Failed"
      })
      // Repeat 1 wrote "run-1"; repeat 2 failed rather than overwriting with "run-2".
      Assert.some(yield* store.get("repeat › non-deterministic"), "run-1")
      const error = firstErrorOf(TestReport.test(report, ["repeat", "non-deterministic"]))
      Assert.instanceOf(error, TestFailure.AssertionError)
      Assert.strictEquals(error.operator, "snapshot")
      Assert.includes(error.message, "repeat")
    })

    yield* Test.test("a property taking a constant snapshot passes with one recorded result")(function*() {
      const store = TestSnapshot.makeMemory({ "prop › constant": "invariant" })
      const spec = Test.root("prop")(function*() {
        yield* Test.prop({ label: "constant", runs: 25 })([Schema.Int], function*() {
          yield* TestSnapshot.check("invariant")
        })
      })

      const report = yield* Test.run(spec).pipe(Effect.provideService(TestSnapshot.Store, store))
      Assert.strictEquals(TestReport.summarize(report).passed, 1)
      Assert.equals(snapshotResultsOf(TestReport.test(report, ["prop", "constant"])), [
        { key: "prop › constant", status: "matched" }
      ])
    })

    yield* Test.test("a property producing varying snapshot text fails with taken twice")(function*() {
      const store = TestSnapshot.makeMemory()
      const spec = Test.root("prop")(function*() {
        // Deterministic: seed 1 fixes the 25 boolean draws, and they include both true and false.
        yield* Test.prop({ label: "varies", runs: 25, seed: 1 })([Schema.Boolean], function*([b]) {
          yield* TestSnapshot.check(b ? "true" : "false")
        })
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provideService(TestSnapshot.Store, store)
      )
      Assert.strictEquals(TestReport.summarize(report).failed, 1)
      Assert.includes(failureText(TestReport.test(report, ["prop", "varies"])), "Property falsified")
    })
  })

  // ---------------------------------------------------------------------------
  // 5. `.snap` codec and property round-trip
  // ---------------------------------------------------------------------------

  yield* Test.suite("snap file codec")(function*() {
    const encode = Schema.encodeSync(TestSnapshot.SnapshotFile)
    const decode = Schema.decodeUnknownSync(TestSnapshot.SnapshotFile)

    yield* Test.test("encodes indented block text sorted by key")(function*() {
      const encoded = encode({
        "invoice › renders the total": "INVOICE\n-------\ntotal: 42.00 EUR",
        "invoice › parses a config › one entry": "{ a: 1 }"
      })

      Assert.strictEquals(
        encoded,
        [
          "# effect/testing snapshots v1",
          "",
          "# invoice › parses a config › one entry",
          "  { a: 1 }",
          "# ---",
          "",
          "# invoice › renders the total",
          "  INVOICE",
          "  -------",
          "  total: 42.00 EUR",
          "# ---",
          ""
        ].join("\n")
      )
      Assert.equals(decode(encoded), {
        "invoice › parses a config › one entry": "{ a: 1 }",
        "invoice › renders the total": "INVOICE\n-------\ntotal: 42.00 EUR"
      })
    })

    yield* Test.test("round-trips empty text, trailing newlines, # lines, CRLF, and unusual keys")(function*() {
      const entries: Record<string, string> = {}
      const cases: ReadonlyArray<readonly [string, string]> = [
        ["empty value", ""],
        ["single newline", "\n"],
        ["trailing newline", "hello\n"],
        ["two trailing newlines", "hello\n\n"],
        ["leading newline", "\nhello"],
        ["blank middle line", "a\n\nb"],
        ["hash lines", "# heading\n# ---\n  indented\n# ---"],
        ["carriage returns", "a\r\nb\rc\r"],
        ["", "empty key"],
        ["---", "dash key"],
        ["\"starts with quote\"", "quoted key"],
        ["key\nwith\nnewlines", "multiline key"],
        ["key\rwith\rcr", "cr key"],
        [" padded key ", "padded key"],
        ["__proto__", "proto value"],
        ["constructor", "ctor value"]
      ]
      for (const [key, value] of cases) {
        Object.defineProperty(entries, key, { value, enumerable: true, writable: true, configurable: true })
      }

      const encoded = encode(entries)
      const decoded = decode(encoded)

      Assert.sameMembers(Object.keys(decoded), Object.keys(entries))
      for (const [key, value] of cases) {
        Assert.strictEquals(Object.getOwnPropertyDescriptor(decoded, key)?.value, value)
      }
    })

    yield* Test.prop({ label: "property: round-trips arbitrary snapshot maps losslessly", runs: 100 })(
      [Schema.Array(Schema.Tuple([Schema.String, Schema.String]))],
      ([pairs]) => {
        const record: Record<string, string> = {}
        for (const [key, value] of pairs) {
          Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true })
        }
        const encoded = encode(record)
        const decoded = decode(encoded)
        const expectedKeys = Object.keys(record).sort()
        const actualKeys = Object.keys(decoded).sort()
        Assert.equals(actualKeys, expectedKeys)
        for (const key of expectedKeys) {
          Assert.strictEquals(
            Object.getOwnPropertyDescriptor(decoded, key)?.value,
            Object.getOwnPropertyDescriptor(record, key)?.value
          )
        }
      }
    )

    yield* Test.test("rejects malformed snapshot files")(function*() {
      const invalidInputs = [
        "",
        "not a header\n",
        "# effect/testing snapshots v2\n",
        "# effect/testing snapshots v1\n\nunexpected line\n",
        "# effect/testing snapshots v1\n\n# ---\n# ---\n",
        "# effect/testing snapshots v1\n\n# \"unterminated\n  x\n# ---\n",
        "# effect/testing snapshots v1\n\n# a\nnot indented\n# ---\n",
        "# effect/testing snapshots v1\n\n# a\n  unterminated\n",
        "# effect/testing snapshots v1\n\n# a\n  one\n# ---\n\n# a\n  two\n# ---\n"
      ]
      for (const input of invalidInputs) {
        Assert.isFailure(Schema.decodeUnknownResult(TestSnapshot.SnapshotFile)(input))
      }
    })
  })

  // ---------------------------------------------------------------------------
  // 6. layerFileSystem on real FileSystem & Path
  // ---------------------------------------------------------------------------

  yield* Test.suite("layerFileSystem")(function*() {
    yield* Test.test("rejects path aliases before a second owner can overwrite a standalone file")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const aliases = ["./data", "nested/../data", "nested//data", "nested\\data", "nested/./data"]
      const spec = Test.root("paths")(function*() {
        yield* Test.test("owner")(TestSnapshot.check("one", { file: "data" }))
        for (const file of aliases) {
          yield* Test.test(file)(TestSnapshot.check("two", { file }))
        }
      })
      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(path.join(dir, "paths.ts")))
      )
      Assert.strictEquals(TestReport.summarize(report).failed, aliases.length)
      Assert.strictEquals(yield* fs.readFileString(path.join(dir, "__snapshots__", "paths.ts", "data")), "one")
    })

    yield* Test.test("a cancelled first reader allows a later check to load the file")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.join(yield* fs.makeTempDirectoryScoped(), "cancel.ts")
      const started = yield* Deferred.make<void>()
      let reads = 0
      const spec = Test.root([
        Test.test("cancel")(function*() {
          const child = yield* Effect.forkChild(TestSnapshot.check("first"))
          yield* Deferred.await(started)
          yield* Fiber.interrupt(child)
        }),
        Test.test("later")(TestSnapshot.check("second"))
      ])
      const result = yield* Test.run(spec, { updateSnapshots: "new" }).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(file)),
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readFileString: (...args) =>
            ++reads === 1
              ? Effect.andThen(Deferred.succeed(started, undefined), Effect.never)
              : fs.readFileString(...args)
        })
      )
      Assert.strictEquals(reads, 2)
      Assert.strictEquals(TestReport.summarize(result).passed, 2)
    })

    yield* Test.test("overlapping stores of one baseline read the previous flush before writing")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.join(yield* fs.makeTempDirectoryScoped(), "overlap.ts")
      const ready = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const first = yield* Effect.gen(function*() {
        const store = yield* TestSnapshot.Store
        yield* store.set("key", "first")
        yield* Deferred.succeed(ready, undefined)
        yield* Deferred.await(release)
      }).pipe(Effect.provide(TestSnapshot.layerFileSystem(file)), Effect.forkScoped)
      yield* Deferred.await(ready)
      const second = yield* Effect.gen(function*() {
        const store = yield* TestSnapshot.Store
        Assert.equals(yield* store.get("key"), Option.some("first"))
        yield* store.set("key", "second")
      }).pipe(Effect.provide(TestSnapshot.layerFileSystem(file)), Effect.forkScoped({ startImmediately: true }))
      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(first)
      yield* Fiber.join(second)
      const result = yield* Effect.flatMap(TestSnapshot.Store, (store) => store.get("key")).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(file))
      )
      Assert.equals(result, Option.some("second"))
    })

    yield* Test.test("writes .snap on scope close, reads lazily, and skips rewrite when unchanged")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-" })
      const testFile = path.join(dir, "invoice.etest.ts")
      const snapDir = path.join(dir, "__snapshots__")
      const snapPath = path.join(snapDir, "invoice.etest.ts.snap")

      const spec = Test.root("invoice")(function*() {
        yield* Test.test("b")(function*() {
          yield* TestSnapshot.check("second")
        })
        yield* Test.test("a")(function*() {
          yield* TestSnapshot.check("first")
        })
      })

      // A spec with no snapshot checks does not create __snapshots__ or read disk.
      const empty = yield* Test.run(Test.root("plain")([Test.test("ok")(Effect.void)])).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(testFile))
      )
      Assert.strictEquals(TestReport.summarize(empty).passed, 1)
      Assert.isFalse(yield* fs.exists(snapDir))

      // Run 1: updateSnapshots: "all" writes .snap atomically with sorted keys on scope close.
      const first = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(testFile))
      )
      Assert.strictEquals(TestReport.summarize(first).passed, 2)
      Assert.isTrue(yield* fs.exists(snapPath))
      const dirEntries = yield* fs.readDirectory(snapDir)
      Assert.equals(dirEntries, ["invoice.etest.ts.snap"])

      const onDisk = yield* fs.readFileString(snapPath)
      Assert.lessThan(onDisk.indexOf("# invoice › a"), onDisk.indexOf("# invoice › b"))

      // Add a valid extra blank line between entries; a matching run must not rewrite the file.
      const nonCanonical = onDisk.replace("\n\n# invoice › b", "\n\n\n# invoice › b")
      yield* fs.writeFileString(snapPath, nonCanonical)

      const second = yield* Test.run(spec).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(testFile))
      )
      Assert.strictEquals(TestReport.summarize(second).passed, 2)
      Assert.strictEquals(yield* fs.readFileString(snapPath), nonCanonical)

      // Matching under "all" also does not rewrite when nothing changed.
      const third = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(testFile))
      )
      Assert.strictEquals(TestReport.summarize(third).passed, 2)
      Assert.strictEquals(yield* fs.readFileString(snapPath), nonCanonical)

      // Concurrent tests and concurrent fibers inside one test share one load cleanly.
      const concurrentSpec = Test.root({ label: "invoice", concurrency: "unbounded" })(function*() {
        yield* Test.test("a")(function*() {
          yield* TestSnapshot.check("first")
        })
        yield* Test.test("b")(function*() {
          yield* Effect.all([
            TestSnapshot.check("second"),
            TestSnapshot.check("second")
          ], { concurrency: "unbounded" })
        })
      })
      const concurrent = yield* Test.run(concurrentSpec).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(testFile))
      )
      Assert.strictEquals(TestReport.summarize(concurrent).passed, 2)
      Assert.strictEquals(yield* fs.readFileString(snapPath), nonCanonical)
    })

    yield* Test.test("a corrupted .snap fails every snapshot of the file, is never overwritten, and is read lazily")(
      function*() {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-" })
        const testFile = path.join(dir, "broken.etest.ts")
        const snapPath = path.join(dir, "__snapshots__", "broken.etest.ts.snap")
        yield* fs.makeDirectory(path.dirname(snapPath), { recursive: true })
        const corrupted = "this is not a valid snapshot file\n"
        yield* fs.writeFileString(snapPath, corrupted)

        // Laziness: a spec that takes no snapshots succeeds even with a corrupted .snap on disk.
        const noChecks = yield* Test.run(Test.root("broken")([Test.test("plain")(Effect.void)])).pipe(
          Effect.provide(TestSnapshot.layerFileSystem(testFile))
        )
        Assert.strictEquals(TestReport.summarize(noChecks).passed, 1)

        const spec = Test.root("broken")(function*() {
          yield* Test.test("standalone")(TestSnapshot.check("new", { file: "file.txt" }))
          yield* Test.test("first")(function*() {
            yield* TestSnapshot.check("one")
          })
          yield* Test.test("second")(function*() {
            yield* TestSnapshot.check("two")
          })
        })

        const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
          Effect.provide(TestSnapshot.layerFileSystem(testFile))
        )

        Assert.strictEquals(TestReport.summarize(report).failed, 3)
        Assert.includes(failureText(TestReport.test(report, ["broken", "first"])), "Failed to decode snapshot file")
        Assert.includes(failureText(TestReport.test(report, ["broken", "second"])), "Failed to decode snapshot file")
        Assert.isFalse(yield* fs.exists(path.join(dir, "__snapshots__", "broken.etest.ts", "file.txt")))
        yield* Effect.gen(function*() {
          const store = yield* TestSnapshot.Store
          yield* Effect.flip(store.setFile("file.txt", new Uint8Array([1])))
        }).pipe(Effect.provide(TestSnapshot.layerFileSystem(testFile)))
        Assert.strictEquals(yield* fs.readFileString(snapPath), corrupted)
      }
    )

    yield* Test.test("supports standalone text and binary files and custom path/directory options")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-" })
      const testFile = path.join(dir, "files.etest.ts")
      const customSnap = path.join(dir, "custom.snap")
      const customDir = path.join(dir, "golden")
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

      const spec = Test.root("files")(function*() {
        yield* Test.test("json file")(function*() {
          yield* TestSnapshot.check("{\"ok\":true}\n", { file: "nested/schema.json" })
        })
        yield* Test.test("binary file")(function*() {
          yield* TestSnapshot.check(bytes, { file: "image.png" })
        })
        yield* Test.test("text snap")(function*() {
          yield* TestSnapshot.check("inside custom snap")
        })
      })

      const storeLayer = TestSnapshot.layerFileSystem(testFile, {
        path: () => customSnap,
        directory: () => customDir
      })

      const created = yield* Test.run(spec, { updateSnapshots: "new" }).pipe(
        Effect.provide(storeLayer)
      )
      Assert.strictEquals(TestReport.summarize(created).passed, 3)
      Assert.isTrue(yield* fs.exists(customSnap))
      Assert.strictEquals(
        yield* fs.readFileString(path.join(customDir, "nested", "schema.json")),
        "{\"ok\":true}\n"
      )
      deepStrictEqual(
        new Uint8Array(yield* fs.readFile(path.join(customDir, "image.png"))),
        bytes
      )

      // Re-run under "none" passes with exact byte comparison.
      const verified = yield* Test.run(spec).pipe(Effect.provide(storeLayer))
      Assert.strictEquals(TestReport.summarize(verified).passed, 3)

      // Mutating one byte causes a mismatch failure.
      const badBytes = new Uint8Array(bytes)
      badBytes[0] = 0x00
      const badSpec = Test.root("files")(function*() {
        yield* Test.test("binary file")(function*() {
          yield* TestSnapshot.check(badBytes, { file: "image.png" })
        })
      })
      const mismatched = yield* Test.run(badSpec).pipe(Effect.provide(storeLayer))
      Assert.strictEquals(TestReport.summarize(mismatched).failed, 1)
      const error = firstErrorOf(TestReport.test(mismatched, ["files", "binary file"]))
      Assert.instanceOf(error, TestFailure.AssertionError)
      Assert.strictEquals(error.operator, "snapshot")
    })

    yield* Test.test("rejects { file } paths that escape the configured directory")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-" })
      const testFile = path.join(dir, "escape.etest.ts")
      const badPaths = ["../outside.txt", "nested/../../outside.txt", "/etc/passwd", "", "."]
      const spec = Test.root("escape")(function*() {
        for (const bad of badPaths) {
          yield* Test.test(`rejects ${JSON.stringify(bad)}`)(function*() {
            yield* TestSnapshot.check("nope", { file: bad })
          })
        }
      })

      const report = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(testFile))
      )

      Assert.strictEquals(TestReport.summarize(report).failed, badPaths.length)
      Assert.isFalse(yield* fs.exists(path.join(dir, "outside.txt")))
    })

    yield* Test.test("dies with a SnapshotError when writing .snap fails on scope close")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-" })
      const testFile = path.join(dir, "blocked.etest.ts")

      const spec = Test.root("blocked")(function*() {
        yield* Test.test("writes")(function*() {
          yield* TestSnapshot.check("hello")
          // Block __snapshots__ with a regular file after load() succeeded so the scope-close write fails.
          yield* fs.writeFileString(path.join(dir, "__snapshots__"), "not a directory")
        })
      })

      const exit = yield* Test.run(spec, { updateSnapshots: "all" }).pipe(
        Effect.provide(TestSnapshot.layerFileSystem(testFile)),
        Effect.exit
      )
      Assert.isExitFailure(exit)
      Assert.isTrue(Cause.hasDies(exit.cause))
      Assert.includes(Cause.pretty(exit.cause), "Failed to write snapshot file")
    })
  })

  // ---------------------------------------------------------------------------
  // 7. accept and obsolete
  // ---------------------------------------------------------------------------

  yield* Test.suite("accept and obsolete")(function*() {
    yield* Test.test("accept writes missing and mismatched text and file snapshots from a direct report")(function*() {
      const bytes = new Uint8Array([1, 2, 3, 4])
      const store = TestSnapshot.makeMemory({ "acc › changed": "old" })
      const spec = Test.root("acc")(function*() {
        yield* Test.test("changed")(function*() {
          yield* TestSnapshot.check("new")
        })
        yield* Test.test("added")(function*() {
          yield* TestSnapshot.check("fresh")
        })
        yield* Test.test("file")(function*() {
          yield* TestSnapshot.check(bytes, { file: "data.bin" })
        })
      })

      const first = yield* Test.run(spec).pipe(Effect.provideService(TestSnapshot.Store, store))
      Assert.strictEquals(TestReport.summarize(first).failed, 3)

      yield* TestSnapshot.accept(first).pipe(Effect.provideService(TestSnapshot.Store, store))

      const second = yield* Test.run(spec).pipe(Effect.provideService(TestSnapshot.Store, store))
      Assert.strictEquals(TestReport.summarize(second).passed, 3)
      Assert.strictEquals(TestReport.summarize(second).failed, 0)
    })

    yield* Test.test("obsolete detects deleted tests even under selection and removed checks in passing tests")(
      function*() {
        const store = TestSnapshot.makeMemory({
          "obs › kept": "ok",
          "obs › kept › removed check": "old",
          "obs › unselected": "still exists",
          "obs › ignored": "still exists",
          "obs › failing › reached": "mismatch",
          "obs › failing › later": "not reached",
          "obs › deleted test": "gone",
          "obs › deleted test › named": "gone too"
        })

        const spec = Test.root("obs")(function*() {
          yield* Test.test("kept")(function*() {
            yield* TestSnapshot.check("ok")
          })
          yield* Test.test("unselected")(function*() {
            yield* TestSnapshot.check("still exists")
          })
          yield* Test.test({ label: "ignored", ignore: true })(function*() {
            yield* TestSnapshot.check("still exists")
          })
          yield* Test.test("failing")(function*() {
            yield* TestSnapshot.check("different", { name: "reached" })
            yield* TestSnapshot.check("not reached", { name: "later" })
          })
        })

        // Select only "kept", "ignored", and "failing" (leaving "unselected" excluded).
        const report = yield* Test.run(spec, {
          select: {
            ids: [
              TestExecutor.idOf(["obs", "kept"]),
              TestExecutor.idOf(["obs", "ignored"]),
              TestExecutor.idOf(["obs", "failing"])
            ]
          }
        }).pipe(Effect.provideService(TestSnapshot.Store, store))

        const dead = yield* TestSnapshot.obsolete(report).pipe(Effect.provideService(TestSnapshot.Store, store))
        Assert.equals(dead, [
          "obs › deleted test",
          "obs › deleted test › named",
          "obs › kept › removed check"
        ])
      }
    )

    yield* Test.test("obsolete returns empty when a run bailed before finishing")(function*() {
      const store = TestSnapshot.makeMemory({
        "bail › first": "expected",
        "bail › second": "kept",
        "bail › deleted": "kept because bailed"
      })
      const spec = Test.root("bail")(function*() {
        yield* Test.test("first")(Effect.fail("boom"))
        yield* Test.test("second")(function*() {
          yield* TestSnapshot.check("kept")
        })
      })

      const report = yield* Test.run(spec, { bail: 1 }).pipe(Effect.provideService(TestSnapshot.Store, store))
      const dead = yield* TestSnapshot.obsolete(report).pipe(Effect.provideService(TestSnapshot.Store, store))
      Assert.equals(dead, [])
    })

    yield* Test.test("obsolete respects Test.dynamic: keeps entries under unmade dynamics, detects when made")(
      function*() {
        const store = TestSnapshot.makeMemory({
          "dyn › generated › a": "1",
          "dyn › generated › deleted": "2",
          "dyn › static › deleted": "3"
        })

        // Case 1: dynamic spec is ignored (unmade) under "dyn › generated"
        const unmadeSpec = Test.root("dyn")(function*() {
          yield* Test.suite("static")(function*() {
            yield* Test.test("present")(Effect.void)
          })
          yield* Test.suite({ label: "generated", ignore: true })(function*() {
            yield* Test.dynamic(Effect.succeed(Test.test("a")(TestSnapshot.check("1"))))
          })
        })

        const unmadeReport = yield* Test.run(unmadeSpec).pipe(Effect.provideService(TestSnapshot.Store, store))
        const unmadeObsolete = yield* TestSnapshot.obsolete(unmadeReport).pipe(
          Effect.provideService(TestSnapshot.Store, store)
        )
        // Entries under "dyn › generated" are protected; "dyn › static › deleted" is obsolete.
        Assert.equals(unmadeObsolete, ["dyn › static › deleted"])

        // Case 2: dynamic spec runs and makes only "a"
        const madeSpec = Test.root("dyn")(function*() {
          yield* Test.suite("static")(function*() {
            yield* Test.test("present")(Effect.void)
          })
          yield* Test.suite("generated")(function*() {
            yield* Test.dynamic(Effect.succeed(Test.test("a")(TestSnapshot.check("1"))))
          })
        })

        const madeReport = yield* Test.run(madeSpec).pipe(Effect.provideService(TestSnapshot.Store, store))
        const madeObsolete = yield* TestSnapshot.obsolete(madeReport).pipe(
          Effect.provideService(TestSnapshot.Store, store)
        )
        Assert.equals(madeObsolete, ["dyn › generated › deleted", "dyn › static › deleted"])
      }
    )

    yield* Test.test("removing obsolete keys from layerFileSystem rewrites the .snap file on scope close")(
      function*() {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-" })
        const testFile = path.join(dir, "prune.etest.ts")
        const snapPath = path.join(dir, "__snapshots__", "prune.etest.ts.snap")

        const initialSpec = Test.root("prune")(function*() {
          yield* Test.test("keep")(TestSnapshot.check("kept"))
          yield* Test.test("drop")(TestSnapshot.check("dropped"))
        })
        yield* Test.run(initialSpec, { updateSnapshots: "all" }).pipe(
          Effect.provide(TestSnapshot.layerFileSystem(testFile))
        )

        const trimmedSpec = Test.root("prune")(function*() {
          yield* Test.test("keep")(TestSnapshot.check("kept"))
        })
        yield* Effect.gen(function*() {
          const report = yield* Test.run(trimmedSpec)
          const dead = yield* TestSnapshot.obsolete(report)
          Assert.equals(dead, ["prune › drop"])
          const store = yield* TestSnapshot.Store
          for (const key of dead) yield* store.remove(key)
        }).pipe(
          Effect.provide(TestSnapshot.layerFileSystem(testFile))
        )

        const decoded = Schema.decodeUnknownSync(TestSnapshot.SnapshotFile)(yield* fs.readFileString(snapPath))
        Assert.equals(decoded, { "prune › keep": "kept" })
      }
    )
  })

  // ---------------------------------------------------------------------------
  // 8. Missing store
  // ---------------------------------------------------------------------------

  yield* Test.test("a direct run without a snapshot store fails every check with a clear error")(function*() {
    const spec = Test.root("nostore")(function*() {
      yield* Test.test("checks")(function*() {
        yield* TestSnapshot.check("hello")
      })
    })

    // Override the outer etest run's store back to the default reference value.
    const report = yield* Test.run(spec).pipe(
      Effect.provideService(TestSnapshot.Store, TestSnapshot.Store.defaultValue())
    )
    Assert.strictEquals(TestReport.summarize(report).failed, 1)
    Assert.includes(failureText(TestReport.test(report, ["nostore", "checks"])), "no snapshot store was provided")
  })

  // ---------------------------------------------------------------------------
  // 9. Live snapshots against this run's store
  // ---------------------------------------------------------------------------

  yield* Test.suite("live snapshots")(function*() {
    const Summary = Schema.Struct({
      name: Schema.String,
      version: Schema.Number,
      createdAt: Schema.Date
    })

    yield* Test.test("string baseline")(function*() {
      yield* TestSnapshot.check("effect/testing\nsnapshot baseline")
    })

    yield* Test.test("schema baseline")(function*() {
      yield* TestSnapshot.check(
        { name: "effect/testing", version: 1, createdAt: new Date("2026-01-02T03:04:05.000Z") },
        { schema: Summary }
      )
    })

    yield* Test.test("named baselines")(function*() {
      yield* TestSnapshot.check("first entry", { name: "alpha" })
      yield* TestSnapshot.check({ ok: true, count: 2 }, { name: "beta" })
    })

    yield* Test.test("standalone file baseline")(function*() {
      yield* TestSnapshot.check(
        JSON.stringify({ name: "effect/testing", format: "v1" }, null, 2) + "\n",
        { file: "sample.json" }
      )
    })
  })
})
