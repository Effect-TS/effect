import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { loadRegistry, parseArgs, reportTargets, resolveDefaults, selectFixtures } from "../utils.mts"

describe("runtimeperf feedback options", () => {
  const { config, fixtures } = loadRegistry()

  it("keeps full defaults and allows explicit overrides of quick settings", () => {
    assert.equal(resolveDefaults(config, parseArgs([])).rounds, config.defaults.rounds)
    const quick = resolveDefaults(config, parseArgs(["--quick", "--time", "200"]))
    assert.equal(quick.rounds, 3)
    assert.equal(quick.timeMs, 200)
    assert.equal(quick.warmupTimeMs, 100)
    assert.throws(() => parseArgs(["--quick", "--fail-on-regression"], { compare: true }), /preliminary/)
  })

  it("selects a representative subset and intersects implementation and family filters", () => {
    const options = parseArgs(["schema-codegen", "--preset", "smoke", "--implementation", "effect-jit"])
    const selected = selectFixtures(fixtures, options)
    assert.equal(selected.length, 6)
    assert.ok(selected.every((fixture) => fixture.implementation === "effect-jit"))
    assert.equal(selectFixtures(fixtures, { ...options, family: "checks" }).length, 2)
    assert.throws(() => selectFixtures(fixtures, { ...options, preset: "missing" }), /No runtimeperf/)
    for (const suite of config.suites) {
      for (const selectors of Object.values(suite.presets ?? {})) {
        for (const selector of selectors) {
          assert.ok(
            fixtures.some((fixture) =>
              fixture.suite === suite.name && (fixture.name === selector || fixture.scenario === selector)
            ),
            selector
          )
        }
      }
    }
  })

  it("selects completed classifications or unfinished cases without reusing measurements", () => {
    const report = {
      kind: "comparison",
      selectedTargets: ["a", "b", "c", "d"],
      results: [
        { fixture: { target: "a" }, comparison: { status: "improvement" } },
        { fixture: { target: "b" }, comparison: { status: "regression" } },
        { fixture: { target: "c" }, comparison: { status: "inconclusive" } }
      ]
    }
    assert.deepEqual([...reportTargets(report, "regression,inconclusive")], ["b", "c"])
    assert.deepEqual([...reportTargets(report, "unfinished")], ["d"])
    assert.deepEqual([...reportTargets(report)], ["a", "b", "c", "d"])
    assert.deepEqual([...reportTargets({ kind: "comparison", results: report.results }, "regression")], ["b"])
    assert.throws(() => reportTargets({ ...report, kind: "single" }, "regression"), /comparison report/)
    assert.throws(() => parseArgs(["--status", "regression"]), /requires --from-report/)
    assert.throws(() => parseArgs(["--from-report", "example.json", "--status", "typo"]), /Unknown report status/)
  })
})
