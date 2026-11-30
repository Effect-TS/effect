import { assert, describe, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const dogfood = fileURLToPath(new URL("./dogfood", import.meta.url))

// Real core test files, translated to effect/testing, run by effect-test on worker threads
describe("dogfood", () => {
  it("runs translated core test files", () => {
    const result = spawnSync(process.execPath, [bin], { cwd: dogfood, encoding: "utf8", timeout: 60_000 })
    assert.strictEqual(result.status, 0, result.stdout + result.stderr)
    assert.include(result.stdout, "✓ [core] Deferred.spec.ts (16 passed)")
    assert.include(result.stdout, "✓ [core] Ref.spec.ts (15 passed)")
    assert.include(result.stdout, "✓ [core] Semaphore.spec.ts (28 passed)")
  }, 60_000)
})
