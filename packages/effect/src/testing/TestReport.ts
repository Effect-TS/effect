/**
 * What a run of specs in this process reported, as data: the tree as it ran,
 * with each test's result and each suite's failure and output, and its
 * summary. `Test.run` runs specs and returns their report, and
 * {@link fromEvents} builds one from the events of a run (`TestEvent.Event`).
 *
 * **Example** (Reading a report)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestReport } from "effect/testing"
 *
 * const program = Effect.gen(function*() {
 *   const report = yield* Test.run(Test.suite("math")([Test.test("adds")(Effect.void)]))
 *   const adds = TestReport.test(report, ["math", "adds"])
 *   adds?.result?._tag // => "Succeeded"
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import type * as Duration from "../Duration.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import type * as TestEvent from "./TestEvent.ts"
import * as TestExecutor from "./TestExecutor.ts"
import type * as TestFailure from "./TestFailure.ts"
import type * as TestResult from "./TestResult.ts"

/**
 * What a run of specs reported.
 *
 * **Details**
 *
 * - `summary`: how many tests passed, failed and were ignored, and every
 *   failure (`TestExecutor.Summary`).
 * - `root`: the tree as it ran, with what dynamic specs made in their place.
 *   A dynamic spec that made nothing is not in it.
 * - `tests`: every test of the tree, in its order.
 * - `events`: every event of the run, in order.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Report {
  readonly summary: TestExecutor.Summary
  readonly root: Node
  readonly tests: ReadonlyArray<Test>
  readonly events: ReadonlyArray<TestEvent.Event>
}

/**
 * A suite or a test of a {@link Report}.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Node = Suite | Test

/**
 * A suite of a {@link Report}: its `id` and `labels`, as its events carry
 * them, why it failed, when it did (`TestEvent.SuiteFailed`, every failure
 * combined), what it recorded (`TestEvent.SuiteEnded`), such as its output,
 * and its children in order.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Suite {
  readonly _tag: "Suite"
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly failure: Cause.Cause<TestFailure.TestFailure> | undefined
  readonly annotations: TestAnnotation.AnnotationMap
  readonly children: ReadonlyArray<Node>
}

/**
 * A test of a {@link Report}: its `id` and `labels`, how it ended, which is
 * `undefined` when it did not run (the selection left it out, or the run
 * bailed before it), how long it took, and its annotations: those it ended
 * with, or those it was declared with when it did not run.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Test {
  readonly _tag: "Test"
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly result: TestResult.Result | undefined
  readonly duration: Duration.Duration | undefined
  readonly annotations: TestAnnotation.AnnotationMap
}

// `node` with the node of the same id as `replacement` replaced by it
const replaceNode = (node: TestEvent.Node, replacement: TestEvent.Node): TestEvent.Node => {
  if (node.id === replacement.id) return replacement
  if (node._tag !== "Suite") return node
  const isAbove = node.id === "" || replacement.id.startsWith(`${node.id}/`)
  return isAbove ? { ...node, children: node.children.map((child) => replaceNode(child, replacement)) } : node
}

const emptyRoot: TestEvent.Node = { _tag: "Suite", id: "", labels: [], selected: true, children: [] }

/**
 * The report of a run, from its events, in the order they happened.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const fromEvents = (events: Iterable<TestEvent.Event>): Report => {
  const all = Array.from(events)
  let tree: TestEvent.Node | undefined
  const ended = new Map<string, TestEvent.TestEnded>()
  const failures = new Map<string, Cause.Cause<TestFailure.TestFailure>>()
  const recorded = new Map<string, TestAnnotation.AnnotationMap>()
  for (const event of all) {
    switch (event._tag) {
      case "Discovered":
        // the first is the whole tree; a later one, what a dynamic spec made, in its place
        tree = tree === undefined ? event.root : replaceNode(tree, event.root)
        break
      case "TestEnded":
        ended.set(event.id, event)
        break
      case "SuiteFailed": {
        const failure = failures.get(event.id)
        failures.set(event.id, failure === undefined ? event.cause : Cause.combine(failure, event.cause))
        break
      }
      case "SuiteEnded":
        recorded.set(event.id, event.annotations)
        break
    }
  }
  const tests: Array<Test> = []
  const toNode = (node: TestEvent.Node): Node | undefined => {
    switch (node._tag) {
      case "Test": {
        const end = ended.get(node.id)
        const test: Test = {
          _tag: "Test",
          id: node.id,
          labels: node.labels,
          result: end?.result,
          duration: end?.duration,
          annotations: end?.annotations ?? node.annotations
        }
        tests.push(test)
        return test
      }
      case "Suite":
        return {
          _tag: "Suite",
          id: node.id,
          labels: node.labels,
          failure: failures.get(node.id),
          annotations: recorded.get(node.id) ?? TestAnnotation.empty,
          children: node.children.flatMap((child) => toNode(child) ?? [])
        }
      case "Dynamic":
        return undefined
    }
  }
  const root = toNode(tree ?? emptyRoot) ?? toNode(emptyRoot)!
  return { summary: TestExecutor.summarizeAll(all), root, tests, events: all }
}

/**
 * Every node of a report's tree, each suite before its children, in the
 * order of the tree.
 *
 * **Example** (The suites that failed)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestReport } from "effect/testing"
 *
 * const program = Effect.gen(function*() {
 *   const report = yield* Test.run(Test.suite("math")([Test.test("adds")(Effect.void)]))
 *   const failed = Array.from(TestReport.walk(report)).filter((node) =>
 *     node._tag === "Suite" && node.failure !== undefined
 *   )
 * })
 * ```
 *
 * @stability unstable
 * @category getters
 * @since 4.1.8
 */
export const walk = (self: Report): Iterable<Node> => ({
  *[Symbol.iterator]() {
    const visit = function*(node: Node): Generator<Node> {
      yield node
      if (node._tag === "Suite") { for (const child of node.children) yield* visit(child) }
    }
    yield* visit(self.root)
  }
})

// Whether `node` is the one `idOrLabels` names: a string is an id, and an
// array the labels of the node, all of them, in order
const isNamed = (node: Node, idOrLabels: string | ReadonlyArray<string>): boolean =>
  typeof idOrLabels === "string"
    ? node.id === idOrLabels
    : node.labels.length === idOrLabels.length && node.labels.every((label, index) => label === idOrLabels[index])

/**
 * The test of a report with this id, such as `"0/1"`, or with these labels,
 * all of them in order, such as `["math", "adds"]`; `undefined` when there is
 * none.
 *
 * @stability unstable
 * @category getters
 * @since 4.1.8
 */
export const test = (self: Report, idOrLabels: string | ReadonlyArray<string>): Test | undefined =>
  self.tests.find((test) => isNamed(test, idOrLabels))

/**
 * The suite of a report with this id, or with these labels, all of them in
 * order; `undefined` when there is none. The root suite's id is `""`.
 *
 * @stability unstable
 * @category getters
 * @since 4.1.8
 */
export const suite = (self: Report, idOrLabels: string | ReadonlyArray<string>): Suite | undefined => {
  for (const node of walk(self)) {
    if (node._tag === "Suite" && isNamed(node, idOrLabels)) return node
  }
  return undefined
}
