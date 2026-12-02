import { assert } from "@effect/vitest"

import { Context, Effect, Inspectable, Layer, Schema, Stream } from "effect"

import { Test, TestAnnotation, type TestEvent, TestExecutor } from "effect/testing"

class Counter extends Context.Service<Counter, {
  readonly id: number
}>()("Counter") {
}

// Runs specs and returns the tree they were discovered as, and how each test ended
const runOf = (spec: Test.Spec<never>) =>
  Effect.map(Stream.runCollect(TestExecutor.stream(spec)), (events) => ({
    root: events.flatMap((event) => event._tag === "Discovered" ? [event.root] : [])[0],
    ended: events.flatMap((event) => event._tag === "TestEnded" ? [event] : [])
  }))

// A discovered node by its id, labels and tags, and its children
type Shape = readonly [string, string, ReadonlyArray<string> | undefined, ReadonlyArray<Shape>]
const nodeShape = (node: TestEvent.Node): Shape => [
  node.id,
  node.labels.join(" › "),
  node._tag === "Test" ? TestAnnotation.get(node.annotations, TestAnnotation.tagged) : undefined,
  node._tag === "Suite" ? node.children.map(nodeShape) : []
]

// What a run of specs is known by, its timestamps left out
const shapeOf = (spec: Test.Spec<never>) =>
  Effect.map(runOf(spec), ({ ended, root }) => ({
    root: nodeShape(root),
    ended: ended.map(({ id, labels, result }) => ({ id, labels, result: result._tag }))
  }))

const inputs = [1, 2, 3]

const existing = Test.test("existing")(Effect.void)

// Inside a list, the services of Test.prop are inferred as any
const commutes = Test.prop("commutes")([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)

// The same suite twice, as a list and as a block
const asList = Test.suite("math")([
  Test.test("adds")(Effect.void),
  ...inputs.map((n) => Test.test(`doubles ${n}`)(Effect.void)),
  Test.suite("division")([Test.test("by zero")(Effect.void).pipe(Test.tag("edge"))]),
  commutes,
  existing
]).pipe(Test.tag("math"), Test.timeout("5 seconds"))

const asBlock = Test.suite("math")(function*() {
  yield* Test.test("adds")(Effect.void)

  for (const n of inputs) yield* Test.test(`doubles ${n}`)(Effect.void)

  yield* Test.suite("division")(function*() {
    yield* Test.test("by zero")(Effect.void).pipe(Test.tag("edge"))
  })

  yield* Test.prop("commutes")([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)

  yield* existing
}).pipe(Test.tag("math"), Test.timeout("5 seconds"))

export default Test.register(function*() {
  yield* Test.suite("Test.suite with a block")(function*() {
    yield* Test.test("builds the same tree, ids, labels and annotations as the list form")(function*() {
      const list = yield* shapeOf(asList)
      const block = yield* shapeOf(asBlock)
      assert.deepStrictEqual(block, list)
      assert.deepStrictEqual(Inspectable.toJson(asBlock), Inspectable.toJson(asList))
      assert.deepStrictEqual(block.ended.map(({ id, labels }) => [id, labels.join(" › ")]), [
        ["0", "math › adds"],
        ["1", "math › doubles 1"],
        ["2", "math › doubles 2"],
        ["3", "math › doubles 3"],
        ["4/0", "math › division › by zero"],
        ["5", "math › commutes"],
        ["6", "math › existing"]
      ])
    })

    yield* Test.test("runs the block once, when the suite is built")(function*() {
      let runs = 0
      const spec = Test.suite("s")(function*() {
        runs++

        yield* Test.test("a")(Effect.void)
      })
      assert.strictEqual(runs, 1)
      yield* runOf(spec)
      yield* runOf(spec)
      assert.strictEqual(runs, 1)
    })

    yield* Test.test("keeps the services the specs it yields need, for the suite to be provided with")(function*() {
      const read = (label: string) =>
        Test.test(label)(function*() {
          assert.strictEqual((yield* Counter).id, 1)
        })
      const spec = Test.suite("s")(function*() {
        yield* read("a")

        yield* Test.suite("nested")(function*() {
          yield* read("b")
        })
      })
      const { ended } = yield* runOf(spec.pipe(Test.provide(Layer.succeed(Counter, { id: 1 }))))
      assert.deepStrictEqual(ended.map((event) => event.result._tag), ["Succeeded", "Succeeded"])
    })

    yield* Test.test("throws when the block yields something other than a spec")(function*() {
      assert.throws(
        () =>
          Test.suite(
            "s"
          )(function*() {
            yield* Effect.void
          } as any),
        /a block yields specs and items only/
      )
    })
  })

  yield* Test.suite("items yielded in a block")(function*() {
    yield* Test.test("configure the whole suite, wherever they are yielded, hooks in the order given")(function*() {
      const log: Array<string> = []
      const note = (entry: string) => Effect.sync(() => log.push(entry))
      const { ended } = yield* runOf(
        Test.suite("s")(function*() {
          yield* Test.beforeEach(note("first"))

          yield* Test.test("a")(note("a"))

          yield* Test.tag("db")

          yield* Test.test("b")(note("b"))

          yield* Test.beforeEach(note("second"))
        })
      )
      assert.deepStrictEqual(log, ["first", "second", "a", "first", "second", "b"])
      assert.deepStrictEqual(ended.map((event) => TestAnnotation.get(event.annotations, TestAnnotation.tagged)), [
        ["db"],
        ["db"]
      ])
    })

    yield* Test.test("register's apply to every spec of the file")(function*() {
      const { ended } = yield* runOf(Test.register(function*() {
        yield* Test.tag("file")

        yield* Test.test("a")(Effect.void)
      }))
      assert.deepStrictEqual(TestAnnotation.get(ended[0].annotations, TestAnnotation.tagged), ["file"])
    })
  })

  yield* Test.suite("Test.register")(function*() {
    yield* Test.test("makes the specs of a file: what it yields, with no label, at ids from 0")(function*() {
      const specs = Test.register(function*() {
        yield* Test.test("a")(Effect.void)

        yield* Test.suite("s")(function*() {
          yield* Test.test("b")(Effect.void)
        })
      })
      assert.isTrue(Test.isRegistered(specs))
      const { ended } = yield* runOf(specs)
      assert.deepStrictEqual(ended.map(({ id, labels }) => [id, labels]), [["0", ["a"]], ["1/0", ["s", "b"]]])
    })

    yield* Test.test("a suite is not registered")(function*() {
      assert.isFalse(Test.isRegistered(Test.suite([Test.test("a")(Effect.void)])))
    })

    yield* Test.test("throws when the block yields something other than a spec")(function*() {
      assert.throws(
        () =>
          Test.register(
            function*() {
              yield* Effect.void
            } as any
          ),
        /Test.register: a block yields specs and items only/
      )
    })
  })
})
