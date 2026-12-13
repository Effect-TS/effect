import assert from "node:assert/strict"
import type { Profiler, Runtime } from "node:inspector"
import { describe, it } from "node:test"
import { annotatedMessage, annotateStruct, annotateUnion, caseNames, checkedChanging, checkedCustom, shipment, shipmentReady, validate } from "../suites/schema-construction/fixtures.mts"
import { analyzeProfile, classify, shareInterval } from "../suites/schema-construction/profile.mts"
import { loadRegistry } from "../utils.mts"

const frame = (functionName: string, file = ""): Runtime.CallFrame => ({
  functionName,
  url: file ? `file:///repo/packages/effect/${file}` : "",
  scriptId: "1",
  lineNumber: 0,
  columnNumber: 0
})
const make = frame("make", "src/internal/schema/make.ts")
const sync = frame("make", "src/SchemaParser.ts")
const effect = frame("makeEffect", "src/SchemaParser.ts")
const option = frame("makeOption", "src/SchemaParser.ts")
const ast = frame("Objects", "src/SchemaAST.ts")

describe("schema construction fixtures", () => {
  it("checks both directions and rejects invalid input for every profile case", () => {
    for (const name of caseNames) validate(name)
  })

  it("builds the same shipment with fresh or shared child schemas", () => {
    for (const create of [shipment, shipmentReady]) {
      const { run } = create()
      const a = run().ast
      const b = run().ast
      assert.ok(a._tag === "Objects" && b._tag === "Objects")
      assert.notEqual(a, b)
      assert.equal(a.propertySignatures.length, 6)
      assert.equal(a.propertySignatures[0].type, a.propertySignatures[1].type)
      for (let i = 0; i < a.propertySignatures.length; i++) {
        assert.equal(a.propertySignatures[i].type === b.propertySignatures[i].type, create === shipmentReady)
      }
    }
  })

  it("measures annotations on prepared schemas and on newly constructed messages", () => {
    assert.equal(annotateStruct().run().ast.annotations?.title, "Item")
    assert.equal(annotateUnion().run().ast.annotations?.title, "Id")
    const { run } = annotatedMessage()
    const first = run().ast
    const second = run().ast
    assert.equal(first.annotations?.title, "Message")
    assert.ok(first._tag === "Objects" && second._tag === "Objects")
    const [id, label, position] = first.propertySignatures
    assert.notEqual(position.type, second.propertySignatures[2].type)
    assert.equal(id.type.annotations?.title, "Id")
    assert.equal(position.type.annotations?.title, "Position")
    assert.equal(label.type.annotations?.description, "Display name")
  })

  it("changes the bound between calls and keeps custom annotations", () => {
    const { run } = checkedChanging()
    const first = run()
    const second = run()
    assert.equal(first.make(0 as never), 0)
    assert.throws(() => second.make(0 as never))
    assert.equal(second.make(1 as never), 1)
    assert.equal(checkedCustom().run().ast.checks?.[0].annotations?.expected, "non-negative")
  })

  it("pairs the Valibot selection by scenario without expanding the smoke preset", () => {
    const cases = loadRegistry().fixtures.filter((fixture) => fixture.suite === "schema-construction")
    const paired = cases.filter((fixture) => fixture.presets.includes("valibot"))
    const scenarios = Map.groupBy(paired, (fixture) => fixture.scenario)
    assert.equal(scenarios.size, 6)
    for (const [scenario, group] of scenarios) {
      assert.deepEqual(group.map((fixture) => fixture.implementation).sort(), ["effect", "valibot"], scenario)
      assert.equal(group[0].size, group[1].size)
    }
    assert.deepEqual(cases.filter((fixture) => fixture.presets.includes("smoke")).map((fixture) => fixture.name), [
      "literal",
      "composed",
      "union-8"
    ])
  })

  it("constructs distinct schemas and validates the measured result", async () => {
    const cases = loadRegistry().fixtures.filter((fixture) => fixture.suite === "schema-construction")
    assert.ok(cases.length > 0)
    for (const fixture of cases) {
      const { run, validate } = (await import(fixture.fixturePath))[fixture.export]()
      const first = run()
      assert.notEqual(first, run())
      validate(first)
      assert.throws(() => validate(undefined))
    }
  })
})

describe("schema construction attribution", () => {
  it("attributes the type traversal to the maker, without counting it again as AST construction", () => {
    assert.equal(classify([ast, sync, make]), "type-projection")
    assert.equal(classify([frame("", "src/Function.ts"), sync, make]), "type-projection")
    assert.equal(classify([ast, make]), "type-projection")
    assert.equal(classify([frame("", "src/Function.ts"), make]), "type-projection")
    assert.equal(classify([ast, frame("Struct", "src/Schema.ts")]), "ast")
    assert.equal(classify([sync, make]), "make-sync")
    assert.equal(classify([frame("makeConstructorSync", "src/SchemaParser.ts"), sync, make]), "make-sync")
  })
  it("keeps the second effect maker inside the Option adapter", () => {
    assert.equal(classify([effect, option, make]), "make-option")
    assert.equal(classify([effect, make]), "make-effect")
    assert.equal(classify([make]), "schema-object")
    assert.equal(classify([frame("makeStruct", "src/internal/schema/make.ts")]), "schema-object")
    assert.equal(classify([frame("createSchema", "src/internal/schema/make.ts")]), "schema-object")
  })
  it("excludes profiler setup and includes GC only between construction samples", () => {
    const node = (id: number, callFrame: Runtime.CallFrame, children: Array<number> = []): Profiler.ProfileNode => ({
      id,
      callFrame,
      children
    })
    const profile: Profiler.Profile = {
      startTime: 1000,
      endTime: 2000,
      nodes: [
        node(1, frame("(root)"), [2, 3, 4]),
        node(2, frame("dispatch")),
        node(3, frame("constructBatch", "runtimeperf/suites/schema-construction/worker.mts"), [5]),
        node(4, frame("(garbage collector)")),
        node(5, make)
      ],
      samples: [2, 4, 5, 4, 5, 2, 4],
      timeDeltas: [100, 100, 100, 100, 100, 100, 100]
    }
    const result = analyzeProfile(profile)
    assert.equal(result.totalSamples, 3)
    assert.equal(result.excludedSamples, 4)
    assert.equal(result.spanUs, 200)
    assert.equal(result.counts["schema-object"], 2)
    assert.equal(result.counts.gc, 1)
    assert.equal(Object.values(result.counts).reduce((a, b) => a + b, 0), result.totalSamples)
    assert.equal(analyzeProfile({ ...profile, samples: [2], timeDeltas: [100] }).totalSamples, 0)
  })
  it("retains zero shares and uses reproducible process-level intervals", () => {
    assert.deepEqual(shareInterval([0, 0], 100), { mean: 0, low: 0, high: 0 })
    assert.deepEqual(shareInterval([0.2, 0.5, 0.8], 100), shareInterval([0.2, 0.5, 0.8], 100))
    assert.equal(shareInterval([0, 1], 100).mean, 0.5)
    assert.throws(() => shareInterval([]), /assert|false/i)
  })
})
