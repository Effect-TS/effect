import os from "node:os"
import process from "node:process"
import { RunSession } from "./session.mts"
import { analyzePairs } from "./stats.mts"
import {
  aggregateMeasurements,
  commonUsage,
  configPath,
  coverageSummary,
  currentGitState,
  formatNs,
  hashFile,
  libraryVersions,
  loadRegistry,
  makeRunId,
  parseArgs,
  printPlan,
  printTable,
  relativeToRepo,
  reportPath,
  resolveDefaults,
  runPath,
  scenarioBatchSize,
  selectFixtures,
  selectionMetadata,
  statsPath,
  utilsPath,
  workerPath
} from "./utils.mts"

const usage = `Usage: pnpm runtimeperf [suite[/fixture]|scenario] [options]

Options:
  --rounds <n>
  --time <ms>
  --warmup-time <ms>
  --tier <0-3>
  --family <name>
${commonUsage}`

const rotate = (items, offset) => items.map((_, index) => items[(index + offset) % items.length])

const main = async () => {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(usage)
    return
  }
  const { config, fixtures } = loadRegistry()
  const selected = selectFixtures(fixtures, options)
  const defaults = resolveDefaults(config, options)
  printPlan(selected, defaults, options)
  if (options.list) return
  const runId = makeRunId()
  const groups = Map.groupBy(selected, (fixture) => fixture.scenario)
  const results = []
  const executionOrder = []
  const crossLibrary = []
  const report = {
    schemaVersion: 2,
    kind: "single",
    runId,
    target: options.target ?? null,
    filters: selectionMetadata(options),
    profile: options.quick ? "quick" : "full",
    preliminary: options.quick,
    selectedTargets: selected.map((fixture) => fixture.target),
    config: defaults,
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
      cpu: os.cpus()[0]?.model ?? "unknown"
    },
    libraries: libraryVersions(),
    artifactMode: "repository",
    git: currentGitState(),
    coverage: coverageSummary(selected),
    hashes: {
      config: hashFile(configPath),
      session: hashFile(new URL("./session.mts", import.meta.url)),
      run: hashFile(runPath),
      stats: hashFile(statsPath),
      utils: hashFile(utilsPath),
      worker: hashFile(workerPath),
      fixtures: Object.fromEntries(
        [...new Set(selected.map((fixture) => fixture.fixturePath))]
          .map((path) => [relativeToRepo(path), hashFile(path)])
      )
    },
    executionOrder,
    results,
    crossLibrary
  }
  const path = reportPath(runId, options.target, "single")
  const session = new RunSession(report, path)
  let failure
  try {
    for (const [scenario, group] of groups) {
      const calibrations = new Map()
      const byTarget = new Map(group.map((fixture) => [fixture.target, []]))
      report.pending = { scenario, calibrations: {}, measurements: Object.fromEntries(byTarget) }
      for (const fixture of group) {
        session.progress(`${fixture.target}: calibrating`)
        const calibration = await session.calibrate(fixture, defaults)
        calibrations.set(fixture, calibration)
        report.pending.calibrations[fixture.target] = calibration
        session.checkpoint()
      }
      const batchSize = scenarioBatchSize(group, calibrations)
      for (let round = 0; round < defaults.rounds; round++) {
        for (const fixture of rotate(group, round % group.length)) {
          session.progress(
            `[${results.length}/${selected.length} complete] ${fixture.target}: round ${round + 1}/${defaults.rounds}`
          )
          const measurement = await session.measure(fixture, defaults, batchSize)
          const measurements = byTarget.get(fixture.target)
          measurements.push(measurement)
          executionOrder.push({ scenario, round: round + 1, target: fixture.target })
          if (measurements.length === defaults.rounds) {
            const aggregate = aggregateMeasurements(measurements)
            results.push({ fixture, batchSize, calibration: calibrations.get(fixture), measurements, aggregate })
            session.log(
              `${fixture.target}: ${formatNs(aggregate.median)} per operation${options.quick ? " (preliminary)" : ""}`
            )
          }
          session.checkpoint()
        }
      }
      delete report.pending
    }
    for (const [scenario, group] of Map.groupBy(results, (result) => result.fixture.scenario)) {
      const effect = group.find((result) => result.fixture.implementation === "effect")
      if (!effect) continue
      for (const candidate of group) {
        if (candidate.fixture.implementation === "effect") continue
        crossLibrary.push({
          scenario,
          implementation: candidate.fixture.implementation,
          comparison: analyzePairs(
            effect.measurements.map((item) => item.nsPerOp),
            candidate.measurements.map((item) => item.nsPerOp),
            {
              iterations: defaults.bootstrapIterations,
              seed: defaults.bootstrapSeed
            }
          )
        })
      }
    }
  } catch (error) {
    failure = error
    throw error
  } finally {
    session.finish(failure)
  }
  const comparisons = new Map(crossLibrary.map((item) => [`${item.scenario}/${item.implementation}`, item]))
  printTable(
    ["scenario", "family", "implementation", "ns/op", "mad", "vs Effect"],
    results.map((result) => {
      const comparison = comparisons.get(`${result.fixture.scenario}/${result.fixture.implementation}`)
      return [
        result.fixture.scenario,
        result.fixture.family,
        result.fixture.implementation,
        formatNs(result.aggregate.median),
        formatNs(result.aggregate.mad),
        comparison ? `${comparison.comparison.ratio.toFixed(3)}x` : "-"
      ]
    })
  )
  process.stdout.write(`\nReport: ${relativeToRepo(path)}\n`)
}

try {
  await main()
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : error}\n`)
  process.exitCode ||= 1
}
