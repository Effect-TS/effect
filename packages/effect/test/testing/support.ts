// What the tests of `effect/testing` share on top of `Test.run` and
// `TestReport`: compact views of a report or of its events for one assertion
// to compare. Public API only.
import { Cause, Effect, Scheduler } from "effect"
import { Assert, type TestAnnotation } from "effect/testing"
import { type TestEvent, TestReport, type TestResult, TestTelemetry } from "effect/testing/runner"

// Only for in-memory fixtures that must reach a specific blocking point
// before a live deadline. Dispatch their finite setup via microtasks so a
// timer cannot overtake a queued fork or cooperative yield. The clock and
// the timeout itself stay live.
export const withMicrotaskScheduler = Effect.provideService(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync"))

/**
 * How each test of a report that ran ended, by its labels joined with ` › `;
 * a test that did not run is left out.
 *
 * `TestReport` has no view from labels to result tags, which lets one
 * assertion compare how a whole run ended.
 */
export const outcomes = (report: TestReport.Report): Record<string, TestResult.Result["_tag"]> =>
  Object.fromEntries(
    TestReport.tests(report).flatMap((test) =>
      test.result === undefined ? [] : [[test.labels.join(" › "), test.result._tag]]
    )
  )

/**
 * The labels of a node or an event joined with ` › `: `""` at the root. Ids
 * are hashes, so tests that compare the shape of a run name nodes by labels.
 */
export const nameOf = (node: { readonly labels: ReadonlyArray<string> }): string => node.labels.join(" › ")

/**
 * Every event as `Tag labels`, a `TestEnded` with its result:
 * `TestEnded math › adds Failed`.
 *
 * A report holds the events as data only, so this is what lets one assertion
 * compare the order a run went in.
 */
export const trace = (events: ReadonlyArray<TestEvent.Event>): ReadonlyArray<string> =>
  events.map((event) =>
    event._tag === "Discovered"
      ? "Discovered"
      : event._tag === "TestEnded"
      ? `${event._tag} ${nameOf(event)} ${event.result._tag}`
      : `${event._tag} ${nameOf(event)}`
  )

/**
 * The failure of a result that has to be one, asserting that it is.
 *
 * `TestResult` has no getter that narrows a result to its failure.
 */
export const failureOf = (result: TestResult.Result | undefined): TestResult.Failure => {
  Assert.hasTag(result, "Failed")
  return result
}

/**
 * The cause a test of a report failed with, rendered, asserting that it
 * failed.
 *
 * Neither `TestReport` nor `TestResult` renders a failure as text.
 */
export const failureText = (test: TestReport.Test | undefined): string => Cause.pretty(failureOf(test?.result).cause)

/**
 * What a test or a suite logged, as `LEVEL message` lines.
 *
 * Reads the logs captured in `TestTelemetry.logs` via `TestTelemetry.queryLogs`.
 */
export const outputOf = (
  node: { readonly annotations: TestAnnotation.AnnotationMap }
): ReadonlyArray<string> =>
  TestTelemetry.queryLogs(TestTelemetry.of(node), { last: Number.POSITIVE_INFINITY }).rows.map((entry) =>
    `${entry.severity} ${entry.text}`
  )

/**
 * What failed in a summary, in its order, as `Test math › adds`, `Suite math`
 * or `File id`.
 *
 * A failure of a summary is the failed node or file itself, so this is what
 * lets one assertion compare which ones failed.
 */
export const failed = (summary: TestReport.Summary<unknown>): ReadonlyArray<string> =>
  summary.failures.map((failure) =>
    failure._tag === "Test"
      ? `Test ${nameOf(failure.test)}`
      : failure._tag === "Suite"
      ? `Suite ${nameOf(failure.suite)}`
      : `File ${failure.file.id}`
  )

/**
 * A discovered tree (`TestEvent.Discovered`) as text, each node by its own
 * label: `{label child child}`, a suite without a label as `{ child}`, a spec
 * still to be made as `<>`, with what is not selected in parentheses.
 *
 * `TestReport.Node` is the tree with how each node went, so discovery as it
 * was reported, with its `selected` flags, is read from the events, and this
 * shows it whole.
 */
export const renderTree = (node: TestEvent.Node<unknown>, above: number = 0): string => {
  const own = node.labels.length > above ? node.labels[node.labels.length - 1] : ""
  const text = node._tag === "Test"
    ? own
    : node._tag === "Dynamic"
    ? "<>"
    : `{${[own, ...node.children.map((child) => renderTree(child, node.labels.length))].join(" ")}}`
  return node.selected ? text : `(${text})`
}

/**
 * Every node of a discovered tree (`TestEvent.Discovered`), parents first.
 *
 * `TestReport.walk` walks the tree of a report, but not a discovered tree,
 * whose `selected` flags and declared annotations some tests check.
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

export const assertFields = <A extends object>(value: A, expected: Partial<A>): void => {
  for (const key of Object.keys(expected) as Array<keyof A>) {
    Assert.equals(value[key], expected[key], String(key))
  }
}
