import { assert, describe, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

const effectTest = (cwd: string, ...args: Array<string>) => {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", timeout: 30_000 })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

describe("effect-test", () => {
  it("runs the projects of test.config.ts, and exits with 1 when a test failed", () => {
    const { status, stdout } = effectTest(fixture("project"))
    assert.strictEqual(status, 1)
    assert.include(stdout, "✓ [math] specs/math.test.ts (2 passed)")
    assert.include(stdout, "✗ [math] specs/strings.test.ts (1 failed)")
    assert.include(stdout, "not a string")
    assert.include(stdout, "Tests: 2 passed, 1 failed")
  }, 30_000)

  it("runs the files whose path contains an argument, and exits with 0 when nothing failed", () => {
    const { status, stdout } = effectTest(fixture("project"), "math")
    assert.strictEqual(status, 0)
    assert.notInclude(stdout, "strings.test.ts")
  }, 30_000)

  it("selects tests by tag, and lists them", () => {
    const { status, stdout } = effectTest(fixture("project"), "--tag", "slow", "--list")
    assert.strictEqual(status, 0)
    assert.include(stdout, "specs/math.test.ts › math › divides")
    assert.notInclude(stdout, "adds")
  }, 30_000)

  it("exits with 2 when the arguments are wrong", () => {
    const { status, stderr } = effectTest(fixture("project"), "--project", "e2e")
    assert.strictEqual(status, 2)
    assert.include(stderr, `no project named "e2e"`)
  }, 30_000)

  it("without a configuration file, runs every *.test.ts file below the working directory", () => {
    const { status, stdout } = effectTest(fixture("no-config"))
    assert.strictEqual(status, 0)
    assert.include(stdout, "✓ [default] alone.test.ts (1 passed)")
  }, 30_000)
})
