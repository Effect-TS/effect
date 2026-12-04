/**
 * The state of a run of test files, as its events build it: each file, and the
 * suites and tests in it, with their status, result and timing. {@link update}
 * is a pure function of the events, so any view can fold them, and a run
 * replays to the same state.
 *
 * **Example** (The state of a run as it goes)
 *
 * ```ts
 * import { Stream } from "effect"
 * import { type TestEvent, TestState } from "effect/testing"
 *
 * declare const events: Stream.Stream<TestEvent.RunEvent>
 *
 * const states = Stream.scan(events, TestState.empty, TestState.update)
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import type * as Cause from "../Cause.ts"
import type * as Duration from "../Duration.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import type * as TestAnnotation from "./TestAnnotation.ts"
import type * as TestEvent from "./TestEvent.ts"
import type * as TestFailure from "./TestFailure.ts"
import type * as TestResult from "./TestResult.ts"

/**
 * A test of a file.
 *
 * **Details**
 *
 * `status` is `"pending"` once discovered, `"running"` once started, then how
 * it ended. A test the run did not select is `"excluded"`, and one still
 * pending when its file ends is `"skipped"`. `annotations` are read with
 * `codecFor`, the codec they crossed with.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Test {
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly status: "pending" | "excluded" | "running" | "passed" | "failed" | "ignored" | "skipped"
  readonly result: TestResult.Result | undefined
  readonly annotations: TestAnnotation.Encoded
  readonly codecFor: RpcSerialization.CodecFor
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
  readonly duration: Duration.Duration | undefined
}

/**
 * A suite of a file: `"pending"` from when it is discovered until it starts,
 * `"running"` until it ends, or `"failed"` when it failed as a whole
 * (`TestEvent.SuiteFailed`), with `failure` as the cause. A suite the run
 * did not select is `"excluded"`, and one still pending when its file ends
 * was `"skipped"`. `annotations` are what was recorded on it once it ended,
 * such as what its `shared` layer and `beforeAll` hooks logged, read with
 * `TestAnnotation.decode` and `codecFor`.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Suite {
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly status: "pending" | "excluded" | "running" | "ended" | "failed" | "skipped"
  readonly failure: Cause.Cause<TestFailure.TestFailure> | undefined
  readonly annotations: TestAnnotation.Encoded
  readonly codecFor: RpcSerialization.CodecFor
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
}

/**
 * A file of a run.
 *
 * **Details**
 *
 * `status` is `"queued"` until the file starts, `"running"` until it ends, then
 * `"failed"` or `"passed"`; a file the run never started is `"skipped"`. `job`
 * is the position of its job in the run, and `id` and `file` its entry. `root`
 * is the tree of its suites and tests once discovered, and `suites` and `tests`
 * hold how each is going, by id, in the order of the tree.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface File {
  readonly job: number
  readonly id: string
  readonly file: string | undefined
  readonly project: string | undefined
  readonly status: "queued" | "running" | "passed" | "failed" | "skipped"
  readonly failure: Cause.Cause<TestFailure.TestFailure> | undefined
  readonly root: TestEvent.Node<TestAnnotation.Encoded> | undefined
  readonly suites: ReadonlyMap<string, Suite>
  readonly tests: ReadonlyMap<string, Test>
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
}

/**
 * The state of a run: its files by job, in the order the run lists them, or
 * in the order they started when it does not, and when the run started and
 * ended.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface State {
  readonly files: ReadonlyMap<number, File>
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
}

/**
 * The state of a run before anything happened.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const empty: State = { files: new Map(), startedAt: undefined, endedAt: undefined }

const statusOf = (result: TestResult.Result): Test["status"] =>
  result._tag === "Succeeded" ? "passed" : result._tag === "Ignored" ? "ignored" : "failed"

const updateFile = (state: State, file: File): State => ({
  ...state,
  files: new Map(state.files).set(file.job, file)
})

const makeFile = (
  job: number,
  entry: { readonly id: string; readonly file?: string | undefined },
  project: string | undefined,
  startedAt: number | undefined
): File => ({
  job,
  id: entry.id,
  file: entry.file,
  project,
  status: startedAt === undefined ? "queued" : "running",
  failure: undefined,
  root: undefined,
  suites: new Map(),
  tests: new Map(),
  startedAt,
  endedAt: undefined
})

// The file an event is about, started implicitly when its FileStarted was not seen
const fileOf = (state: State, event: { readonly job: number; readonly id: string }, timestamp: number): File =>
  state.files.get(event.job) ?? makeFile(event.job, event, undefined, timestamp)

const updateSuite = (file: File, suite: Suite): File => ({ ...file, suites: new Map(file.suites).set(suite.id, suite) })

const updateTest = (file: File, test: Test): File => ({ ...file, tests: new Map(file.tests).set(test.id, test) })

// `node` with the node of the same id as `replacement` replaced by it
const replaceNode = (
  node: TestEvent.Node<TestAnnotation.Encoded>,
  replacement: TestEvent.Node<TestAnnotation.Encoded>
): TestEvent.Node<TestAnnotation.Encoded> => {
  if (node.id === replacement.id) return replacement
  if (node._tag !== "Suite") return node
  const isAbove = node.id === "" || replacement.id.startsWith(`${node.id}/`)
  return isAbove ? { ...node, children: node.children.map((child) => replaceNode(child, replacement)) } : node
}

const onFileEvent = (file: File, { codecFor, event }: TestEvent.FileEvent): File => {
  switch (event._tag) {
    case "Discovered": {
      // the first is the whole tree; a later one, what a dynamic spec made, in its place
      const root = file.root === undefined ? event.root : replaceNode(file.root, event.root)
      const suites = new Map<string, Suite>()
      const tests = new Map<string, Test>()
      // in the order of the tree, keeping how each suite and test outside the new nodes is going
      const add = (node: TestEvent.Node<TestAnnotation.Encoded>, isNew: boolean): void => {
        // a spec still to be made has no status: what it makes will
        if (node._tag === "Dynamic") return
        const status = node.selected ? "pending" : "excluded"
        if (node._tag === "Test") {
          const test = isNew ? undefined : file.tests.get(node.id)
          tests.set(
            node.id,
            test ?? {
              id: node.id,
              labels: node.labels,
              status,
              result: undefined,
              annotations: node.annotations,
              codecFor,
              startedAt: undefined,
              endedAt: undefined,
              duration: undefined
            }
          )
          return
        }
        const suite = isNew ? undefined : file.suites.get(node.id)
        suites.set(
          node.id,
          suite ?? {
            id: node.id,
            labels: node.labels,
            status,
            failure: undefined,
            annotations: {},
            codecFor,
            startedAt: undefined,
            endedAt: undefined
          }
        )
        for (const child of node.children) add(child, isNew || child === event.root)
      }
      add(root, root === event.root)
      return { ...file, root, suites, tests }
    }
    case "SuiteStarted":
      return updateSuite(file, {
        id: event.id,
        labels: event.labels,
        status: "running",
        failure: undefined,
        annotations: {},
        codecFor,
        startedAt: event.timestamp,
        endedAt: undefined
      })
    case "SuiteEnded": {
      const suite = file.suites.get(event.id)
      return updateSuite(file, {
        id: event.id,
        labels: event.labels,
        status: suite?.status === "failed" ? "failed" : "ended",
        failure: suite?.failure,
        annotations: event.annotations,
        codecFor,
        startedAt: suite?.startedAt,
        endedAt: event.timestamp
      })
    }
    case "SuiteFailed": {
      const suite = file.suites.get(event.id)
      return {
        ...updateSuite(file, {
          id: event.id,
          labels: event.labels,
          status: "failed",
          failure: event.cause,
          annotations: suite?.annotations ?? {},
          codecFor,
          startedAt: suite?.startedAt,
          endedAt: suite?.endedAt
        }),
        status: "failed"
      }
    }
    case "TestStarted":
      return updateTest(file, {
        id: event.id,
        labels: event.labels,
        status: "running",
        result: undefined,
        annotations: event.annotations,
        codecFor,
        startedAt: event.timestamp,
        endedAt: undefined,
        duration: undefined
      })
    case "TestEnded": {
      const status = statusOf(event.result)
      const updated = updateTest(file, {
        id: event.id,
        labels: event.labels,
        status,
        result: event.result,
        annotations: event.annotations,
        codecFor,
        startedAt: file.tests.get(event.id)?.startedAt,
        endedAt: event.timestamp,
        duration: event.duration
      })
      return status === "failed" ? { ...updated, status: "failed" } : updated
    }
  }
}

// What was still pending when its file ended was skipped
const skipPending = <A extends { readonly status: string }>(entries: ReadonlyMap<string, A>): ReadonlyMap<string, A> =>
  new Map(
    Array.from(entries, ([id, entry]) => [id, entry.status === "pending" ? { ...entry, status: "skipped" } : entry])
  )

/**
 * Adds an event of a run to its state.
 *
 * @stability unstable
 * @category updating
 * @since 4.1.8
 */
export const update = (state: State, event: TestEvent.RunEvent): State => {
  switch (event._tag) {
    case "RunStarted":
      return {
        files: new Map(event.jobs.map((entry, job) => [job, makeFile(job, entry, entry.project, undefined)])),
        startedAt: event.timestamp,
        endedAt: undefined
      }
    case "FileStarted":
      return updateFile(state, makeFile(event.job, event, event.project, event.timestamp))
    case "FileEvent":
      return updateFile(state, onFileEvent(fileOf(state, event, event.event.timestamp), event))
    case "FileFailed":
      return updateFile(state, {
        ...fileOf(state, event, event.timestamp),
        status: "failed",
        failure: event.cause
      })
    case "FileEnded": {
      const file = fileOf(state, event, event.timestamp)
      return updateFile(state, {
        ...file,
        status: file.status === "failed" ? "failed" : "passed",
        suites: skipPending(file.suites),
        tests: skipPending(file.tests),
        endedAt: event.timestamp
      })
    }
    case "RunEnded":
      return {
        files: new Map(
          Array.from(
            state.files,
            ([job, file]) => [job, file.status === "queued" ? { ...file, status: "skipped" } : file]
          )
        ),
        startedAt: state.startedAt,
        endedAt: event.timestamp
      }
  }
}

/**
 * Something that failed in a run: a test, a suite that failed as a whole, or a
 * file that could not run to its end, with the file it is in.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export type Failure =
  | { readonly _tag: "Test"; readonly file: File; readonly test: Test }
  | { readonly _tag: "Suite"; readonly file: File; readonly suite: Suite }
  | { readonly _tag: "File"; readonly file: File }

/**
 * The counts of a run, and what failed.
 *
 * **Details**
 *
 * - `passed`, `ignored`, `skipped` and `excluded` count tests by status.
 * - `failed` counts failed tests, suites that failed as a whole, and files
 *   that could not run to their end. `failures` holds each of them, file by
 *   file.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export interface Summary {
  readonly passed: number
  readonly failed: number
  readonly ignored: number
  readonly skipped: number
  readonly excluded: number
  readonly failures: ReadonlyArray<Failure>
}

/**
 * The summary of a run in the state it is in.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export const summarize = (state: State): Summary => {
  let passed = 0
  let ignored = 0
  let skipped = 0
  let excluded = 0
  const failures: Array<Failure> = []
  for (const file of state.files.values()) {
    for (const test of file.tests.values()) {
      switch (test.status) {
        case "passed":
          passed++
          break
        case "ignored":
          ignored++
          break
        case "skipped":
          skipped++
          break
        case "excluded":
          excluded++
          break
        case "failed":
          failures.push({ _tag: "Test", file, test })
          break
      }
    }
    for (const suite of file.suites.values()) {
      if (suite.status === "failed") failures.push({ _tag: "Suite", file, suite })
    }
    if (file.failure !== undefined) failures.push({ _tag: "File", file })
  }
  return { passed, failed: failures.length, ignored, skipped, excluded, failures }
}
