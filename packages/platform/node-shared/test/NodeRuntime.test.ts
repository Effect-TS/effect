import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

const fixture = fileURLToPath(new URL("fixtures/node-runtime.ts", import.meta.url))

const runFixture = (mode: string, signal: NodeJS.Signals) =>
  Effect.callback<{ code: number | null; signal: NodeJS.Signals | null; stdout: string }>((resume) => {
    const child = spawn(process.execPath, [fixture, mode], { stdio: ["ignore", "pipe", "inherit"] })
    let stdout = ""
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (data) => {
      stdout += data
      if (stdout === "ready\n") child.kill(signal)
    })
    child.on("close", (code, signal) => resume(Effect.succeed({ code, signal, stdout })))
    return Effect.sync(() => child.kill("SIGKILL"))
  })

describe.skipIf(process.platform === "win32")("NodeRuntime.runMain", { timeout: 30_000 }, () => {
  it.effect.each(["SIGINT", "SIGTERM"] as const)(
    "reraiseSignal terminates by %s after finalizers",
    (signal) =>
      Effect.gen(function*() {
        const result = yield* runFixture("reraise", signal)
        assert.deepStrictEqual(result, { code: null, signal, stdout: "ready\nfinalized\n" })
      })
  )

  it.effect("exits with the teardown code by default", () =>
    Effect.gen(function*() {
      const result = yield* runFixture("default", "SIGTERM")
      assert.deepStrictEqual(result, { code: 130, signal: null, stdout: "ready\nfinalized\n" })
    }))

  it.effect("reraiseSignal falls back to the teardown code when the process survives", () =>
    Effect.gen(function*() {
      const result = yield* runFixture("listener", "SIGTERM")
      assert.deepStrictEqual(result, { code: 130, signal: null, stdout: "ready\nfinalized\n" })
    }))
})
