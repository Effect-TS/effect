// What the tests of `effect/testing` share on top of `Test.run` and
// `TestReport`: compact views of a report or of its events for one assertion
// to compare. Public API only.
import { assert } from "@effect/vitest"
import { Cause, Effect } from "effect"
import { TestAnnotation, type TestEvent, TestFailure, type TestReport, type TestResult } from "effect/testing"

/**
 * How each test of a report that ran ended, by its labels joined with ` › `;
 * a test that did not run is left out.
 *
 * `TestReport` has no view from labels to result tags, which lets one
 * assertion compare how a whole run ended.
 */
export const outcomes = (report: TestReport.Report): Record<string, TestResult.Result["_tag"]> =>
  Object.fromEntries(
    report.tests.flatMap((test) => test.result === undefined ? [] : [[test.labels.join(" › "), test.result._tag]])
  )

/**
 * Every event as `Tag id`, a `TestEnded` with its result: `TestEnded 0/1 Failed`.
 *
 * A report holds the events as data only, so this is what lets one assertion
 * compare the order a run went in.
 */
export const trace = (events: ReadonlyArray<TestEvent.Event>): ReadonlyArray<string> =>
  events.map((event) =>
    event._tag === "Discovered"
      ? "Discovered"
      : event._tag === "TestEnded"
      ? `${event._tag} ${event.id} ${event.result._tag}`
      : `${event._tag} ${event.id}`
  )

/**
 * The failure of a result that has to be one, asserting that it is.
 *
 * `TestResult` has no getter that narrows a result to its failure.
 */
export const failureOf = (result: TestResult.Result | undefined): TestResult.Failure => {
  assert.strictEqual(result?._tag, "Failed")
  return result as TestResult.Failure
}

/**
 * The cause a test of a report failed with, rendered, asserting that it
 * failed.
 *
 * Neither `TestReport` nor `TestResult` renders a failure as text.
 */
export const failureText = (test: TestReport.Test | undefined): string => {
  const cause = failureOf(test?.result).cause
  const items = TestFailure.failures(cause)
  return items.length === 0 ? Cause.pretty(cause) : items.map(TestFailure.message).join("\n")
}

/**
 * What a test or a suite logged, as `LEVEL message` lines.
 *
 * Output is one annotation among others (`TestAnnotation.output`), with no
 * view of it as text.
 */
export const outputOf = (
  node: { readonly annotations: TestAnnotation.AnnotationMap }
): ReadonlyArray<string> =>
  TestAnnotation.get(node.annotations, TestAnnotation.output).map((entry) => `${entry.level} ${entry.message}`)

/**
 * A discovered tree (`TestEvent.Discovered`) as text: `{id child child}`, a
 * spec still to be made as `<id>`, with what is not selected in parentheses.
 *
 * `TestReport.Node` is the tree as it ran, without dynamic placeholders or
 * selection, so discovery is read from the events, and this shows it whole.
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
 * Every node of a discovered tree (`TestEvent.Discovered`), parents first.
 *
 * `TestReport` flattens the tree as it ran into its tests, but not a
 * discovered tree, whose `selected` flags and declared annotations some tests
 * check.
 */
export const nodesOf = <A>(node: TestEvent.Node<A>): ReadonlyArray<TestEvent.Node<A>> =>
  node._tag === "Suite" ? [node, ...node.children.flatMap(nodesOf)] : [node]

/**
 * A list of notes that hooks, layers and bodies add to, to assert on the
 * order things ran in.
 *
 * Nothing in a report says when a hook, a layer or a body ran.
 */
export const makeNotes = () => {
  const notes: Array<string> = []
  return {
    notes,
    note: (text: string): Effect.Effect<void> => Effect.sync(() => void notes.push(text))
  }
}
