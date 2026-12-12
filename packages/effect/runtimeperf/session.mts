import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { effectDir, hashFile, relativeToRepo, workerPath, writeJson } from "./utils.mts"

export class RunSession {
  constructor(report, path, { output = process.stderr } = {}) {
    this.report = report
    this.path = path
    this.output = output
    this.started = performance.now()
    this.prepared = new Map()
    this.directories = []
    this.compileCache = undefined
    this.child = undefined
    this.signal = undefined
    this.handlers = new Map()
    report.status = "running"
    report.complete = false
    report.workerCompileCache = process.env.NODE_DISABLE_COMPILE_CACHE === "1"
      ? "disabled"
      : process.env.NODE_COMPILE_CACHE === undefined
      ? "per-run"
      : "inherited"
    report.startedAt = new Date().toISOString()
    report.timings = { phasesMs: {}, workerMs: {}, preparationRuns: 0, workers: 0 }
    for (const signal of ["SIGINT", "SIGTERM"]) {
      const handler = () => {
        this.signal = signal
        this.child?.kill("SIGTERM")
      }
      this.handlers.set(signal, handler)
      process.on(signal, handler)
    }
    this.checkpoint()
    this.log(`Report: ${relativeToRepo(path)}`)
  }

  log(message) {
    this.output.write(`[${((performance.now() - this.started) / 1000).toFixed(1)}s] ${message}\n`)
  }

  checkpoint() {
    this.report.elapsedMs = performance.now() - this.started
    this.report.timings.otherMs = Math.max(
      0,
      this.report.elapsedMs - Object.values(this.report.timings.phasesMs).reduce((sum, ms) => sum + ms, 0)
    )
    writeJson(this.path, this.report)
  }

  progress(active) {
    this.assertRunning()
    this.report.active = active
    this.log(active)
    this.checkpoint()
  }

  assertRunning() {
    if (this.signal !== undefined) throw new Error(`Interrupted by ${this.signal}`)
  }

  async time(phase, action) {
    const start = performance.now()
    try {
      return await action()
    } finally {
      const times = this.report.timings.phasesMs
      times[phase] = (times[phase] ?? 0) + performance.now() - start
    }
  }

  async execute(args, env = process.env) {
    this.assertRunning()
    const result = await new Promise((accept, reject) => {
      const child = spawn(process.execPath, args, { cwd: effectDir, env, stdio: ["ignore", "pipe", "pipe"] })
      this.child = child
      let stdout = ""
      let stderr = ""
      let oversized = false
      const collect = (chunk, error) => {
        if (error) stderr += chunk
        else stdout += chunk
        if (stdout.length + stderr.length > 10 * 1024 * 1024) {
          oversized = true
          child.kill("SIGTERM")
        }
      }
      child.stdout.setEncoding("utf8").on("data", (chunk) => collect(chunk, false))
      child.stderr.setEncoding("utf8").on("data", (chunk) => collect(chunk, true))
      child.once("error", reject)
      child.once("close", (code, signal) => {
        if (oversized) reject(new Error("Worker output exceeded 10 MiB"))
        else if (code !== 0) reject(new Error(`${stderr || stdout || `Worker exited with ${signal ?? code}`}`.trim()))
        else accept(stdout)
      })
    }).finally(() => {
      this.child = undefined
    })
    this.assertRunning()
    return result
  }

  async prepare(fixture, fixturePath) {
    if (fixture.prepare === undefined) return undefined
    if (this.prepared.has(fixturePath)) return this.prepared.get(fixturePath)
    this.progress(`Preparing ${fixture.target}`)
    // Keep generated modules inside the target package for self-reference imports.
    const directory = mkdtempSync(join(dirname(fixturePath), ".runtimeperf-prepared-"))
    this.directories.push(directory)
    const file = join(directory, "generated.mjs")
    await this.time("preparation", () => this.execute([resolve(dirname(fixturePath), fixture.prepare), file]))
    this.report.timings.preparationRuns++
    this.report.preparations ??= []
    this.report.preparations.push({
      fixture: fixture.target,
      path: relativeToRepo(fixturePath),
      generatorHash: hashFile(resolve(dirname(fixturePath), fixture.prepare)),
      artifactHash: hashFile(file)
    })
    this.prepared.set(fixturePath, file)
    this.checkpoint()
    return file
  }

  async worker(fixture, fixturePath, mode, args) {
    const prepared = await this.prepare(fixture, fixturePath)
    const env = { ...process.env }
    // Calibration populates Node's module cache for fresh workers in this run.
    // The two revisions have distinct file paths. No live module state is shared.
    if (this.report.workerCompileCache === "per-run") {
      if (this.compileCache === undefined) {
        this.compileCache = mkdtempSync(join(tmpdir(), "effect-runtimeperf-cache-"))
        this.directories.push(this.compileCache)
      }
      env.NODE_COMPILE_CACHE = this.compileCache
    }
    delete env.EFFECT_RUNTIMEPERF_PREPARED
    if (prepared !== undefined) env.EFFECT_RUNTIMEPERF_PREPARED = prepared
    const start = performance.now()
    const stdout = await this.time(`${mode}Workers`, () =>
      this.execute([
        workerPath,
        "--mode",
        mode,
        "--fixture",
        fixturePath,
        "--export",
        fixture.export,
        ...args
      ], env))
    let result
    try {
      result = JSON.parse(stdout)
    } catch {
      throw new Error(`Worker returned invalid JSON: ${stdout}`)
    }
    this.report.timings.workers++
    const workerTime = Object.values(result.timings ?? {}).reduce((sum, ms) => sum + ms, 0)
    this.report.timings.processOverheadMs = (this.report.timings.processOverheadMs ?? 0) +
      Math.max(0, performance.now() - start - workerTime)
    for (const [phase, ms] of Object.entries(result.timings ?? {})) {
      const times = this.report.timings.workerMs
      times[phase] = (times[phase] ?? 0) + ms
    }
    return result
  }

  calibrate(fixture, defaults, path = fixture.fixturePath) {
    return this.worker(fixture, path, "calibrate", [
      "--target-batch-time-ns",
      String(defaults.targetBatchTimeNs),
      "--max-batch-size",
      String(defaults.maxBatchSize)
    ])
  }

  measure(fixture, defaults, batchSize, path = fixture.fixturePath) {
    return this.worker(fixture, path, "measure", [
      "--batch-size",
      String(batchSize),
      "--time-ms",
      String(defaults.timeMs),
      "--warmup-time-ms",
      String(defaults.warmupTimeMs)
    ])
  }

  finish(error) {
    try {
      for (const directory of this.directories) rmSync(directory, { recursive: true, force: true })
    } catch (cleanupError) {
      error ??= cleanupError
      throw cleanupError
    } finally {
      for (const [signal, handler] of this.handlers) process.off(signal, handler)
      this.report.status = this.signal ? "interrupted" : error ? "failed" : "complete"
      this.report.complete = this.report.status === "complete"
      this.report.finishedAt = new Date().toISOString()
      if (error) this.report.error = error instanceof Error ? error.message : String(error)
      if (this.report.complete) {
        delete this.report.active
        delete this.report.pending
      }
      this.checkpoint()
      this.log(
        `${this.report.status}: ${this.report.results.length}/${this.report.selectedTargets.length} cases. Report: ${
          relativeToRepo(this.path)
        }`
      )
      this.log(
        `Phase times: ${
          Object.entries(this.report.timings.phasesMs).map(([name, ms]) => `${name} ${(ms / 1000).toFixed(1)}s`).join(
            ", "
          )
        }`
      )
      if (this.signal) process.exitCode = this.signal === "SIGINT" ? 130 : 143
    }
  }
}
