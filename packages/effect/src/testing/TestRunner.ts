/**
 * Runs test files on the workers of a `TestRpc.Client`, and merges what they
 * report into one stream.
 *
 * **Details**
 *
 * - {@link stream} runs files and reports each one's events in a
 *   {@link FileEvent}, between a {@link FileStarted} and a {@link FileEnded}.
 *   A file that can't be loaded, or whose worker fails, reports a
 *   {@link FileFailed}.
 * - {@link run} runs files and returns a {@link Summary}.
 * - {@link list} lists the suites and tests of files without running them.
 * - Where files run is the `TestRpc.Client` provided:
 *   `TestRpc.layerClientInProcess` runs them in the same process, and
 *   `TestRpc.layerClient` over `RpcClient.layerProtocolWorker` on a pool of
 *   workers.
 *
 * **Example** (Running files in the same process)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { Test, TestRpc, TestRunner } from "effect/testing"
 *
 * const files = {
 *   "math.ts": { adds: Test.test("adds", () => {}) }
 * }
 *
 * const loader = Layer.succeed(
 *   TestRpc.Loader,
 *   TestRpc.Loader.of({ load: (file) => Effect.succeed(files[file as keyof typeof files]) })
 * )
 *
 * const program = TestRunner.run(["math.ts"]).pipe(
 *   Effect.provide(TestRpc.layerClientInProcess.pipe(Layer.provide(loader)))
 * )
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Effect from "../Effect.ts"
import type * as RpcClientError from "../rpc/RpcClientError.ts"
import * as Schema from "../Schema.ts"
import * as Stream from "../Stream.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestRpc from "./TestRpc.ts"

// -----------------------------------------------------------------------------
// Events
// -----------------------------------------------------------------------------

/**
 * A file started running.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileStarted = Schema.TaggedStruct("FileStarted", { file: Schema.String })

/**
 * A file started running.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileStarted = typeof FileStarted.Type

/**
 * What a file reported while it ran. Ids in `event` are positions in the
 * file, so `file` and the id together name a suite or a test.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileEvent = Schema.TaggedStruct("FileEvent", { file: Schema.String, event: TestExecutor.Event })

/**
 * What a file reported while it ran.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileEvent = typeof FileEvent.Type

/**
 * A file could not run to its end: it could not be loaded, or its worker
 * failed. Whatever it reported before stays reported.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileFailed = Schema.TaggedStruct("FileFailed", {
  file: Schema.String,
  cause: Schema.Cause(Schema.Defect({ includeStack: true }), Schema.Defect({ includeStack: true }))
})

/**
 * A file could not run to its end.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileFailed = typeof FileFailed.Type

/**
 * A file stopped running, after it ended or failed. Every {@link FileStarted}
 * has one.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileEnded = Schema.TaggedStruct("FileEnded", { file: Schema.String })

/**
 * A file stopped running.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileEnded = typeof FileEnded.Type

/**
 * What happens while files run.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const Event = Schema.Union([FileStarted, FileEvent, FileFailed, FileEnded])

/**
 * What happens while files run.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type Event = typeof Event.Type

// -----------------------------------------------------------------------------
// Summary
// -----------------------------------------------------------------------------

/**
 * The counts of a run of files, and what failed.
 *
 * **Details**
 *
 * `failed` counts failed tests and suites, as `TestExecutor.Summary` does, and
 * files that failed ({@link FileFailed}). `failures` holds each of them.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export const Summary = Schema.Struct({
  passed: Schema.Number,
  failed: Schema.Number,
  ignored: Schema.Number,
  failures: Schema.Array(Schema.Union([FileEvent, FileFailed]))
})

/**
 * The counts of a run of files, and what failed.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export type Summary = typeof Summary.Type

/**
 * The summary of a run before anything ran.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export const emptySummary: Summary = { passed: 0, failed: 0, ignored: 0, failures: [] }

/**
 * Adds an event to a summary.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export const summarize = (summary: Summary, event: Event): Summary => {
  switch (event._tag) {
    case "FileEvent": {
      const counted = TestExecutor.summarize(TestExecutor.emptySummary, event.event)
      return {
        passed: summary.passed + counted.passed,
        failed: summary.failed + counted.failed,
        ignored: summary.ignored + counted.ignored,
        failures: counted.failures.length === 0 ? summary.failures : [...summary.failures, event]
      }
    }
    case "FileFailed":
      return { ...summary, failed: summary.failed + 1, failures: [...summary.failures, event] }
    default:
      return summary
  }
}

// -----------------------------------------------------------------------------
// Running
// -----------------------------------------------------------------------------

/**
 * Options for {@link run} and {@link stream}.
 *
 * **Details**
 *
 * - `concurrency`: how many files run at once. All of them by default, so the
 *   `TestRpc.Client` decides: a pool of workers runs as many as it has
 *   workers, and the same process runs all of them.
 * - `run`: the options each file runs with (`TestExecutor.RunOptions`).
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface RunOptions {
  readonly concurrency?: number | "unbounded" | undefined
  readonly run?: TestExecutor.RunOptions | undefined
}

const runFile = (client: TestRpc.Client["Service"], file: string, options: TestExecutor.RunOptions | undefined) =>
  Stream.make<Array<Event>>({ _tag: "FileStarted", file }).pipe(
    Stream.concat(
      client.Run({ file, options }).pipe(
        Stream.map((event): Event => ({ _tag: "FileEvent", file, event })),
        Stream.catchCause((cause: Cause.Cause<TestRpc.LoadError | RpcClientError.RpcClientError>) =>
          // an interruption has no errors, and stops the run rather than failing the file
          Cause.hasInterruptsOnly(cause) ? Stream.failCause(cause as Cause.Cause<never>) : Stream.make<Array<Event>>({
            _tag: "FileFailed",
            file,
            cause
          })
        )
      )
    ),
    Stream.concat(Stream.make<Array<Event>>({ _tag: "FileEnded", file }))
  )

/**
 * Runs files on the `TestRpc.Client` provided, as a stream of their
 * {@link Event}s.
 *
 * **Details**
 *
 * The events of files that run at once are interleaved; the events of one
 * file keep their order. Stopping the stream stops every file still running.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const stream = (files: Iterable<string>, options?: RunOptions): Stream.Stream<Event, never, TestRpc.Client> =>
  Stream.unwrap(Effect.map(
    Effect.service(TestRpc.Client),
    (client) =>
      Stream.flatMap(
        Stream.fromIterable(files),
        (file) => runFile(client, file, options?.run),
        { concurrency: options?.concurrency ?? "unbounded" }
      )
  ))

/**
 * Runs files on the `TestRpc.Client` provided and returns their
 * {@link Summary}. `onEvent` sees each {@link Event} as it happens.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const run = (
  files: Iterable<string>,
  options?: RunOptions & { readonly onEvent?: ((event: Event) => Effect.Effect<void>) | undefined }
): Effect.Effect<Summary, never, TestRpc.Client> => {
  const events = stream(files, options)
  const onEvent = options?.onEvent
  return Stream.runFold(onEvent === undefined ? events : Stream.tap(events, onEvent), () => emptySummary, summarize)
}

/**
 * Lists the suites and tests of files without running them, by file.
 *
 * @stability unstable
 * @category listing
 * @since 4.1.8
 */
export const list = (
  files: Iterable<string>,
  options?: { readonly select?: TestExecutor.Selection | undefined }
): Effect.Effect<
  ReadonlyArray<{ readonly file: string; readonly nodes: ReadonlyArray<TestExecutor.Node> }>,
  TestRpc.LoadError | RpcClientError.RpcClientError,
  TestRpc.Client
> =>
  Effect.flatMap(Effect.service(TestRpc.Client), (client) =>
    Effect.forEach(
      files,
      (file) => Effect.map(client.List({ file, select: options?.select }), (nodes) => ({ file, nodes })),
      { concurrency: "unbounded" }
    ))
