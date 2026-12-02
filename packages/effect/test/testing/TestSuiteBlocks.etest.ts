import { assert } from "@effect/vitest"

import { Cause, Context, Effect, Exit, Inspectable, Layer, Schema, Stream } from "effect"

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

const existing = Test.test("existing", Effect.void)

// Inside a list, the services of Test.prop are inferred as any
const commutes = Test.prop("commutes", [Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)

// The same suite twice, as a list and as a block
const asList = Test.suite("math", [
  Test.test("adds", Effect.void),
  ...inputs.map((n) => Test.test(`doubles ${n}`, Effect.void)),
  Test.suite("division", [Test.test("by zero", Effect.void).pipe(Test.tag("edge"))]),
  commutes,
  existing
]).pipe(Test.tag("math"), Test.timeout("5 seconds"))

const asBlock = Test.suite("math", function*() {
  yield* Test.test("adds", Effect.void)

  for (const n of inputs) yield* Test.test(`doubles ${n}`, Effect.void)

  yield* Test.suite("division", function*() {
    yield* Test.test("by zero", Effect.void).pipe(Test.tag("edge"))
  })

  yield* Test.prop("commutes", [Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)

  yield* existing
}).pipe(Test.tag("math"), Test.timeout("5 seconds"))

// The defect an Effect died with
const defectOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "no defect"

export default Test.register(function*() {
  yield* Test.suite("Test.suite with a block", function*() {
    yield* Test.test("builds the same tree, ids, labels and annotations as the list form", function*() {
      const built = yield* asBlock
      const list = yield* shapeOf(asList)
      const block = yield* shapeOf(built)
      assert.deepStrictEqual(block, list)
      assert.deepStrictEqual(Inspectable.toJson(built), Inspectable.toJson(asList))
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

    yield* Test.test("runs the block each time the Effect runs, and the spec it built as often as asked", function*() {
      let runs = 0
      const build = Test.suite("s", function*() {
        runs++

        yield* Test.test("a", Effect.void)
      })
      assert.strictEqual(runs, 0)
      const spec = yield* build
      yield* runOf(spec)
      yield* runOf(spec)
      assert.strictEqual(runs, 1)
      yield* build
      assert.strictEqual(runs, 2)
    })

    yield* Test.test("runs the effects it yields in order, adding the specs they build", function*() {
      const spec = yield* Test.suite("s", function*() {
        const names = yield* Effect.succeed(["x", "y"])

        for (const name of names) yield* Test.test(name, Effect.void)

        yield* Effect.succeed(Test.test("returned", Effect.void))

        const nested = yield* Test.suite("nested", [Test.test("z", Effect.void)])

        assert.strictEqual((nested as Test.Labeled).label, "nested")
      })
      const { ended } = yield* runOf(spec)
      assert.deepStrictEqual(ended.map(({ labels }) => labels.join(" › ")), [
        "s › x",
        "s › y",
        "s › returned",
        "s › nested › z"
      ])
    })

    yield* Test.test("provides what building needs apart from what its tests need", function*() {
      const read = (label: string) =>
        Test.test(label, function*() {
          assert.strictEqual((yield* Counter).id, 2)
        })
      const build = Test.suite("s", function*() {
        const { id } = yield* Counter

        yield* read(`built with ${id}`)

        yield* Test.suite("nested", function*() {
          yield* read("b")
        })
      }).pipe(
        Effect.provide(Layer.succeed(Counter, { id: 1 })),
        Test.provide(Layer.succeed(Counter, { id: 2 }))
      )
      const { ended } = yield* runOf(yield* build)
      assert.deepStrictEqual(ended.map(({ labels, result }) => [labels.join(" › "), result._tag]), [
        ["s › built with 1", "Succeeded"],
        ["s › nested › b", "Succeeded"]
      ])
    })

    yield* Test.test("fails as an effect it yields fails", function*() {
      const build = Test.suite("s", function*() {
        yield* Test.test("a", Effect.void)

        yield* Effect.fail("no fixtures")
      })
      assert.strictEqual(yield* Effect.flip(build), "no fixtures")
    })

    yield* Test.test("dies when the block yields something other than a spec or an effect", function*() {
      const exit = yield* Effect.exit(Test.suite(
        "s",
        function*() {
          yield 1
        } as unknown as () => Generator<Test.Spec.Any, void, never>
      ))
      assert.match(defectOf(exit), /a block yields specs and effects only/)
    })
  })

  yield* Test.suite("Test.register", function*() {
    yield* Test.test("builds the specs of a file: what it yields, with no label, at ids from 0", function*() {
      const specs = Test.register(function*() {
        yield* Test.test("a", Effect.void)

        yield* Test.suite("s", function*() {
          yield* Test.test("b", Effect.void)
        })
      })
      assert.isTrue(Test.isRegistered(specs))
      const { ended } = yield* runOf(yield* specs.build)
      assert.deepStrictEqual(ended.map(({ id, labels }) => [id, labels]), [["0", ["a"]], ["1/0", ["s", "b"]]])
    })

    yield* Test.test("a suite is not registered", function*() {
      assert.isFalse(Test.isRegistered(Test.suite([Test.test("a", Effect.void)])))
    })

    yield* Test.test("dies when the block yields something other than a spec or an effect", function*() {
      const specs = Test.register(
        function*() {
          yield 1
        } as unknown as () => Generator<Test.Spec<never>, void, never>
      )
      assert.match(defectOf(yield* Effect.exit(specs.build)), /Test.register: a block yields specs and effects only/)
    })
  })
})
