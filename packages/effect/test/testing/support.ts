// What the tests of `effect/testing` share: running specs with the executor
// and reading what the run reported. Public API only.
import { assert } from "@effect/vitest"
import { Cause, Effect } from "effect"
import { type Test, TestAnnotation, type TestEvent, TestExecutor, type TestResult } from "effect/testing"

/**
 * What a run of specs reported.
 */
export interface Run {
  readonly summary: TestExecutor.Summary
  readonly events: ReadonlyArray<TestEvent.Event>
  /** every event as `Tag id`, a `TestEnded` with its result: `TestEnded 0/1 Failed` */
  readonly trace: ReadonlyArray<string>
  /** the tree as last discovered */
  readonly root: TestEvent.Node
  /** how each test ended, in the order they ended */
  readonly tests: ReadonlyArray<TestEvent.TestEnded>
}

const describeEvent = (event: TestEvent.Event): string =>
  event._tag === "Discovered"
    ? "Discovered"
    : event._tag === "TestEnded"
    ? `${event._tag} ${event.id} ${event.result._tag}`
    : `${event._tag} ${event.id}`

/**
 * Runs specs with `TestExecutor.run` and collects what it reported.
 */
export const runSpec = Effect.fnUntraced(function*(
  spec: Test.Spec<never> | { readonly [name: string]: Test.Spec<never> },
  options?: TestExecutor.RunOptions & TestExecutor.ServicesOptions
) {
  const events: Array<TestEvent.Event> = []
  const summary = yield* TestExecutor.run(spec, {
    ...options,
    onEvent: (event) => Effect.sync(() => void events.push(event))
  })
  const discovered = events.filter((event) => event._tag === "Discovered")
  const run: Run = {
    summary,
    events,
    trace: events.map(describeEvent),
    root: discovered[discovered.length - 1]?.root as TestEvent.Node,
    tests: events.filter((event) => event._tag === "TestEnded")
  }
  return run
})

/**
 * How each test of a run ended, by its labels joined with ` › `.
 */
export const outcomes = (run: Run): Record<string, TestResult.Result["_tag"]> =>
  Object.fromEntries(run.tests.map((test) => [test.labels.join(" › "), test.result._tag]))

/**
 * How the test with this id, or with this last label, ended.
 */
export const testOf = (run: Run, idOrLabel: string): TestEvent.TestEnded => {
  const test = run.tests.find((test) => test.id === idOrLabel || test.labels[test.labels.length - 1] === idOrLabel)
  assert.isDefined(test, `no test "${idOrLabel}" ended`)
  return test!
}

/**
 * The event of this tag for the suite with this id.
 */
export const suiteOf = <Tag extends "SuiteStarted" | "SuiteEnded" | "SuiteFailed">(
  run: Run,
  tag: Tag,
  id: string
): Extract<TestEvent.Event, { readonly _tag: Tag }> => {
  const event = run.events.find((event) => event._tag === tag && event.id === id)
  assert.isDefined(event, `no ${tag} of the suite "${id}"`)
  return event as Extract<TestEvent.Event, { readonly _tag: Tag }>
}

/**
 * The failure of a result that has to be one.
 */
export const failureOf = (result: TestResult.Result): TestResult.Failure => {
  assert.strictEqual(result._tag, "Failed")
  return result as TestResult.Failure
}

/**
 * The cause a test failed with, rendered.
 */
export const failureText = (run: Run, idOrLabel: string): string =>
  Cause.pretty(failureOf(testOf(run, idOrLabel).result).cause)

/**
 * What a test or a suite logged, as `LEVEL message` lines.
 */
export const outputOf = (
  event: { readonly annotations: TestAnnotation.AnnotationMap }
): ReadonlyArray<string> =>
  TestAnnotation.get(event.annotations, TestAnnotation.output).map((entry) => `${entry.level} ${entry.message}`)

/**
 * A discovered tree as text: `{id child child}`, a spec still to be made as
 * `<id>`, with what is not selected in parentheses.
 */
export const renderTree = (node: TestEvent.Node<unknown>): string => {
  const text = node._tag === "Test"
    ? node.id
    : node._tag === "Dynamic"
    ? `<${node.id}>`
    : `{${[node.id, ...node.children.map(renderTree)].join(" ")}}`
  return node.selected ? text : `(${text})`
}

/**
 * Every node of a discovered tree, parents first.
 */
export const nodesOf = <A>(node: TestEvent.Node<A>): ReadonlyArray<TestEvent.Node<A>> =>
  node._tag === "Suite" ? [node, ...node.children.flatMap(nodesOf)] : [node]

/**
 * A list of notes that hooks, layers and bodies add to, to assert on the
 * order things ran in.
 */
export const makeNotes = () => {
  const notes: Array<string> = []
  return {
    notes,
    note: (text: string): Effect.Effect<void> => Effect.sync(() => void notes.push(text))
  }
}
