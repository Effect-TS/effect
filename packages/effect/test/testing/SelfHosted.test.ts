import { assert, describe, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

// The tests of effect/testing run on effect-test itself; vitest runs effect-test
// on them, so CI runs them too. Its output, failures included, is the message.
const bin = fileURLToPath(new URL("../../../test/src/bin.ts", import.meta.url))
const config = fileURLToPath(new URL("./test.config.ts", import.meta.url))

describe("effect/testing on effect-test", () => {
  it("passes", () => {
    const result = spawnSync(process.execPath, [bin, "--config", config], { encoding: "utf8", timeout: 120_000 })
    assert.strictEqual(result.status, 0, `${result.stdout}${result.stderr}`)
  }, 120_000)
})
