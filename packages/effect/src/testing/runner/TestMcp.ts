/**
 * An MCP server (`effect-mcp`) over `effect/testing`: registers twelve tools
 * (`run_tests`, `replay_run`, `poll_run`, `cancel_run`, `list_runs`,
 * `search_run`, `show_test`, `show_telemetry`, `profile_run`,
 * `profile_tests`, `accept_snapshots`, `obsolete_snapshots`) and the
 * resource `effect-testing://runs/{run}` on an `McpServer`.
 *
 * **Details**
 *
 * Every capability delegates directly to the `effect/testing` library
 * (`TestRequest`, `TestHost`, `TestStore`, `TestReport`, `TestTelemetry`). Tool outputs are
 * structured JSON values with Schemas, mirrored as JSON text by
 * `McpServer.toolkit`. Run resources always use the JSON report codec.
 * Built-in binary annotations are transcoded to JSON. Custom binary values
 * are returned as `{ _tag: "Uint8Array", base64: string }` for decoding with
 * the custom annotation schema and the original worker codec.
 *
 * **Gotchas**
 *
 * - Provide real platform workers (`TestRpc.layerWorkers` over threads or
 *   child processes). In-process workers (`TestRpc.layerWorkersInProcess`)
 *   keep the modules loaded on the first run, so a run after an edit would
 *   test the old code.
 * - Over stdio the server reserves stdout for protocol messages. It
 *   routes worker streams to stderr. Configuration and host modules must
 *   also keep stdout clear. Use processes for direct file descriptor writes.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as McpProtocol from "../../ai/McpProtocol.ts"
import * as McpSchema from "../../ai/McpSchema.ts"
import * as McpServer from "../../ai/McpServer.ts"
import * as Tool from "../../ai/Tool.ts"
import * as Toolkit from "../../ai/Toolkit.ts"
import type * as Cause from "../../Cause.ts"
import * as Clock from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Base64 from "../../encoding/Base64.ts"
import type * as FileSystem from "../../FileSystem.ts"
import * as Layer from "../../Layer.ts"
import * as Path from "../../Path.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import * as Stdio from "../../Stdio.ts"
import * as Stream from "../../Stream.ts"
import * as RunTrace from "../internal/runTrace.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestSearch from "../TestSearch.ts"
import * as TestSettings from "../TestSettings.ts"
import * as TestSnapshot from "../TestSnapshot.ts"
import * as TestConfig from "./TestConfig.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestHost from "./TestHost.ts"
import * as TestReport from "./TestReport.ts"
import * as TestRequest from "./TestRequest.ts"
import * as TestRunner from "./TestRunner.ts"
import * as TestStore from "./TestStore.ts"
import * as TestTelemetry from "./TestTelemetry.ts"

const liveClock = Clock.Clock.defaultValue()

// -----------------------------------------------------------------------------
// Constants & instructions
// -----------------------------------------------------------------------------

/**
 * The MCP server name.
 *
 * @stability unstable
 * @category constants
 * @since 4.3.0
 */
export const serverName = "effect-mcp"

/**
 * Default wait time (in milliseconds) for `run_tests` and `replay_run` before
 * returning a running digest. Kept below 60 seconds so clients with a 60s tool
 * call timeout still receive the run id and current status.
 *
 * @stability unstable
 * @category constants
 * @since 4.3.0
 */
export const defaultWaitMs = 45_000

/**
 * Server instructions sent to MCP clients describing the tool workflow.
 *
 * @stability unstable
 * @category constants
 * @since 4.3.0
 */
export const instructions = [
  "Run and inspect Effect tests via these tools. Every tool that refers to a run requires its run id.",
  "- run_tests: run files by project/path fragment, or tests by selection or { file, labels }, with optional updateSnapshots (\"none\", \"new\", or \"all\"). Waits up to waitMs (default 45s) and returns a bounded digest with the run id; if queued behind another run, answers immediately with `behind`.",
  "- poll_run: check a run's current digest, or wait up to waitMs until it ends or something new fails (stopOnFailure: false waits for the end). Cancelling poll_run only stops waiting; cancelling run_tests or replay_run stops the run.",
  "- cancel_run: stop a running run or remove a queued run and return what it had.",
  "- replay_run: rerun an earlier run using its recorded selection and recorded per-test seeds (all of it, failedOnly: true, or narrowed to specific files/tests), optionally overriding updateSnapshots.",
  "- search_run: filter tests of a run by status (including flaky), file, labels, or project, paginated with cursor.",
  "- show_test: inspect one test, suite, or file in full (error, frames, all earlier attempts, logs, settings, annotations).",
  "- profile_run: where the wall time of a run went: its timeline (workers busy over time and by phase: layers, snapshots, load, acquire, spawn, import, plan, tests, send, settle, release), its files with their phases (slowest, by start, by end for the tail, or by a phase), and its workers. Kept for every run.",
  "- profile_tests: where the time inside the tests of a run (or of one file) went: spans grouped by name over every kept attempt, and the slowest spans. Passed attempts keep telemetry only when the run had settings: { telemetry: \"always\" }.",
  "- show_telemetry: the spans of one test (an attempt of it), suite, or file: summary, tree, slowest, one span in full (span), or a comparison with the same test in another run (against).",
  "- accept_snapshots: accept missing and mismatched snapshots recorded in a run and write them to their stores without re-running tests.",
  "- obsolete_snapshots: inspect obsolete snapshot keys for a run's files, or remove them with remove: true.",
  "- list_runs: list live, queued, and stored runs newest first to find run ids.",
  "- Resource effect-testing://runs/{run} provides the complete TestReport.Run JSON."
].join("\n")

// -----------------------------------------------------------------------------
// Schemas
// -----------------------------------------------------------------------------

/**
 * Structured error returned by `effect-mcp` tools, explaining what went wrong
 * and what to do next.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class ToolError extends Schema.TaggedError<ToolError>(
  "effect/testing/runner/TestMcp/ToolError"
)("ToolError", {
  code: Schema.String,
  message: Schema.String
}) {}

/**
 * Structured digest response returned by `run_tests`, `replay_run`, `poll_run`,
 * and `cancel_run`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const DigestResponse = Schema.Struct({
  run: Schema.String,
  state: TestReport.RunStatus,
  counts: TestReport.Counts,
  durationMs: Schema.optional(Schema.Number),
  failures: Schema.Array(TestReport.FailureDigest),
  omittedFailures: Schema.optional(Schema.Number),
  flaky: Schema.Array(TestReport.FlakyEntry),
  omittedFlaky: Schema.optional(Schema.Number),
  running: Schema.optional(Schema.Array(TestReport.RunningEntry)),
  omittedRunning: Schema.optional(Schema.Number),
  behind: Schema.optional(Schema.Array(Schema.String)),
  next: Schema.optional(Schema.String)
})

/**
 * Structured digest response.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface DigestResponse extends Schema.Schema.Type<typeof DigestResponse> {}

/**
 * Response of `list_runs`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const ListRunsResponse = Schema.Struct({
  total: Schema.Number,
  items: Schema.Array(TestStore.RunSummary),
  remaining: Schema.Number,
  nextCursor: Schema.optional(Schema.String),
  next: Schema.optional(Schema.String)
})

/**
 * Response of `list_runs`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ListRunsResponse extends Schema.Schema.Type<typeof ListRunsResponse> {}

/**
 * Response of `search_run`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const SearchRunResponse = Schema.Struct({
  run: Schema.String,
  total: Schema.Number,
  items: Schema.Array(TestReport.SearchEntry),
  remaining: Schema.Number,
  nextCursor: Schema.optional(Schema.String),
  next: Schema.optional(Schema.String)
})

/**
 * Response of `search_run`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SearchRunResponse extends Schema.Schema.Type<typeof SearchRunResponse> {}

/**
 * Response of `show_test`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const ShowTestResponse = Schema.Struct({
  run: Schema.String,
  detail: TestReport.Detail,
  next: Schema.optional(Schema.String)
})

/**
 * Response of `show_test`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ShowTestResponse extends Schema.Schema.Type<typeof ShowTestResponse> {}

/**
 * Response of `accept_snapshots`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const AcceptSnapshotsResponse = Schema.Struct({
  ...TestHost.AcceptSnapshotsResult.fields,
  next: Schema.optional(Schema.String)
})

/**
 * Response of `accept_snapshots`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface AcceptSnapshotsResponse extends Schema.Schema.Type<typeof AcceptSnapshotsResponse> {}

/**
 * Response of `obsolete_snapshots`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const ObsoleteSnapshotsResponse = Schema.Struct({
  ...TestHost.ObsoleteSnapshotsResult.fields,
  next: Schema.optional(Schema.String)
})

/**
 * Response of `obsolete_snapshots`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ObsoleteSnapshotsResponse extends Schema.Schema.Type<typeof ObsoleteSnapshotsResponse> {}

/**
 * Response of `profile_run`: where the wall time of a run went
 * (`TestTelemetry.timeline`), its files (`TestTelemetry.runFiles`) and its
 * workers (`TestTelemetry.runWorkers`), from the trace of the run.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const ProfileRunResponse = Schema.Struct({
  run: Schema.String,
  timeline: TestTelemetry.Timeline,
  files: TestTelemetry.RunFilesResult,
  workers: TestTelemetry.RunWorkersResult,
  next: Schema.optional(Schema.String)
})

/**
 * Response of `profile_run`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ProfileRunResponse extends Schema.Schema.Type<typeof ProfileRunResponse> {}

/**
 * Response of `profile_tests`: the spans every kept attempt and suite of a
 * run recorded (`TestTelemetry.collect`), grouped by name
 * (`TestTelemetry.byName`), and the slowest of them (`TestTelemetry.slowest`).
 * `payloads` is how many attempts and suites kept spans.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const ProfileTestsResponse = Schema.Struct({
  run: Schema.String,
  payloads: Schema.Number,
  byName: TestTelemetry.GroupResult,
  slowest: TestTelemetry.SlowestResult,
  next: Schema.optional(Schema.String)
})

/**
 * Response of `profile_tests`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ProfileTestsResponse extends Schema.Schema.Type<typeof ProfileTestsResponse> {}

/**
 * Response of `show_telemetry`: the telemetry of one test, suite or file
 * (`TestReport.telemetry`), as `TestTelemetry.summary`,
 * `TestTelemetry.topology` and `TestTelemetry.slowest` read it, with one
 * span in full (`TestTelemetry.span`) or a comparison with another run
 * (`TestTelemetry.compare`) when asked.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const ShowTelemetryResponse = Schema.Struct({
  run: Schema.String,
  summary: TestTelemetry.Summary,
  topology: TestTelemetry.TopologyResult,
  slowest: TestTelemetry.SlowestResult,
  span: Schema.optional(TestTelemetry.SpanDetail),
  compare: Schema.optional(TestTelemetry.CompareResult),
  next: Schema.optional(Schema.String)
})

/**
 * Response of `show_telemetry`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ShowTelemetryResponse extends Schema.Schema.Type<typeof ShowTelemetryResponse> {}

// -----------------------------------------------------------------------------
// Tools
// -----------------------------------------------------------------------------

// A parameter with what it means, as the client shows it to the model. Counts
// and durations are plain JSON numbers: `Schema.Number` would also offer the
// strings "Infinity" and "NaN", which invites a number sent as a string.
const described = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optional(schema.annotate({ description }))

const runId = Schema.String.annotate({
  description: "The id of the run, as run_tests, replay_run and list_runs give it."
})

const requestParameters = {
  projects: described(Schema.Array(Schema.String), "Run only the files of these projects."),
  paths: described(
    Schema.Array(Schema.String),
    "Run only the files whose path contains one of these fragments."
  ),
  select: described(
    TestExecutor.Selection,
    "Which tests run: by name (a fragment of their labels), tags, excludeTags, or ids of tests and suites."
  ),
  tests: described(
    Schema.Array(TestRequest.Target),
    "Run only these tests or suites, each named by its file and its labels from the root down."
  ),
  settings: described(
    TestSettings.Overrides,
    "Settings every test starts with, such as seed, repeats, retries, or timeout (for example \"5 seconds\"). telemetry: \"always\" keeps the spans and logs of every attempt, passed ones too, for profile_tests and show_telemetry; the default \"on\" keeps them for failed attempts."
  ),
  bail: described(Schema.Int.check(Schema.isGreaterThan(0)), "Start no new file after this many failures."),
  updateSnapshots: described(
    TestExecutor.UpdateSnapshots,
    "How to handle missing and mismatched snapshots: \"none\" (default), \"new\" (write missing only), or \"all\" (write missing and mismatched)."
  ),
  waitMs: described(
    Schema.Finite,
    `How long to wait for the run before answering with it as it stands, in milliseconds. ${defaultWaitMs} by default.`
  ),
  maxFailures: described(Schema.Int, "How many failures the answer shows in full. 20 by default.")
}

const runTestsTool = Tool.make("run_tests", {
  description:
    "Run tests: all of them, or those selected by project, path fragment, name, tag, id, or file and labels. Waits up to waitMs and answers with a bounded digest of the run and its id. A run that has to queue behind another answers at once and names the runs ahead of it.",
  parameters: Schema.Struct(requestParameters),
  success: DigestResponse,
  failure: ToolError,
  dependencies: [McpSchema.McpRequestContext]
})

const requestOf = (params: typeof runTestsTool.parametersSchema.Type): TestRequest.Request => ({
  ...(params.projects === undefined ? {} : { projects: params.projects }),
  ...(params.paths === undefined ? {} : { paths: params.paths }),
  ...(params.select === undefined ? {} : { select: params.select }),
  ...(params.tests === undefined ? {} : { tests: params.tests }),
  ...(params.settings === undefined ? {} : { settings: params.settings }),
  ...(params.bail === undefined ? {} : { bail: params.bail }),
  ...(params.updateSnapshots === undefined ? {} : { updateSnapshots: params.updateSnapshots })
})

const replayRunTool = Tool.make("replay_run", {
  description:
    "Run an earlier run again from its recorded selection and the seeds its tests recorded: all of it, only what failed (failedOnly: true), or narrowed to projects, paths, a selection, or tests named by file and labels. Answers like run_tests.",
  parameters: Schema.Struct({
    run: runId,
    rediscover: described(Schema.Boolean, "Resolve the original request again instead of repeating recorded jobs."),
    failedOnly: described(Schema.Boolean, "Replay only what failed in the run."),
    ...requestParameters
  }),
  success: DigestResponse,
  failure: ToolError,
  dependencies: [McpSchema.McpRequestContext]
})

const pollRunTool = Tool.make("poll_run", {
  description:
    "The digest of a run now. It can wait up to waitMs for a run still going, until it ends or something new fails. Cancelling this call only stops the wait.",
  parameters: Schema.Struct({
    run: runId,
    waitMs: described(
      Schema.Finite,
      "How long to wait for a run still going, in milliseconds. 0 by default: answer at once."
    ),
    stopOnFailure: described(
      Schema.Boolean,
      "Answer as soon as something new fails. True by default; false waits for the run to end."
    ),
    maxFailures: requestParameters.maxFailures
  }),
  success: DigestResponse,
  failure: ToolError,
  dependencies: [McpSchema.McpRequestContext]
}).annotate(Tool.Readonly, true)

const cancelRunTool = Tool.make("cancel_run", {
  description:
    "Stop a run that is going, or take a queued one out of the queue. Answers with the digest of what it had.",
  parameters: Schema.Struct({ run: runId }),
  success: DigestResponse,
  failure: ToolError
})

const listRunsTool = Tool.make("list_runs", {
  description:
    "The runs that are going, queued or stored, newest first: id, when, state and counts. Narrow by state before paging.",
  parameters: TestStore.ListQuery,
  success: ListRunsResponse,
  failure: ToolError
}).annotate(Tool.Readonly, true)

const searchRunTool = Tool.make("search_run", {
  description:
    "The tests of a run that match, as short entries, a bounded page at a time. Narrow by status, file, labels or project before paging.",
  parameters: Schema.Struct({ run: runId, ...TestReport.SearchQuery.fields }),
  success: SearchRunResponse,
  failure: ToolError
}).annotate(Tool.Readonly, true)

const targetParameters = {
  job: described(Schema.Int, "The file of the run, by its job number, as results give it."),
  file: described(Schema.String, "The file of the run, by its path."),
  id: described(Schema.String, "The id of the test or suite."),
  labels: described(Schema.Array(Schema.String), "The labels of the test or suite, from the root down.")
}

const showTestTool = Tool.make("show_test", {
  description:
    "One test, suite or file of a run in full: its error, frames, every earlier attempt, logs, tags, seed, settings and annotations. Logs are kept for failed attempts and for suites, so a passed test shows none unless it runs with telemetry 'always'. Name the file by job or path, and a test or suite by labels or id; a file alone shows the file.",
  parameters: Schema.Struct({
    run: runId,
    ...targetParameters,
    maxLogs: described(Schema.Int, "How many log lines to show, the last ones. 200 by default."),
    maxFrames: described(Schema.Int, "How many stack frames to show. 50 by default.")
  }),
  success: ShowTestResponse,
  failure: ToolError
}).annotate(Tool.Readonly, true)

const profileRunTool = Tool.make("profile_run", {
  description:
    "Where the wall time of a run went, from the trace the runner keeps for every run: the timeline (wall time, workers busy and idle, time by phase over all files, and how many files were in each phase in each slice of the run), the files with their worker and phases, and the workers with their files and spawn time. Phases: layers (the run builds the file's workers and loader layers, such as a Vite server, once), snapshots, load (host loads the file), acquire (getting a worker), spawn (starting one), import and plan (worker imports and plans the file), start (both, when the worker died or timed out first), tests (the specs run), send (the worker still sends the file's events to the host after its specs ended), settle (leak check), release (the worker is closed or kept), other.",
  parameters: Schema.Struct({
    run: runId,
    buckets: described(
      Schema.Int,
      "How many slices of the run's wall time the timeline has. 20 by default, at most 200."
    ),
    order: described(
      Schema.String,
      "How the files are ordered: \"duration\" (longest first, default), \"start\", \"end\" (last to end first: the tail), or a phase name such as \"acquire\", \"spawn\", \"load\" or \"import\" (longest in it first)."
    ),
    limit: described(Schema.Int, "How many files to show. 10 by default."),
    worker: described(
      Schema.Int,
      "Show only the files of this worker; with order \"start\" it is the chain of files it ran."
    ),
    workers: described(Schema.Int, "How many workers to show, in the order they were spawned. 20 by default.")
  }),
  success: ProfileRunResponse,
  failure: ToolError
}).annotate(Tool.Readonly, true)

const profileTestsTool = Tool.make("profile_tests", {
  description:
    "Where the time inside the tests of a run went: the spans of every kept attempt and suite, grouped by span name (count, total, self time, longest), and the slowest spans by self time with the test they belong to. Narrow to one file with job or file. Passed attempts keep spans only when the run had settings: { telemetry: \"always\" }; read a span with show_telemetry.",
  parameters: Schema.Struct({
    run: runId,
    job: targetParameters.job,
    file: targetParameters.file,
    limit: described(Schema.Int, "How many groups and slowest spans to show. 20 by default.")
  }),
  success: ProfileTestsResponse,
  failure: ToolError
}).annotate(Tool.Readonly, true)

const showTelemetryTool = Tool.make("show_telemetry", {
  description:
    "The spans of one test, suite or file of a run: a summary (counts, the path to a hang or failure, metrics), the tree of spans (similar siblings collapsed), and the slowest spans. A test shows its deciding attempt, or an earlier one with attempt; a file shows its spans in the trace of the run. Give span for one span in full (attributes, events, links, logs), or against (another run's id) to compare the same test, suite or file there by span path.",
  parameters: Schema.Struct({
    run: runId,
    ...targetParameters,
    attempt: described(Schema.Int, "An earlier attempt of the test, from 0, as show_test lists them."),
    depth: described(Schema.Int, "How deep the tree goes. 10 by default."),
    limit: described(Schema.Int, "How many rows the tree and the slowest spans show. 50 and 10 by default."),
    span: described(Schema.Int, "Show this span in full, by its position in the tree."),
    against: described(Schema.String, "Compare with the same test, suite or file in this run, by its id.")
  }),
  success: ShowTelemetryResponse,
  failure: ToolError
}).annotate(Tool.Readonly, true)

const acceptSnapshotsTool = Tool.make("accept_snapshots", {
  description:
    "Accept missing and mismatched snapshots recorded in a run and write them to their snapshot stores without re-running tests.",
  parameters: Schema.Struct({
    run: runId,
    files: described(Schema.Array(Schema.String), "Limit to files matching one of these paths or fragments.")
  }),
  success: AcceptSnapshotsResponse,
  failure: ToolError
})

const obsoleteSnapshotsTool = Tool.make("obsolete_snapshots", {
  description:
    "Find obsolete snapshot keys for the files of a run, and optionally remove them from their snapshot files.",
  parameters: Schema.Struct({
    run: runId,
    files: described(Schema.Array(Schema.String), "Limit to files matching one of these paths or fragments."),
    remove: described(Schema.Boolean, "Remove obsolete keys from their snapshot files. False by default.")
  }),
  success: ObsoleteSnapshotsResponse,
  failure: ToolError
})

/**
 * The Effect AI `Toolkit` containing all twelve `effect-mcp` tools.
 *
 * @stability unstable
 * @category toolkit
 * @since 4.3.0
 */
export const TestToolkit = Toolkit.make(
  runTestsTool,
  replayRunTool,
  pollRunTool,
  cancelRunTool,
  listRunsTool,
  searchRunTool,
  showTestTool,
  showTelemetryTool,
  profileRunTool,
  profileTestsTool,
  acceptSnapshotsTool,
  obsoleteSnapshotsTool
)

// -----------------------------------------------------------------------------
// Response shaping
// -----------------------------------------------------------------------------

const mapToolError = (error: { readonly _tag: string; readonly message: string }): ToolError =>
  new ToolError({ code: error._tag, message: error.message })

const buildDigestNext = (
  runId: string,
  digest: TestReport.Digest,
  behind: ReadonlyArray<string> | undefined
): string | undefined => {
  const hints: Array<string> = []
  if (digest.state === "queued") {
    const ahead = behind !== undefined && behind.length > 0 ? behind.join(", ") : "an active run"
    hints.push(
      `Queued behind ${ahead}. Call poll_run({ run: "${runId}", waitMs: ${defaultWaitMs} }) to wait, or cancel_run to stop a run ahead.`
    )
  } else if (digest.state === "running") {
    hints.push(
      `Still running. Call poll_run({ run: "${runId}", waitMs: ${defaultWaitMs} }) to continue waiting, or cancel_run({ run: "${runId}" }) to stop it.`
    )
  }
  if (digest.omittedFailures !== undefined && digest.omittedFailures > 0) {
    hints.push(
      `${digest.omittedFailures} failure group(s) omitted; call search_run({ run: "${runId}", status: ["failed"] }) to list all failed tests.`
    )
  }
  if (digest.omittedFlaky !== undefined && digest.omittedFlaky > 0) {
    hints.push(
      `${digest.omittedFlaky} flaky test(s) omitted; call search_run({ run: "${runId}", status: ["flaky"] }) to list them.`
    )
  }
  const hasTruncatedDetails = digest.failures.some(
    (entry) =>
      (entry.logs !== undefined && entry.logs.total > entry.logs.last.length) ||
      (entry.sameCause !== undefined && entry.sameCause.total > entry.sameCause.first.length)
  )
  if (hasTruncatedDetails) {
    hints.push(
      `Call show_test({ run: "${runId}", file, labels }) for full logs/attempts, or search_run to list grouped tests.`
    )
  }
  return hints.length === 0 ? undefined : hints.join(" ")
}

const toDigestResponse = (
  snapshot: TestHost.RunSnapshot,
  options: {
    readonly root: string
    readonly codecFor: RpcSerialization.CodecFor | undefined
    readonly maxFailures?: number | undefined
  }
): DigestResponse => {
  const digest = TestReport.digest(snapshot.run, {
    now: liveClock.currentTimeMillisUnsafe(),
    root: options.root,
    codecFor: options.codecFor,
    maxFailures: options.maxFailures
  })
  const next = snapshot.run.status === "ended" &&
      TestReport.outcome(snapshot.run, (snapshot.request.shard?.count ?? 1) > 1)._tag === "NoSelection"
    ? "No test was selected. Check the selection before treating this run as successful."
    : buildDigestNext(snapshot.id, digest, snapshot.behind)
  return {
    run: snapshot.id,
    ...digest,
    ...(snapshot.behind === undefined ? {} : { behind: snapshot.behind }),
    ...(next === undefined ? {} : { next })
  }
}

// -----------------------------------------------------------------------------
// Registration layer & stdio server
// -----------------------------------------------------------------------------

/**
 * Options for {@link layer} and {@link layerStdio}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Options {
  readonly root: string
  readonly maxWorkers?: number | "unbounded" | undefined
  readonly codecFor?: RpcSerialization.CodecFor | undefined
  readonly defaultWaitMs?: number | undefined
}

const defaultCodecFor = Schema.toCodecJson as RpcSerialization.CodecFor

type Run = TestHost.RunSnapshot["run"]

const targetFiles = (run: Run, target: TestReport.ShowTarget) => {
  if (target.job !== undefined) return run.files.filter((file) => file.job === target.job)
  const name = target.file
  if (name === undefined) return run.files
  const exact = run.files.filter((file) => (file.file ?? file.id) === name)
  return exact.length > 0 ? exact : run.files.filter((file) => (file.file ?? file.id).includes(name))
}

const ambiguous = () =>
  new ToolError({
    code: "Ambiguous",
    message: "Multiple modules matched. Use search_run and specify the job number."
  })

// Annotations are opaque to the outer Run schema. Only the owner of an
// annotation knows its schema, so keep unknown payloads lossless.
const binaryReplacer = (codecFor: RpcSerialization.CodecFor) => {
  const convert = <A>(annotation: TestAnnotation.TestAnnotation<A>) => {
    const decode = Schema.decodeUnknownSync(codecFor(annotation.schema))
    const encode = Schema.encodeSync(Schema.toCodecJson(annotation.schema))
    return [annotation.id, (bytes: Uint8Array) => encode(decode(bytes))] as const
  }
  const known = new Map<string, (bytes: Uint8Array) => unknown>([
    convert(TestAnnotation.seed),
    convert(TestAnnotation.tagged),
    convert(TestAnnotation.leaks),
    convert(TestTelemetry.traces),
    convert(TestTelemetry.logs),
    convert(TestTelemetry.metrics),
    convert(TestTelemetry.fibers),
    convert(TestSnapshot.results),
    convert(TestSearch.summary),
    convert(RunTrace.phases)
  ])
  return (key: string, value: unknown) => {
    if (!(value instanceof Uint8Array)) return value
    const transcode = known.get(key)
    return transcode ? transcode(value) : { _tag: "Uint8Array", base64: Base64.encode(value) }
  }
}

const protocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05
] as const

// Wrap each selected worker layer lazily, keeping the run's memo map,
// deadlines and project overrides. Reject shared stdout before any spawn.
const stdioConfig = (
  config: TestConfig.Config,
  defaults: TestRunner.Workers["Service"],
  stdio: Stdio.Stdio
): TestConfig.Config => {
  const redirect = (layer: Layer.Layer<TestRunner.Workers, unknown>) =>
    Layer.flatMap(layer, (context) => {
      const workers = Context.get(context, TestRunner.Workers)
      if (!workers.isolatedOutput) {
        return Layer.effect(
          TestRunner.Workers,
          Effect.fail(new Error("MCP over stdio requires isolated worker output"))
        )
      }
      return Layer.succeed(
        TestRunner.Workers,
        TestRunner.Workers.of({
          capacity: workers.capacity,
          isolatedOutput: true,
          spawn: (loader, snapshots) =>
            workers.spawn(loader, snapshots, {
              onOutput: ({ text }) => Effect.ignore(Stream.run(Stream.make(text), stdio.stderr({ endOnDone: false })))
            })
        })
      )
    })
  return {
    ...config,
    workers: redirect(config.workers ?? Layer.succeed(TestRunner.Workers, defaults)),
    projects: config.projects.map((project) =>
      project.workers === undefined ? project : { ...project, workers: redirect(project.workers) }
    )
  }
}

/**
 * Registers the twelve `effect-mcp` tools and the `effect-testing://runs/{run}`
 * resource on the `McpServer` in context.
 *
 * **Details**
 *
 * Builds a scoped `TestHost` for `config` and `options`, so closing the server
 * scope stops any queued or running runs cleanly. Provide real platform
 * workers (`TestRpc.layerWorkers`) so edits are picked up on subsequent runs.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (
  config: TestConfig.Input,
  options: Options
): Layer.Layer<
  never,
  Schema.SchemaError,
  McpServer.McpServer | FileSystem.FileSystem | Path.Path | TestRunner.Workers | TestStore.TestStore
> => register(config, options)

const register = (config: TestConfig.Input, options: Options, stdio?: Stdio.Stdio) =>
  Layer.effectDiscard(Effect.gen(function*() {
    const path = yield* Path.Path
    const server = yield* McpServer.McpServer
    const decoded = yield* TestConfig.decode(config)
    const root = path.resolve(options.root)
    const waitDefault = options.defaultWaitMs ?? defaultWaitMs
    const codecFor = options.codecFor
    const selected = stdio === undefined ? decoded : stdioConfig(decoded, yield* TestRunner.Workers, stdio)
    const host = yield* TestHost.make(selected, {
      root,
      maxWorkers: options.maxWorkers,
      codecFor
    })

    const onProgress = (progress: TestHost.Progress) =>
      McpServer.reportProgress({
        progress: progress.completed,
        total: progress.total,
        message: progress.message
      }).pipe(Effect.provideService(McpServer.McpServer, server))

    const waitStarted = Effect.fnUntraced(function*(
      started: TestHost.StartedRun,
      waitMs: number | undefined,
      maxFailures: number | undefined
    ) {
      if (started.queued) {
        return toDigestResponse(started, { root, codecFor, maxFailures })
      }
      const timeoutMs = Math.max(0, waitMs ?? waitDefault)
      const waited = yield* host.wait(started.id, {
        timeout: Duration.millis(timeoutMs),
        onProgress
      }).pipe(
        Effect.onInterrupt(() => Effect.ignore(host.cancel(started.id))),
        Effect.mapError(mapToolError)
      )
      return toDigestResponse(waited, { root, codecFor, maxFailures })
    })

    const handlers = TestToolkit.toLayer({
      run_tests: Effect.fnUntraced(function*(params) {
        const started = yield* host.start(requestOf(params)).pipe(Effect.mapError(mapToolError))
        return yield* waitStarted(started, params.waitMs, params.maxFailures)
      }),

      replay_run: Effect.fnUntraced(function*(params) {
        const replayOptions: TestRequest.ReplayOptions = {
          ...(params.rediscover === undefined ? {} : { rediscover: params.rediscover }),
          ...(params.failedOnly === undefined ? {} : { failedOnly: params.failedOnly }),
          ...requestOf(params)
        }
        const started = yield* host.replay(params.run, replayOptions).pipe(Effect.mapError(mapToolError))
        return yield* waitStarted(started, params.waitMs, params.maxFailures)
      }),

      poll_run: Effect.fnUntraced(function*(params) {
        const timeoutMs = Math.max(0, params.waitMs ?? 0)
        const snapshot = yield* host.wait(params.run, {
          timeout: Duration.millis(timeoutMs),
          // a failure is what an agent can act on while the rest still runs
          stopOnFailure: params.stopOnFailure ?? true,
          onProgress: timeoutMs > 0 ? onProgress : undefined
        }).pipe(Effect.mapError(mapToolError))
        return toDigestResponse(snapshot, { root, codecFor, maxFailures: params.maxFailures })
      }),

      cancel_run: Effect.fnUntraced(function*(params) {
        const snapshot = yield* host.cancel(params.run).pipe(Effect.mapError(mapToolError))
        return toDigestResponse(snapshot, { root, codecFor })
      }),

      list_runs: Effect.fnUntraced(function*(params) {
        const page = yield* host.list(params).pipe(Effect.mapError(mapToolError))
        return {
          ...page,
          ...(page.remaining > 0 && page.nextCursor !== undefined
            ? {
              next: `${page.remaining} more run(s); call list_runs(${
                JSON.stringify({ ...params, cursor: page.nextCursor })
              }) for the next page.`
            }
            : {})
        }
      }),

      search_run: Effect.fnUntraced(function*(params) {
        const snapshot = yield* host.get(params.run).pipe(Effect.mapError(mapToolError))
        const page = TestReport.search(snapshot.run, {
          status: params.status,
          file: params.file,
          labels: params.labels,
          project: params.project,
          limit: params.limit,
          cursor: params.cursor
        })
        return {
          run: snapshot.id,
          ...page,
          ...(page.remaining > 0 && page.nextCursor !== undefined
            ? {
              next: `${page.remaining} more test(s) match; call search_run(${
                JSON.stringify({ ...params, cursor: page.nextCursor })
              }) for the next page.`
            }
            : {})
        }
      }),

      show_test: Effect.fnUntraced(function*(params) {
        const snapshot = yield* host.get(params.run).pipe(Effect.mapError(mapToolError))
        const detail = TestReport.show(
          snapshot.run,
          {
            job: params.job,
            file: params.file,
            id: params.id,
            labels: params.labels
          },
          {
            root,
            codecFor,
            maxLogs: params.maxLogs,
            maxFrames: params.maxFrames
          }
        )
        if (detail === undefined) {
          return yield* new ToolError({
            code: "NotFound",
            message:
              `no test, suite, or file matched in run "${params.run}"; call search_run({ run: "${params.run}" }) to see available tests`
          })
        }
        const omittedLogs = detail._tag === "File" ? undefined : detail.omittedLogs
        return {
          run: snapshot.id,
          detail,
          ...(omittedLogs !== undefined && omittedLogs > 0
            ? {
              next:
                `${omittedLogs} earlier log entry/entries omitted; call show_test again with a larger maxLogs to read more.`
            }
            : {})
        }
      }),

      profile_run: Effect.fnUntraced(function*(params) {
        const snapshot = yield* host.get(params.run).pipe(Effect.mapError(mapToolError))
        const traces = yield* TestTelemetry.runTrace(snapshot.run, codecFor ?? defaultCodecFor).pipe(
          Effect.mapError(mapToolError)
        )
        const files = TestTelemetry.runFiles({ traces }, {
          limit: params.limit ?? 10,
          order: params.order,
          worker: params.worker
        })
        const workers = TestTelemetry.runWorkers({ traces }, { limit: params.workers ?? 20 })
        const hints: Array<string> = []
        if (snapshot.run.status === "running" || snapshot.run.status === "queued") {
          hints.push("The run is still going: only files that ended are in it.")
        }
        if (files.omitted > 0) {
          hints.push(
            `${files.omitted} more file(s); raise limit, or change order ("start", "end", or a phase such as "acquire").`
          )
        }
        if (workers.omitted > 0) hints.push(`${workers.omitted} more worker(s); raise workers.`)
        return {
          run: snapshot.id,
          timeline: TestTelemetry.timeline({ traces }, { buckets: params.buckets }),
          files,
          workers,
          ...(hints.length === 0 ? {} : { next: hints.join(" ") })
        }
      }),

      profile_tests: Effect.fnUntraced(function*(params) {
        const snapshot = yield* host.get(params.run).pipe(Effect.mapError(mapToolError))
        const files = targetFiles(snapshot.run, params)
        if (params.job !== undefined || params.file !== undefined) {
          if (files.length === 0) return yield* new ToolError({ code: "NotFound", message: "No matching file." })
          if (files.length > 1) return yield* ambiguous()
        }
        const run = { ...snapshot.run, files }
        const collected = yield* TestTelemetry.collect(run, codecFor ?? defaultCodecFor).pipe(
          Effect.mapError(mapToolError)
        )
        const limit = params.limit ?? 20
        const byName = TestTelemetry.byName(collected, { limit })
        const hints: Array<string> = []
        if (byName.spans === 0) {
          hints.push(
            "No spans were kept. Run again with settings: { telemetry: \"always\" } to keep them for passed attempts too."
          )
        }
        hints.push(
          `Call show_telemetry({ run: "${snapshot.id}", file, labels }) for one test's spans, or profile_run for the run's own phases.`
        )
        return {
          run: snapshot.id,
          payloads: collected.traces.resourceSpans.length,
          byName,
          slowest: TestTelemetry.slowest(collected, { limit }),
          next: hints.join(" ")
        }
      }),

      show_telemetry: Effect.fnUntraced(function*(params) {
        const target: TestReport.ShowTarget = {
          job: params.job,
          file: params.file,
          id: params.id,
          labels: params.labels
        }
        const { id, run } = yield* host.get(params.run).pipe(Effect.mapError(mapToolError))
        const selector = target.id ?? target.labels
        const files = targetFiles(run, target).filter((file) =>
          selector === undefined ||
          TestReport.test(file, selector) !== undefined || TestReport.suite(file, selector) !== undefined
        )
        if (files.length > 1) return yield* ambiguous()
        const file = files[0]
        const read = (report: Run, job: number) =>
          TestReport.telemetry(report, { ...target, job }, { codecFor, attempt: params.attempt }).pipe(
            Effect.mapError(mapToolError)
          )
        const telemetry =
          file === undefined || (selector === undefined && target.job === undefined && target.file === undefined)
            ? undefined :
            yield* read(run, file.job)
        if (telemetry === undefined) {
          return yield* new ToolError({
            code: "NotFound",
            message:
              `no test, suite, file or attempt matched in run "${params.run}"; call search_run({ run: "${params.run}" }) to see available tests`
          })
        }
        const span = params.span === undefined ? undefined : TestTelemetry.span(telemetry, params.span)
        // Job numbers are local to a run. A narrowed replay renumbers them.
        const compareWith = Effect.fnUntraced(function*(runId: string) {
          const other = yield* host.get(runId).pipe(Effect.mapError(mapToolError))
          const matches = other.run.files.filter((candidate) =>
            candidate.id === file.id && candidate.project === file.project && candidate.file === file.file
          )
          if (matches.length > 1) return yield* ambiguous()
          return matches.length === 0 ? undefined : yield* read(other.run, matches[0].job)
        })
        const against = params.against === undefined ? undefined : yield* compareWith(params.against)
        const summary = TestTelemetry.summary(telemetry)
        const hints: Array<string> = []
        if (summary.spans === 0) {
          hints.push(
            "No spans were kept for it: under the default telemetry \"on\" only failed attempts keep them. Replay with settings: { telemetry: \"always\" }."
          )
        }
        if (params.against !== undefined && against === undefined) {
          hints.push(`Nothing matched in run "${params.against}".`)
        }
        return {
          run: id,
          summary,
          topology: TestTelemetry.topology(telemetry, { depth: params.depth, limit: params.limit ?? 50 }),
          slowest: TestTelemetry.slowest(telemetry, { limit: params.limit ?? 10 }),
          ...(span === undefined ? {} : { span }),
          ...(against === undefined ? {} : { compare: TestTelemetry.compare(against, telemetry) }),
          ...(hints.length === 0 ? {} : { next: hints.join(" ") })
        }
      }),

      accept_snapshots: Effect.fnUntraced(function*(params) {
        const result = yield* host.acceptSnapshots(params.run, { files: params.files }).pipe(
          Effect.mapError(mapToolError)
        )
        return {
          ...result,
          ...(result.accepted > 0
            ? {
              next:
                `Accepted ${result.accepted} snapshot(s); call replay_run({ run: "${result.run}", failedOnly: true }) to verify.`
            }
            : {})
        }
      }),

      obsolete_snapshots: Effect.fnUntraced(function*(params) {
        const result = yield* host.obsoleteSnapshots(params.run, {
          files: params.files,
          remove: params.remove
        }).pipe(Effect.mapError(mapToolError))
        return {
          ...result,
          ...(!result.removed && result.total > 0
            ? {
              next: `Found ${result.total} obsolete snapshot(s); call obsolete_snapshots(${
                JSON.stringify({ ...params, remove: true })
              }) to remove them.`
            }
            : {})
        }
      })
    })

    yield* McpServer.registerToolkit(TestToolkit).pipe(Effect.provide(handlers))

    const encodeRun = Schema.encodeEffect(Schema.toCodecJson(TestReport.Run))
    const replacer = codecFor && codecFor !== defaultCodecFor ? binaryReplacer(codecFor) : undefined
    yield* McpServer.registerResource`effect-testing://runs/${McpSchema.param("run", Schema.String)}`({
      name: "Test Run",
      description: "The complete TestReport.Run JSON of a test run by its id.",
      mimeType: "application/json",
      content: Effect.fnUntraced(function*(_uri, runId) {
        const snapshot = yield* host.get(runId).pipe(
          Effect.mapError((error) =>
            error._tag === "RunNotFoundError"
              ? new McpSchema.InvalidParams({ message: error.message })
              : new McpSchema.InternalError({ message: error.message })
          )
        )
        const encoded = yield* encodeRun(snapshot.run).pipe(
          Effect.mapError((error) => new McpSchema.InternalError({ message: error.message }))
        )
        return yield* Effect.try({
          try: () => JSON.stringify(encoded, replacer),
          catch: (error) => new McpSchema.InternalError({ message: String(error) })
        })
      })
    })
  }))

/**
 * Serves `effect-mcp` over stdio until stdin closes (`onStdinEnd: "interrupt"`),
 * stopping every running and queued run when the client disconnects.
 *
 * **Details**
 *
 * Use workers with isolated output. The server sends their stdout and
 * stderr to the host's stderr and fails files that require shared stdout
 * before they start. Real workers load edited files fresh on every run.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerStdio = (
  config: TestConfig.Input,
  options: Options & { readonly version?: string | undefined }
): Layer.Layer<
  McpServer.McpServer,
  Cause.IllegalArgumentError | Schema.SchemaError,
  Stdio.Stdio | FileSystem.FileSystem | Path.Path | TestRunner.Workers | TestStore.TestStore
> =>
  McpServer.layerStdio({
    name: serverName,
    version: options.version ?? "1.0.0",
    instructions,
    protocols,
    onStdinEnd: "interrupt",
    registrations: Layer.unwrap(Effect.map(Stdio.Stdio, (stdio) => register(config, options, stdio)))
  }) as any
