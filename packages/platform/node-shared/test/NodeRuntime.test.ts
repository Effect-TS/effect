import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { spawn } from "node:child_process"
import { join } from "node:path"

const fixture = join(__dirname, "fixtures", "run-main-signal.ts")

const stopWith = (signal: NodeJS.Signals, args: ReadonlyArray<string>) =>
  Effect.callback<{ readonly code: number | null; readonly signal: NodeJS.Signals | null; readonly stdout: string }>(
    (resume) => {
      const child = spawn(process.execPath, [fixture, ...args], { stdio: ["ignore", "pipe", "inherit"] })
      let stdout = ""
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (data) => {
        stdout += data
        if (stdout === "ready\n") {
          child.kill(signal)
        }
      })
      child.on("error", (error) => resume(Effect.die(error)))
      child.on("close", (code, signal) => resume(Effect.succeed({ code, signal, stdout })))
      return Effect.sync(() => child.kill("SIGKILL"))
    }
  )

describe("NodeRuntime", () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    it.live(`exits with code 130 on ${signal} by default`, () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* stopWith(signal, []), { code: 130, signal: null, stdout: "ready\nfinalized\n" })
      }), { timeout: 15_000 })

    it.live(`ends by ${signal} after finalization with reraiseSignal`, () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* stopWith(signal, ["reraise"]), {
          code: null,
          signal,
          stdout: "ready\nfinalized\n"
        })
      }), { timeout: 15_000 })
  }

  it.live("exits with code 130 on SIGHUP after finalization with handleSighup", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* stopWith("SIGHUP", ["sighup"]), {
        code: 130,
        signal: null,
        stdout: "ready\nfinalized\n"
      })
    }), { timeout: 15_000 })

  it.live("ends by SIGHUP after finalization with handleSighup and reraiseSignal", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* stopWith("SIGHUP", ["sighup", "reraise"]), {
        code: null,
        signal: "SIGHUP",
        stdout: "ready\nfinalized\n"
      })
    }), { timeout: 15_000 })
})
