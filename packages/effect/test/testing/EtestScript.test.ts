import { assert, describe, it } from "@effect/vitest"
import { execFile } from "node:child_process"
import * as Module from "node:module"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const execute = promisify(execFile)
const script = fileURLToPath(new URL("../../scripts/etest.ts", import.meta.url))
const run = async (...args: Array<string>) => {
  const { stdout } = await execute(process.execPath, [script, "--format", "jsonl", ...args], {
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024
  })
  return stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
}

describe.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
  "repository etest script",
  () => {
    it.skipIf(Module.registerHooks === undefined)(
      "loads the worker RPC protocol without the HTTP router or multipart parser",
      async () => {
        const entry = new URL("../../src/testing/runner/TestRpc.ts", import.meta.url)
        const { stdout } = await execute(process.execPath, [
          "--input-type=module",
          "-e",
          `
            import * as Module from "node:module"
            const files = new Set()
            Module.registerHooks({
              load(url, context, next) {
                if (url.includes("/src/http/")) files.add(url.split("/").at(-1))
                return next(url, context)
              }
            })
            await import(${JSON.stringify(entry.href)})
            console.log(JSON.stringify([...files]))
          `
        ], { timeout: 30_000 })
        const modules = JSON.parse(stdout)
        for (const module of ["HttpRouter.ts", "HttpServerRequest.ts", "Multipart.ts"]) {
          assert.notInclude(modules, module)
        }
      },
      35_000
    )

    it("checks only files assigned to the shard, including an empty shard", async () => {
      const files: Array<string> = []
      for (const shard of ["1/2", "2/2"]) {
        const events = await run("Model.etest", "Digest.etest", "--shard", shard)
        assert.strictEqual(events[0]._tag, "RunStarted")
        assert.lengthOf(events[0].jobs, 1)
        files.push(events[0].jobs[0].file)
      }
      assert.sameMembers(files, [
        "packages/effect/test/testing/Model.etest.ts",
        "packages/effect/test/testing/Digest.etest.ts"
      ])
      assert.deepStrictEqual(await run("Model.etest", "--shard", "2/2"), [])
    }, 100_000)

    it("keeps canary diagnostics out of filtered JSONL output", async () => {
      const events = await run("Model.etest", "--name", "closes the sequence scope")
      assert.strictEqual(events[0]._tag, "RunStarted")
      assert.strictEqual(events.at(-1)._tag, "RunEnded")
    }, 35_000)
  }
)
