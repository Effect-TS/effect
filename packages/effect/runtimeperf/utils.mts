import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { aggregate } from "./stats.mts"

export const runtimeperfDir = dirname(fileURLToPath(import.meta.url))
export const effectDir = resolve(runtimeperfDir, "..")
export const repoRoot = resolve(effectDir, "../..")
export const runPath = join(runtimeperfDir, "run.mts")
export const comparePath = join(runtimeperfDir, "compare.mts")
export const materializePath = join(runtimeperfDir, "materialize.mts")
export const statsPath = join(runtimeperfDir, "stats.mts")
export const utilsPath = fileURLToPath(import.meta.url)
export const workerPath = join(runtimeperfDir, "worker.mts")
export const configPath = join(runtimeperfDir, "config.json")
export const resultsRoot = join(repoRoot, "tmp", "runtimeperf", "results")

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))

export const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(temporary, path)
}

export const sha256 = (value) => createHash("sha256").update(value).digest("hex")

export const hashFile = (path) => sha256(readFileSync(path))

export const libraryVersions = () => ({
  effect: readJson(join(effectDir, "package.json")).version,
  fastCheck: readJson(join(repoRoot, "node_modules", "fast-check", "package.json")).version,
  tinybench: readJson(join(effectDir, "node_modules", "tinybench", "package.json")).version,
  valibot: readJson(join(effectDir, "node_modules", "valibot", "package.json")).version,
  zod: readJson(join(repoRoot, "node_modules", "zod", "package.json")).version,
  zodExport: "zod/v4"
})

export const currentGitState = () => {
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" })
    if (result.error) throw result.error
    if (result.status !== 0) {
      throw new Error(`${result.stdout}${result.stderr}`.trim())
    }
    return result.stdout.trim()
  }
  const status = git(["status", "--short", "--untracked-files=all"])
  const diff = git(["diff", "--binary", "HEAD", "--"])
  return {
    sha: git(["rev-parse", "HEAD"]),
    dirty: status !== "",
    status: status === "" ? [] : status.split("\n"),
    diffHash: sha256(diff)
  }
}

export const makeRunId = () =>
  `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${randomBytes(3).toString("hex")}`

export const sanitize = (name) => name.replace(/[^a-zA-Z0-9._-]/g, "-")

export const parseArgs = (args, { compare = false } = {}) => {
  const options = {
    target: undefined,
    rounds: undefined,
    timeMs: undefined,
    warmupTimeMs: undefined,
    tier: undefined,
    family: undefined,
    implementation: undefined,
    base: "HEAD",
    head: "worktree",
    failOnRegression: false,
    quick: false,
    list: false,
    preset: undefined,
    fromReport: undefined,
    status: undefined,
    help: false
  }
  const valueOptions = new Map([
    ["--rounds", "rounds"],
    ["--time", "timeMs"],
    ["--warmup-time", "warmupTimeMs"],
    ["--tier", "tier"],
    ["--family", "family"],
    ["--implementation", "implementation"],
    ["--base", "base"],
    ["--head", "head"],
    ["--preset", "preset"],
    ["--from-report", "fromReport"],
    ["--status", "status"]
  ])
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--help" || arg === "-h") {
      options.help = true
    } else if (arg === "--quick") {
      options.quick = true
    } else if (arg === "--list") {
      options.list = true
    } else if (arg === "--fail-on-regression" && compare) {
      options.failOnRegression = true
    } else if (valueOptions.has(arg)) {
      const value = args[++index]
      if (value === undefined || value.startsWith("-")) {
        throw new Error(`Missing value for ${arg}`)
      }
      options[valueOptions.get(arg)] = value
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (options.target === undefined) {
      options.target = arg
    } else {
      throw new Error(`Expected at most one target, got ${options.target} and ${arg}`)
    }
  }
  for (const key of ["rounds", "timeMs", "warmupTimeMs", "tier"]) {
    if (options[key] !== undefined) {
      const value = Number(options[key])
      if (!Number.isInteger(value) || value < 0 || (key !== "tier" && value === 0)) {
        throw new Error(`--${key} must be ${key === "tier" ? "a non-negative" : "a positive"} integer`)
      }
      options[key] = value
    }
  }
  if (options.quick && options.failOnRegression) {
    throw new Error("--quick produces preliminary results; use a full run with --fail-on-regression")
  }
  if (options.status !== undefined) {
    if (options.fromReport === undefined) throw new Error("--status requires --from-report")
    if (
      !options.status.split(",").every((status) =>
        ["all", "improvement", "regression", "inconclusive", "unfinished"].includes(status)
      )
    ) throw new Error("Unknown report status")
  }
  return options
}

export const loadRegistry = () => {
  const config = readJson(configPath)
  const fixtures = config.suites.flatMap((suite) =>
    suite.fixtures.flatMap((fixtureGroup) =>
      fixtureGroup.cases.map((runtimeCase) => ({
        ...fixtureGroup.defaults,
        ...runtimeCase,
        prepare: fixtureGroup.prepare,
        presets: Object.entries(suite.presets ?? {})
          .filter(([, selectors]) => selectors.includes(runtimeCase.name) || selectors.includes(runtimeCase.scenario))
          .map(([name]) => name),
        suite: suite.name,
        target: `${suite.name}/${runtimeCase.name}`,
        fixturePath: resolve(runtimeperfDir, fixtureGroup.file)
      }))
    )
  )
  return { config, fixtures }
}

export const selectFixtures = (fixtures, options, { effectOnly = false } = {}) => {
  let selected = fixtures
  if (options.fromReport !== undefined) {
    const path = resolveReportPath(options.fromReport)
    const report = readJson(path)
    const targets = reportTargets(report, options.status)
    const missing = [...targets].filter((target) => !fixtures.some((fixture) => fixture.target === target))
    if (missing.length > 0) throw new Error(`Report cases no longer exist: ${missing.join(", ")}`)
    selected = selected.filter((fixture) => targets.has(fixture.target))
  }
  if (options.preset !== undefined) {
    selected = selected.filter((fixture) => fixture.presets?.includes(options.preset))
  }
  if (options.target !== undefined) {
    selected = selected.filter((fixture) =>
      fixture.suite === options.target ||
      fixture.target === options.target ||
      fixture.scenario === options.target
    )
  }
  if (options.tier !== undefined) {
    selected = selected.filter((fixture) => fixture.tier === options.tier)
  }
  if (options.family !== undefined) {
    selected = selected.filter((fixture) => fixture.family === options.family)
  }
  if (options.implementation !== undefined) {
    selected = selected.filter((fixture) => fixture.implementation === options.implementation)
  }
  if (effectOnly) {
    selected = selected.filter((fixture) => fixture.implementation.startsWith("effect"))
  }
  if (selected.length === 0) {
    throw new Error("No runtimeperf fixtures matched the selection")
  }
  return selected
}

export const resolveDefaults = (config, options) => ({
  rounds: options.rounds ?? (options.quick ? 3 : config.defaults.rounds),
  timeMs: options.timeMs ?? (options.quick ? 100 : config.defaults.timeMs),
  warmupTimeMs: options.warmupTimeMs ?? (options.quick ? 100 : config.defaults.warmupTimeMs),
  targetBatchTimeNs: config.defaults.targetBatchTimeNs,
  maxBatchSize: config.defaults.maxBatchSize,
  bootstrapIterations: config.defaults.bootstrapIterations,
  bootstrapSeed: config.defaults.bootstrapSeed,
  minImprovementPercent: config.defaults.minImprovementPercent,
  maxRegressionPercent: config.defaults.maxRegressionPercent
})

export const resolveReportPath = (path) =>
  existsSync(resolve(repoRoot, path))
    ? resolve(repoRoot, path)
    : resolve(path)

export const reportTargets = (report, statuses = "all") => {
  if (!Array.isArray(report.results)) throw new Error("Invalid runtimeperf report: missing results")
  const completed = new Map(report.results.map((result) => [result.fixture.target, result]))
  const planned = report.selectedTargets ?? [...completed.keys()]
  const wanted = new Set(statuses.split(","))
  if ([...wanted].some((status) => status !== "all" && status !== "unfinished") && report.kind !== "comparison") {
    throw new Error("Comparison statuses require a comparison report")
  }
  return new Set(planned.filter((target) => {
    const result = completed.get(target)
    return wanted.has("all") || (result === undefined
      ? wanted.has("unfinished")
      : wanted.has(result.comparison?.status))
  }))
}

export const selectionMetadata = (options) => ({
  tier: options.tier ?? null,
  family: options.family ?? null,
  implementation: options.implementation ?? null,
  preset: options.preset ?? null,
  fromReport: options.fromReport === undefined ? null : resolveReportPath(options.fromReport),
  status: options.status ?? null
})

export const printPlan = (selected, defaults, options, comparison = false) => {
  const sides = comparison ? 2 : 1
  const measurements = selected.length * sides * defaults.rounds
  const workers = selected.length * sides * (defaults.rounds + 1)
  const preparationRuns =
    new Set(selected.filter((fixture) => fixture.prepare).map((fixture) => fixture.fixturePath)).size * sides
  const budgetMs = measurements * (defaults.timeMs + defaults.warmupTimeMs)
  process.stderr.write(
    `${options.quick ? "PRELIMINARY quick run" : "Full run"}: ${selected.length} cases, ${defaults.rounds} rounds, ` +
      `${workers} workers, ${preparationRuns} preparations.\n` +
      `Warmup + measurement budget: ${(budgetMs / 1000).toFixed(1)}s; startup, preparation and analysis add time.\n`
  )
  if (options.list) {
    printTable(
      ["case", "family", "implementation", "presets"],
      selected.map((fixture) => [
        fixture.target,
        fixture.family,
        fixture.implementation,
        fixture.presets.join(", ")
      ])
    )
  }
}

export const commonUsage = `  --quick              Preliminary profile: 3 rounds, 100 ms measurement, 100 ms warmup
  --list               Show selected cases and budget without running workers
  --preset <name>      Select a suite's named subset
  --from-report <path> Rerun a report's selection with fresh measurements and current refs
  --status <statuses>  Comma-separated: all, regression, inconclusive, improvement, unfinished
  --implementation <name>
`

export const aggregateMeasurements = (measurements) => aggregate(measurements.map((item) => item.nsPerOp))

export const scenarioBatchSize = (fixtures, calibrations) => {
  const reference = fixtures.find((fixture) => fixture.implementation === "effect") ?? fixtures[0]
  const calibration = calibrations.get(reference)
  if (calibration === undefined) throw new Error("Missing scenario reference calibration")
  return calibration.batchSize
}

export const coverageSummary = (fixtures) => ({
  tiers: [...new Set(fixtures.map((fixture) => fixture.tier))].sort(),
  families: [...new Set(fixtures.map((fixture) => fixture.family))].sort(),
  implementations: [...new Set(fixtures.map((fixture) => fixture.implementation))].sort(),
  effectAstTags: [
    ...new Set(
      fixtures
        .filter((fixture) => fixture.implementation.startsWith("effect"))
        .flatMap((fixture) => fixture.astTags)
    )
  ].sort()
})

export const formatNs = (value) =>
  value < 1_000
    ? value.toFixed(1)
    : value < 1_000_000
    ? `${(value / 1_000).toFixed(2)}µs`
    : `${(value / 1_000_000).toFixed(2)}ms`

export const printTable = (headers, rows) => {
  const textRows = rows.map((row) => row.map(String))
  const table = [headers, ...textRows]
  const widths = headers.map((_, index) => Math.max(...table.map((row) => row[index].length)))
  table.forEach((row, index) => {
    process.stdout.write(`${row.map((cell, cellIndex) => cell.padEnd(widths[cellIndex])).join("  ")}\n`)
    if (index === 0) {
      process.stdout.write(`${widths.map((width) => "-".repeat(width)).join("  ")}\n`)
    }
  })
}

export const reportPath = (runId, target, kind) =>
  join(resultsRoot, `${runId}-${kind}-${sanitize(target ?? "all")}.json`)

export const relativeToRepo = (path) => relative(repoRoot, path)
