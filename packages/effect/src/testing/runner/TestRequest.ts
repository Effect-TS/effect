/**
 * A request to run tests against a `TestConfig.Config`, as data (`Schema`),
 * shared by the command line (`TestCommand`), the MCP server (`TestMcp`), and
 * the run store. {@link jobs} discovers the configuration's files and narrows
 * them to the jobs the request asks for; {@link replay} builds the jobs to run
 * an earlier run again from its original request and the seeds its tests
 * recorded.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Effect from "../../Effect.ts"
import type * as FileSystem from "../../FileSystem.ts"
import * as Path from "../../Path.ts"
import * as PathFilter from "../../PathFilter.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import type * as CheckReplay from "../internal/checkReplay.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import * as TestSettings from "../TestSettings.ts"
import * as TestConfig from "./TestConfig.ts"
import type * as TestDiscovery from "./TestDiscovery.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestReport from "./TestReport.ts"
import * as TestRunner from "./TestRunner.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * A test or suite named by its file (exact relative path or path fragment) and
 * its label path, from the outermost suite down (for example
 * `["math", "adds"]`).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Target = Schema.Struct({
  file: Schema.String,
  labels: Schema.Array(Schema.String)
})

/**
 * A test or suite named by its file and label path.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Target extends Schema.Schema.Type<typeof Target> {}

/**
 * What to run, independent of the command line or any transport.
 *
 * **Details**
 *
 * - `projects`: keep only the files of these projects.
 * - `file`: match one exact relative path, or the ID of a fileless module.
 * - `paths`: keep only the files whose path contains one of these fragments.
 * - `select`: select tests within each file (`TestExecutor.Selection`).
 * - `tests`: run specific tests or suites named by their file and label path
 *   ({@link Target}); narrows to the files matched and adds each target's
 *   `TestExecutor.idOf(target.labels)` to that file's selection.
 * - `settings`: overrides of the tests' settings (`TestSettings.Overrides`).
 * - `bail`: start no new file after this many failures.
 * - `updateSnapshots`: how missing and mismatched snapshots are handled
 *   (`TestExecutor.UpdateSnapshots`).
 * - `shard`: keep only the files of this shard (`TestRunner.shard`), once
 *   the other fields have narrowed them, so every shard of the same request
 *   splits the same files. A shard with no files is not an error.
 *
 * How many workers run at once (`maxWorkers`) belongs to the host, not the
 * request.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Request = Schema.Struct({
  projects: Schema.optional(Schema.Array(Schema.String)),
  file: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
  select: Schema.optional(TestExecutor.Selection),
  tests: Schema.optional(Schema.Array(Target)),
  settings: Schema.optional(TestSettings.Overrides),
  bail: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  updateSnapshots: Schema.optional(TestExecutor.UpdateSnapshots),
  shard: Schema.optional(TestRunner.Shard)
})

/**
 * What to run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Request extends Schema.Schema.Type<typeof Request> {}

/**
 * Portable job identity and selection after resolving a request and applying its shard.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const RecordedJob = Schema.Struct({
  id: Schema.String,
  project: Schema.optional(Schema.String),
  file: Schema.optional(Schema.String),
  select: Schema.optional(TestExecutor.Selection),
  seeds: Schema.optional(Schema.Record(Schema.String, Schema.Number))
})

/**
 * Options for replaying an earlier run ({@link replay}): `failedOnly` limits
 * the replay to what failed in the earlier run, and any of the {@link Request}
 * fields further narrow or override the original request.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const ReplayOptions = Schema.Struct({
  failedOnly: Schema.optional(Schema.Boolean),
  rediscover: Schema.optional(Schema.Boolean),
  ...Request.fields
})

/**
 * Options for replaying an earlier run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ReplayOptions extends Schema.Schema.Type<typeof ReplayOptions> {}

/**
 * A short description of a configured project, reported on
 * {@link NoFilesMatchedError} so callers can see what projects and file
 * patterns exist.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const ProjectSummary = Schema.Struct({
  name: Schema.String,
  root: Schema.optional(Schema.String),
  files: Schema.optional(Schema.String)
})

/**
 * A short description of a configured project.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ProjectSummary extends Schema.Schema.Type<typeof ProjectSummary> {}

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * The request named a project that is not in the configuration.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class UnknownProjectError extends Schema.TaggedError<UnknownProjectError>(
  "effect/testing/runner/TestRequest/UnknownProjectError"
)("UnknownProjectError", {
  project: Schema.String,
  available: Schema.Array(Schema.String)
}) {
  override get message(): string {
    return this.available.length === 0
      ? `there is no project named "${this.project}" (the configuration defines no projects)`
      : `there is no project named "${this.project}"; available projects: ${this.available.join(", ")}`
  }
}

/**
 * The request matched no test file in the configuration.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class NoFilesMatchedError extends Schema.TaggedError<NoFilesMatchedError>(
  "effect/testing/runner/TestRequest/NoFilesMatchedError"
)("NoFilesMatchedError", {
  projects: Schema.Array(ProjectSummary),
  detail: Schema.optional(Schema.String)
}) {
  override get message(): string {
    const head = this.detail ?? "no test file matched"
    if (this.projects.length === 0) return `${head} (the configuration defines no projects)`
    const list = this.projects
      .map((project) => project.files === undefined ? project.name : `${project.name} (${project.files})`)
      .join(", ")
    return `${head}; configured projects: ${list}`
  }
}

/**
 * A replay asked for something the earlier run does not have, such as
 * `failedOnly: true` on a run where nothing failed, or a saved job could
 * no longer be resolved unambiguously.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class NothingToReplayError extends Schema.TaggedError<NothingToReplayError>(
  "effect/testing/runner/TestRequest/NothingToReplayError"
)("NothingToReplayError", {
  reason: Schema.String
}) {
  override get message(): string {
    return this.reason
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

const nonEmpty = <A>(values: ReadonlyArray<A> | undefined): ReadonlyArray<A> | undefined =>
  values === undefined || values.length === 0 ? undefined : values

const describeFiles = (files: PathFilter.Input | undefined): string | undefined => {
  if (files === undefined) return undefined
  if (typeof files === "string") return files
  if (PathFilter.isPathFilter(files)) return String(files)
  const parts: Array<string> = []
  for (const item of files) {
    parts.push(typeof item === "string" ? item : item._tag)
  }
  return parts.length === 0 ? undefined : parts.join(", ")
}

const summarizeProjects = (config: TestConfig.Config): ReadonlyArray<ProjectSummary> =>
  config.projects.map((project) => {
    const files = describeFiles(project.files)
    return {
      name: project.name,
      ...(project.root === undefined ? {} : { root: project.root }),
      ...(files === undefined ? {} : { files })
    }
  })

const checkProjects = (
  config: TestConfig.Config,
  projects: ReadonlyArray<string> | undefined
): Effect.Effect<void, UnknownProjectError> => {
  const names = nonEmpty(projects)
  if (names === undefined) return Effect.void
  const available = config.projects.map((project) => project.name)
  for (const project of names) {
    if (!available.includes(project)) {
      return Effect.fail(new UnknownProjectError({ project, available }))
    }
  }
  return Effect.void
}

const cleanSelection = (select: TestExecutor.Selection | undefined): TestExecutor.Selection | undefined => {
  if (select === undefined) return undefined
  const ids = nonEmpty(select.ids)
  const tags = nonEmpty(select.tags)
  const excludeTags = nonEmpty(select.excludeTags)
  const name = select.name
  if (ids === undefined && tags === undefined && excludeTags === undefined && name === undefined) return undefined
  return {
    ...(ids === undefined ? {} : { ids }),
    ...(tags === undefined ? {} : { tags }),
    ...(excludeTags === undefined ? {} : { excludeTags }),
    ...(name === undefined ? {} : { name })
  }
}

const mergeSelection = (
  base: TestExecutor.Selection | undefined,
  override: TestExecutor.Selection | undefined
): TestExecutor.Selection | undefined => {
  const a = cleanSelection(base)
  const b = cleanSelection(override)
  if (a === undefined) return b
  if (b === undefined) return a
  return { ...a, ...b }
}

const mergeSettings = (
  base: TestSettings.Overrides | undefined,
  override: TestSettings.Overrides | undefined
): TestSettings.Overrides | undefined => {
  if (base === undefined || Object.keys(base).length === 0) {
    return override === undefined || Object.keys(override).length === 0 ? undefined : override
  }
  if (override === undefined || Object.keys(override).length === 0) return base
  return TestSettings.override(base, override)
}

const unique = (values: ReadonlyArray<string>): ReadonlyArray<string> => Array.from(new Set(values))

type Identity = Pick<TestRunner.Job, "id" | "file" | "project">

const jobPathOf = (job: Identity): string => job.file ?? job.id

// Match a target's `file` against candidates: exact match on `job.file ?? job.id`
// wins when any candidate matches exactly; otherwise substring match.
const matchTargetJobs = <A extends Identity>(candidates: ReadonlyArray<A>, file: string): ReadonlyArray<A> => {
  const exact = candidates.filter((job) => jobPathOf(job) === file)
  if (exact.length > 0) return exact
  return candidates.filter((job) => jobPathOf(job).includes(file))
}

const applyJobOptions = (
  job: TestRunner.Job,
  request: Request,
  ids: ReadonlyArray<string> | undefined,
  clearSeeds = false
): TestRunner.Job => {
  const { settings, updateSnapshots } = request
  const merged = mergeSelection(job.run?.select, request.select)
  const finalSelect = ids === undefined ? merged : { ...merged, ids }
  const finalSettings = mergeSettings(job.run?.settings, settings)
  const hasSelect = finalSelect !== undefined && Object.keys(finalSelect).length > 0
  const hasSettings = finalSettings !== undefined && Object.keys(finalSettings).length > 0
  const hasUpdateSnapshots = updateSnapshots !== undefined
  if (!hasSelect && !hasSettings && !hasUpdateSnapshots && !clearSeeds) return job
  const run = { ...job.run }
  if (hasSelect) run.select = finalSelect
  if (hasSettings) run.settings = finalSettings
  if (hasUpdateSnapshots) run.updateSnapshots = updateSnapshots
  if (clearSeeds) delete run.seeds
  return { ...job, run }
}

// Apply file filters before resolving saved entries against the current checkout.
// A failure deliberately excluded by a filter need no longer exist on disk.
const selectFiles = <A extends Identity>(
  config: TestConfig.Config,
  candidates: ReadonlyArray<A>,
  request: Request
): Effect.Effect<Array<{ entry: A; ids?: ReadonlyArray<string> | undefined }>, NoFilesMatchedError> => {
  const projects = nonEmpty(request.projects)
  const paths = nonEmpty(request.paths)
  const tests = nonEmpty(request.tests)
  const filtered = candidates.filter((job) =>
    (projects === undefined || job.project === undefined || projects.includes(job.project)) &&
    (request.file === undefined || request.file === jobPathOf(job)) &&
    (paths === undefined || paths.some((fragment) => jobPathOf(job).includes(fragment)))
  )
  if (filtered.length === 0) return Effect.fail(new NoFilesMatchedError({ projects: summarizeProjects(config) }))
  const requested = nonEmpty(request.select?.ids)
  if (tests === undefined) return Effect.succeed(filtered.map((entry) => ({ entry, ids: requested })))

  const targetIdsByJob = new Map<A, Array<string>>()
  for (const target of tests) {
    const matched = matchTargetJobs(filtered, target.file)
    if (matched.length === 0) {
      return Effect.fail(
        new NoFilesMatchedError({
          projects: summarizeProjects(config),
          detail: `no test file matched "${target.file}"`
        })
      )
    }
    const id = TestExecutor.idOf(target.labels)
    for (const job of matched) {
      const list = targetIdsByJob.get(job)
      if (list === undefined) targetIdsByJob.set(job, [id])
      else list.push(id)
    }
  }

  return Effect.succeed(filtered.flatMap((entry) => {
    const ids = targetIdsByJob.get(entry)
    return ids === undefined ? [] : [{ entry, ids: unique([...(requested ?? []), ...ids]) }]
  }))
}

const narrowJobs = (
  config: TestConfig.Config,
  candidates: ReadonlyArray<TestRunner.Job>,
  request: Request,
  clearSeeds = false
): Effect.Effect<Array<TestRunner.Job>, NoFilesMatchedError> =>
  Effect.map(selectFiles(config, candidates, request), (selected) => {
    const jobs = selected.map(({ entry, ids }) => applyJobOptions(entry, request, ids, clearSeeds))
    return request.shard === undefined ? jobs : TestRunner.shard(jobs, request.shard)
  })

// A selected suite includes its descendants. Stop at the first node on each
// path covered by both selections so a failed suite can be narrowed to a test
// and a selected suite cannot bring its passing siblings back into the run.
const intersectFailures = (
  file: TestReport.File<TestAnnotation.Encoded>,
  failed: ReadonlyArray<string>,
  requested: ReadonlyArray<string>
): Array<string> => {
  const failures = new Set(failed)
  const targets = new Set(requested)
  const ids: Array<string> = []
  const visit = (node: TestReport.Node<TestAnnotation.Encoded>, failedAbove: boolean, selectedAbove: boolean): void => {
    const failing = failedAbove || failures.has(node.id)
    const selected = selectedAbove || targets.has(node.id)
    if (failing && selected) {
      ids.push(node.id)
    } else if (node._tag === "Suite") {
      for (const child of node.children) visit(child, failing, selected)
    }
  }
  if (file.root !== undefined) visit(file.root, false, false)
  return ids
}

// Module IDs identify jobs within one checkout. A relative file is portable
// only when it identifies one module on both sides of the move.
const indexJobs = <A extends Identity>(entries: ReadonlyArray<A>) => {
  const ids = new Map(entries.map((entry) => [entry.id, entry]))
  const files = new Map<string, Array<A>>()
  for (const entry of entries) {
    if (entry.file === undefined) continue
    const group = files.get(entry.file)
    if (group === undefined) files.set(entry.file, [entry])
    else group.push(entry)
  }
  return {
    exact: (entry: Identity) => {
      const match = ids.get(entry.id)
      return match !== undefined &&
          (entry.project === undefined || match.project === undefined || entry.project === match.project) &&
          (entry.file === undefined || entry.file === match.file) ?
        match :
        undefined
    },
    sameFile: (entry: Identity) =>
      entry.file === undefined ?
        [] :
        (files.get(entry.file) ?? []).filter((other) =>
          entry.project === undefined || other.project === undefined || entry.project === other.project
        )
  }
}

const withSeeds = (job: TestRunner.Job, seeds: Readonly<Record<string, number>> | undefined): TestRunner.Job =>
  seeds === undefined || Object.keys(seeds).length === 0 ? job : {
    ...job,
    run: { ...job.run, seeds: { ...job.run?.seeds, ...seeds } }
  }

// -----------------------------------------------------------------------------
// Resolving requests and replays
// -----------------------------------------------------------------------------

// Direct callers already have decoded values (including Duration), but
// numeric refinements such as bail and shard bounds are not TypeScript types.
const validateRequest = Schema.decodeEffect(Schema.toType(Request))

/**
 * Resolves a {@link Request} against a decoded `TestConfig.Config` and `root`
 * into the `TestRunner.Job`s to run.
 *
 * **Details**
 *
 * Checks that every requested project exists ({@link UnknownProjectError}),
 * discovers the configuration's files (`TestConfig.jobs`), filters by
 * `projects`, `file`, `paths`, and `tests`, merges `select` and `settings` into each
 * job, and fails with {@link NoFilesMatchedError} when no file matches. Then
 * it keeps the jobs of `shard`, if any (`TestRunner.shard`), which may be
 * none.
 *
 * @stability unstable
 * @category resolving
 * @since 4.3.0
 */
export const jobs = Effect.fnUntraced(function*(
  config: TestConfig.Config,
  request: Request,
  options: { readonly root: string; readonly checkReplay?: CheckReplay.Target | undefined }
): Effect.fn.Return<
  Array<TestRunner.Job>,
  | Schema.SchemaError
  | UnknownProjectError
  | NoFilesMatchedError
  | TestDiscovery.DiscoveryError
  | TestConfig.ProjectOverlapError,
  FileSystem.FileSystem | Path.Path
> {
  const path = yield* Path.Path
  yield* validateRequest(request)
  const target = options.checkReplay
  const selectedProjects = target === undefined ? nonEmpty(request.projects) : [target.project]
  yield* checkProjects(config, selectedProjects)
  const root = path.resolve(options.root)
  const discovered = yield* TestConfig.jobs(config, {
    root,
    skipRegressions: target !== undefined,
    ...(selectedProjects === undefined ? {} : { projects: selectedProjects })
  })
  if (target !== undefined) {
    const matches = discovered.filter((job) => job.project === target.project && job.file === target.file)
    if (matches.length !== 1) {
      return yield* new NoFilesMatchedError({
        projects: summarizeProjects(config),
        detail: "replay requires exactly one matching project and file"
      })
    }
    const job = matches[0]
    // Older workers discard unknown options. A non-test id makes those workers
    // select nothing instead of accidentally starting a fresh random search.
    return [{
      ...job,
      run: { ...job.run, select: { ids: ["check-replay-v1"] }, checkReplay: target, updateSnapshots: "none" }
    }]
  }
  return yield* narrowJobs(config, discovered, request)
})

/**
 * The resolved plan of a replay ({@link replay}): the effective
 * {@link Request} to record for the new run, and the `TestRunner.Job`s to run.
 *
 * @stability unstable
 * @category resolving
 * @since 4.3.0
 */
export interface ReplayPlan {
  readonly request: Request
  readonly jobs: Array<TestRunner.Job>
}

/**
 * Resolves a replay of an earlier `TestReport.Run` from the {@link Request} it
 * was started with (when known) and the seeds its tests recorded.
 *
 * **Details**
 *
 * - With `replay.failedOnly: true`, only what failed in `run` runs again
 *   (`TestReport.reruns`), with each test's recorded seed. Fails with
 *   {@link NothingToReplayError} if nothing failed. Any
 *   further fields on `replay` (`projects`, `paths`, `select`, `tests`,
 *   `settings`) narrow the failed set further.
 * - A recorded plan repeats the saved jobs without applying the original shard
 *   twice. Missing or ambiguous jobs in the selected set fail with
 *   {@link NothingToReplayError}. A moved checkout can match a unique file
 *   within a project when the module ID changes. Set `rediscover` to resolve
 *   the original request again. Snapshot writes require an explicit update
 *   mode on every replay.
 * - Otherwise, replays the run using `request` overridden by `replay`, with
 *   every test's recorded seed attached to its job (`TestExecutor.RunOptions.seeds`)
 *   so each module stays one job. When `request` is omitted, only the files that
 *   were in `run` are considered.
 * - If `replay.settings.seed` is explicitly set, it replaces the recorded
 *   per-test seeds.
 * - Full replay inherits the original shard unless overridden. Failed-only
 *   replay already starts from the original shard's failures. Only an explicit
 *   `replay.shard` splits those files again, after narrowing the failures.
 *
 * @stability unstable
 * @category resolving
 * @since 4.3.0
 */
export const replay = Effect.fnUntraced(function*(
  config: TestConfig.Config,
  run: TestReport.Run<TestAnnotation.Encoded>,
  options: {
    readonly root: string
    readonly recorded?: ReadonlyArray<typeof RecordedJob.Type> | undefined
    readonly request?: Request | undefined
    readonly replay?: ReplayOptions | undefined
    readonly codecFor?: RpcSerialization.CodecFor | undefined
  }
): Effect.fn.Return<
  ReplayPlan,
  | Schema.SchemaError
  | UnknownProjectError
  | NoFilesMatchedError
  | NothingToReplayError
  | TestDiscovery.DiscoveryError
  | TestConfig.ProjectOverlapError,
  FileSystem.FileSystem | Path.Path
> {
  const path = yield* Path.Path
  const original = options.request
  const override = options.replay ?? {}
  const explicitSeed = override.settings?.seed !== undefined

  const effectiveProjects = nonEmpty(override.projects) ?? nonEmpty(original?.projects)
  const effectiveFile = override.file ?? original?.file
  const effectivePaths = nonEmpty(override.paths) ?? nonEmpty(original?.paths)
  const effectiveTests = nonEmpty(override.tests) ?? nonEmpty(original?.tests)
  const effectiveSelect = mergeSelection(original?.select, override.select)
  const effectiveSettings = mergeSettings(original?.settings, override.settings)
  const effectiveBail = override.bail ?? original?.bail
  const effectiveUpdateSnapshots = override.updateSnapshots ?? "none"
  const effectiveShard = override.shard ?? (override.failedOnly ? undefined : original?.shard)

  const effectiveRequest: Request = {
    ...(effectiveProjects === undefined ? {} : { projects: effectiveProjects }),
    ...(effectiveFile === undefined ? {} : { file: effectiveFile }),
    ...(effectivePaths === undefined ? {} : { paths: effectivePaths }),
    ...(effectiveSelect === undefined ? {} : { select: effectiveSelect }),
    ...(effectiveTests === undefined ? {} : { tests: effectiveTests }),
    ...(effectiveSettings === undefined ? {} : { settings: effectiveSettings }),
    ...(effectiveBail === undefined ? {} : { bail: effectiveBail }),
    updateSnapshots: effectiveUpdateSnapshots,
    ...(effectiveShard === undefined ? {} : { shard: effectiveShard })
  }

  yield* validateRequest(effectiveRequest)
  const root = path.resolve(options.root)
  const recorded = override.rediscover || override.failedOnly ? undefined : options.recorded
  const previous = indexJobs(run.files)

  if (!override.failedOnly && recorded === undefined && original !== undefined) {
    yield* checkProjects(config, effectiveProjects)
    const discovered = yield* TestConfig.jobs(config, { root, projects: effectiveProjects })
    const jobs = yield* narrowJobs(config, discovered, effectiveRequest, explicitSeed)
    if (explicitSeed) return { request: effectiveRequest, jobs }
    const current = indexJobs(discovered)
    return {
      request: effectiveRequest,
      jobs: jobs.map((job) => {
        let file = previous.exact(job)
        if (file === undefined && current.sameFile(job).length === 1) {
          const matches = previous.sameFile(job)
          if (matches.length === 1) file = matches[0]
        }
        return file === undefined ? job : withSeeds(job, TestReport.seedsOf(file, options))
      })
    }
  }

  yield* checkProjects(config, override.projects)
  if (recorded?.length === 0 && original?.shard !== undefined) {
    return { request: effectiveRequest, jobs: [] }
  }
  const entries: ReadonlyArray<typeof RecordedJob.Type> = recorded ?? TestReport.reruns(run, {
    failedOnly: override.failedOnly === true,
    codecFor: options.codecFor
  }).map(({ ids, ...entry }) => ({
    ...entry,
    select: ids === undefined ? undefined : { ids }
  }))
  if (entries.length === 0) {
    return yield* new NothingToReplayError({
      reason: override.failedOnly ? "nothing failed in the run to replay" : "the run has no files to replay"
    })
  }
  const selected = yield* selectFiles(config, entries, override)
  const targets = selected.flatMap(({ entry, ids }) => {
    const file = previous.exact(entry)
    const savedIds = nonEmpty(entry.select?.ids)
    if (savedIds === undefined || ids === undefined) return [{ entry, file, ids }]
    if (file === undefined) return []
    const overlap = intersectFailures(file, savedIds, ids)
    return overlap.length === 0 ? [] : [{ entry, file, ids: overlap }]
  })
  if (targets.length === 0) {
    return yield* new NothingToReplayError({ reason: "no saved tests matched the requested tests" })
  }
  const names = targets.flatMap(({ entry }) => entry.project === undefined ? [] : [entry.project])
  const projects = names.length === targets.length ? unique(names) : effectiveProjects
  const current = indexJobs(yield* TestConfig.jobs(config, { root, projects }))
  const saved = indexJobs(entries)
  const jobs: Array<TestRunner.Job> = []
  const narrowing = { ...override, settings: effectiveSettings, updateSnapshots: effectiveUpdateSnapshots }
  for (const { entry, file, ids } of targets) {
    let job = current.exact(entry)
    if (job === undefined) {
      const matches = current.sameFile(entry)
      if (matches.length !== 1 || saved.sameFile(entry).length !== 1 || previous.sameFile(entry).length > 1) {
        const reason = matches.length === 0 ? "missing" : "ambiguous"
        return yield* new NothingToReplayError({
          reason: `${reason} recorded file: ${entry.project ?? "(unknown project)"} / ${jobPathOf(entry)} (${entry.id})`
        })
      }
      job = matches[0]
    }
    // A recorded plan already includes project defaults. A failed-only plan
    // contributes just the failed IDs on top of the current project filters.
    const select = recorded === undefined ? mergeSelection(job.run?.select, entry.select) : entry.select
    const seeds = recorded === undefined ? job.run?.seeds : entry.seeds
    job = { ...job, run: { ...job.run, select, seeds } }
    if (!explicitSeed) {
      job = withSeeds(
        job,
        recorded !== undefined && file !== undefined ? TestReport.seedsOf(file, options) : entry.seeds
      )
    }
    jobs.push(applyJobOptions(job, narrowing, ids, explicitSeed))
  }
  return {
    request: effectiveRequest,
    jobs: override.shard === undefined ? jobs : TestRunner.shard(jobs, override.shard)
  }
})
