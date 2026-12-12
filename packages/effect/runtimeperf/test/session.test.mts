import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { setTimeout } from "node:timers/promises"
import { RunSession } from "../session.mts"

const quiet = { write() {} }
const defaults = { targetBatchTimeNs: 1000, maxBatchSize: 64, timeMs: 1, warmupTimeMs: 1 }
const makeReport = () => ({ results: [], selectedTargets: ["fixture"] })

describe("runtimeperf sessions", () => {
  it("prepares once per revision and uses fresh workers with a compile cache scoped to one run", async () => {
    const root = mkdtempSync(join(tmpdir(), "runtimeperf-session-"))
    const log = join(root, "generation.txt")
    const workers = join(root, "workers.jsonl")
    const fixtures = [1, 2].map((value) => {
      const directory = join(root, `revision-${value}`)
      mkdirSync(directory)
      writeFileSync(
        join(directory, "generate.mjs"),
        `
import { appendFileSync, writeFileSync } from "node:fs"
appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${value}\n`)})
writeFileSync(process.argv[2], "export const value = ${value}")
`
      )
      const fixturePath = join(directory, "fixture.mjs")
      writeFileSync(
        fixturePath,
        `
import { appendFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import assert from "node:assert/strict"
const generated = await import(pathToFileURL(process.env.EFFECT_RUNTIMEPERF_PREPARED))
const worker = { pid: process.pid, cache: process.env.NODE_COMPILE_CACHE }
appendFileSync(${JSON.stringify(workers)}, JSON.stringify(worker) + "\\n")
export const runtimeCase = () => ({ run: () => generated.value, validate: (v) => assert.equal(v, ${value}) })
`
      )
      return { fixturePath, prepare: "generate.mjs", target: "fixture", export: "runtimeCase" }
    })
    try {
      for (let iteration = 0; iteration < 2; iteration++) {
        const report = makeReport()
        const session = new RunSession(report, join(root, `report-${iteration}.json`), { output: quiet })
        let failure
        try {
          for (const fixture of fixtures) {
            const calibration = await session.calibrate(fixture, defaults)
            await session.measure(fixture, defaults, calibration.batchSize)
          }
          assert.equal(report.timings.preparationRuns, 2)
          assert.equal(report.timings.workers, 4)
          assert.equal(new Set(report.preparations.map((p) => p.artifactHash)).size, 2)
        } catch (error) {
          failure = error
          throw error
        } finally {
          session.finish(failure)
        }
        assert.ok(session.directories.every((directory) => !existsSync(directory)))
      }
      assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["1", "2", "1", "2"])
      const entries = readFileSync(workers, "utf8").trim().split("\n").map((line) => JSON.parse(line))
      assert.equal(new Set(entries.map((entry) => entry.pid)).size, 8)
      if (process.env.NODE_COMPILE_CACHE === undefined && process.env.NODE_DISABLE_COMPILE_CACHE !== "1") {
        const first = entries[0].cache
        const second = entries[4].cache
        assert.notEqual(first, second)
        assert.ok(entries.slice(0, 4).every((entry) => entry.cache === first))
        assert.ok(entries.slice(4).every((entry) => entry.cache === second))
        assert.ok(!existsSync(first) && !existsSync(second))
      } else {
        assert.ok(entries.every((entry) => entry.cache === process.env.NODE_COMPILE_CACHE))
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("keeps completed results and pending measurements when a later worker fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "runtimeperf-failure-"))
    const path = join(root, "report.json")
    const report = makeReport()
    const session = new RunSession(report, path, { output: quiet })
    try {
      report.results.push({ fixture: { target: "completed" }, measurements: [123] })
      report.pending = { base: [456], head: [] }
      session.progress("failing worker")
      const fixturePath = join(root, "bad.mjs")
      writeFileSync(fixturePath, "throw new Error(\"fixture failed\")")
      await assert.rejects(session.calibrate({ fixturePath, export: "runtimeCase" }, defaults), /fixture failed/)
      session.finish(new Error("fixture failed"))
      assert.ok(session.directories.every((directory) => !existsSync(directory)))
      const saved = JSON.parse(readFileSync(path, "utf8"))
      assert.equal(saved.complete, false)
      assert.equal(saved.status, "failed")
      assert.equal(saved.results.length, 1)
      assert.deepEqual(saved.pending, { base: [456], head: [] })
      assert.equal(saved.active, "failing worker")
    } finally {
      for (const [signal, handler] of session.handlers) process.off(signal, handler)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("interrupts an active worker and saves an interrupted report", async () => {
    const root = mkdtempSync(join(tmpdir(), "runtimeperf-interrupt-"))
    const path = join(root, "report.json")
    const ready = join(root, "ready")
    const worker = join(root, "wait.mjs")
    writeFileSync(
      worker,
      `import { writeFileSync } from "node:fs"
writeFileSync(${JSON.stringify(ready)}, String(process.pid))
setInterval(() => {}, 1000)
`
    )
    const child = spawn(process.execPath, [
      "--input-type=module",
      "-e",
      `
import { RunSession } from ${JSON.stringify(new URL("../session.mts", import.meta.url).href)}
const report = { results: [{ fixture: { target: "done" } }], selectedTargets: ["done", "waiting"] }
const session = new RunSession(report, ${JSON.stringify(path)})
let failure
try { await session.execute([${JSON.stringify(worker)}]) } catch (error) { failure = error }
finally { session.finish(failure) }
`
    ], { stdio: "ignore" })
    const closed = once(child, "close")
    try {
      const deadline = Date.now() + 5000
      while (!existsSync(ready) && Date.now() < deadline) await setTimeout(10)
      assert.ok(existsSync(ready), "worker should start")
      child.kill("SIGTERM")
      const [code] = await closed
      assert.equal(code, 143)
      const saved = JSON.parse(readFileSync(path, "utf8"))
      assert.equal(saved.status, "interrupted")
      assert.equal(saved.complete, false)
      assert.equal(saved.results.length, 1)
      const pid = Number(readFileSync(ready, "utf8"))
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })
    } finally {
      child.kill("SIGKILL")
      rmSync(root, { recursive: true, force: true })
    }
  })
})
