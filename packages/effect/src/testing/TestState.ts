/**
 * The state of a run of test files, as its events build it: each file, and
 * the suites and tests in it, with their status, result and timing.
 *
 * **Details**
 *
 * - {@link update} adds a `TestEvent.RunEvent` to a {@link State}; folding
 *   the events of a run from {@link empty} gives its state at any point, for
 *   any view to show: what will run, what has run, what is running, and since
 *   when. It is a pure function of the events, which carry when they
 *   happened, so a run replays to the same state.
 * - A state is immutable: an update copies the file the event is about, and
 *   shares the rest.
 * - Ids are positions in a file, so the suites around a test are the suites
 *   whose ids its id starts with.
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
import type * as TestResult from "./TestResult.ts"

/**
 * A test of a file.
 *
 * **Details**
 *
 * - `status` is `"pending"` from when it is discovered (`TestEvent.Discovered`)
 *   until it starts, `"running"` until it ends, then how it ended. A test the
 *   run did not select is `"excluded"`, and a selected test still pending
 *   when its file ends was `"skipped"`: the run bailed or stopped before
 *   reaching it.
 * - `annotations` are those of its latest event, read with `codecFor`, the
 *   codec they crossed with (`TestAnnotation.decode`).
 * - `startedAt` is undefined for a test that ended without running, because
 *   setup above it failed.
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
 * was `"skipped"`.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Suite {
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly status: "pending" | "excluded" | "running" | "ended" | "failed" | "skipped"
  readonly failure: Cause.Cause<unknown> | undefined
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
}

/**
 * A file of a run.
 *
 * **Details**
 *
 * - `status` is `"queued"` from when the run lists it (`TestEvent.RunStarted`)
 *   until it starts, `"running"` until it ends, then `"failed"` when a test
 *   or suite in it failed or the file itself did, and `"passed"` otherwise. A
 *   file still queued when the run ends was `"skipped"`: the run bailed
 *   before starting it.
 * - `failure` is the cause the file failed with (`TestEvent.FileFailed`).
 * - `root` is the tree of its suites and tests (`TestEvent.Discovered`),
 *   once its run reported it, for a view to nest them; `suites` and `tests`
 *   hold how each of them is going, by id, in the order of the tree.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface File {
  readonly file: string
  readonly project: string | undefined
  readonly status: "queued" | "running" | "passed" | "failed" | "skipped"
  readonly failure: Cause.Cause<unknown> | undefined
  readonly root: TestEvent.Node<TestAnnotation.Encoded> | undefined
  readonly suites: ReadonlyMap<string, Suite>
  readonly tests: ReadonlyMap<string, Test>
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
}

/**
 * The state of a run: its files, in the order the run lists them, or in the
 * order they started when it does not, and when the run started and ended.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface State {
  readonly files: ReadonlyMap<string, File>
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
  files: new Map(state.files).set(file.file, file)
})

const makeFile = (file: string, project: string | undefined, startedAt: number | undefined): File => ({
  file,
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
const fileOf = (state: State, file: string, timestamp: number): File =>
  state.files.get(file) ?? makeFile(file, undefined, timestamp)

const updateSuite = (file: File, suite: Suite): File => ({ ...file, suites: new Map(file.suites).set(suite.id, suite) })

const updateTest = (file: File, test: Test): File => ({ ...file, tests: new Map(file.tests).set(test.id, test) })

const onFileEvent = (file: File, { codecFor, event }: TestEvent.FileEvent): File => {
  switch (event._tag) {
    case "Discovered": {
      const suites = new Map(file.suites)
      const tests = new Map(file.tests)
      const add = (node: TestEvent.Node<TestAnnotation.Encoded>): void => {
        const status = node.selected ? "pending" : "excluded"
        if (node._tag === "Test") {
          tests.set(node.id, {
            id: node.id,
            labels: node.labels,
            status,
            result: undefined,
            annotations: node.annotations,
            codecFor,
            startedAt: undefined,
            endedAt: undefined,
            duration: undefined
          })
          return
        }
        suites.set(node.id, {
          id: node.id,
          labels: node.labels,
          status,
          failure: undefined,
          startedAt: undefined,
          endedAt: undefined
        })
        node.children.forEach(add)
      }
      add(event.root)
      return { ...file, root: event.root, suites, tests }
    }
    case "SuiteStarted":
      return updateSuite(file, {
        id: event.id,
        labels: event.labels,
        status: "running",
        failure: undefined,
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
        files: new Map(event.files.map(({ file, project }) => [file, makeFile(file, project, undefined)])),
        startedAt: event.timestamp,
        endedAt: undefined
      }
    case "FileStarted":
      return updateFile(state, makeFile(event.file, event.project, event.timestamp))
    case "FileEvent":
      return updateFile(state, onFileEvent(fileOf(state, event.file, event.event.timestamp), event))
    case "FileFailed":
      return updateFile(state, {
        ...fileOf(state, event.file, event.timestamp),
        status: "failed",
        failure: event.cause
      })
    case "FileEnded": {
      const file = fileOf(state, event.file, event.timestamp)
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
            ([path, file]) => [path, file.status === "queued" ? { ...file, status: "skipped" } : file]
          )
        ),
        startedAt: state.startedAt,
        endedAt: event.timestamp
      }
  }
}
