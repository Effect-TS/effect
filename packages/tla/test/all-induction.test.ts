import { parseModule } from "#tla"
import { Sources } from "#tla/symbolic"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { expect, it } from "vitest"
import { implementation, proveAll } from "./proofs/all.induction.ts"
import { causeInduction } from "./proofs/causes.ts"
import { startup } from "./proofs/reentrant.ts"
import { files } from "./proofs/sources.ts"

const change = (before: string | RegExp, after: string) => {
  const input = new Map(files)
  const source = input.get(implementation)!
  const changed = source.replace(before, () => after)
  expect(changed !== source).toBe(true)
  input.set(implementation, changed)
  return input
}

it("checks the checkout and emits source-bound obligations", { timeout: 300_000 }, async () => {
  const report = await proveAll()
  expect(report.checked).toBeGreaterThan(0)
  expect(report.count).toBeGreaterThan(0)
  for (const batch of report.batches) expect(batch).toContain(report.revision)
  expect(report.readsChecked).toBeGreaterThan(report.count)
  expect(report.assertions).toBeGreaterThan(report.count)
  expect(report.batches[0]).toContain("Load(TRUE,Store(m,w),r)")
  // Module boundaries depend on the number of paths in each lemma.
  const missing = new Set(["closure", "store", "notify", "expect", "assert"])
  let count = 0
  for (const { source } of report.models()) {
    parseModule(source)
    expect(source).toContain("Passed(valid,heap,op)")
    count++
    for (const op of missing) {
      if (source.includes(`"${op}"`)) missing.delete(op)
    }
  }
  expect(count).toBeGreaterThan(1)
  expect([...missing]).toEqual([])
})

it("joins a worker starting during sibling failure and rejects the coordinator before #12054", () => {
  expect(() => startup(new Sources(files), implementation)).not.toThrow()
  const old = readFileSync(new URL("./proofs/iterateConcurrentImpl.before.txt", import.meta.url), "utf8")
  // Extracted with sed -n '/^const iterateConcurrentImpl =/,/^}/p' from
  // packages/effect/src/internal/effect.ts at 53597b351b6677a2a6e8f7b84cfebd960aaafe11.
  expect(createHash("sha256").update(old).digest("hex")).toBe(
    "1c659f3d2614c6b17a66faa112cce0554ad5623960138c1d8f961aa6621fce1e"
  )
  const input = change(/^const iterateConcurrentImpl = [\s\S]*?^}\n/m, old)
  input.set(implementation, input.get(implementation)!.replace("  causeDie,\n", ""))
  expect(() => startup(new Sources(input), implementation)).toThrow(/Unproved (join|interrupt) in-flight fork/)
})

it.each(
  [
    ["fibers.size < concurrency", "fibers.size <= concurrency", /Unproved concurrency limit/],
    ["state.out[index] = exit.value", "state.out[index + 1] = exit.value", /Unproved result index/],
    ["resume = onInterrupted", "resume = resume", /Unproved cleanup continuation/],
    ["options?.discard ? void_ : succeed([])", "succeed([])", /Unproved published output/],
    ["if (key in out)", "if (false)", /Unproved bypass inherited setter/],
    ["if (exit._tag === \"Failure\") return exit", "if (exit._tag === \"Failure\") return", /Unproved/],
    ["causeElectDefects(causeCombine(terminal.cause, cause))", "cause", /Unproved combine composite causes/],
    [
      "const items = Arr.fromIterable(iterable)",
      "const items = Arr.fromIterable(iterable).reverse()",
      /Unsupported symbolic array operation/
    ],
    [
      "record(item, exit, i)\n              pump()",
      "record(item, exit, i)\n              pump()\n              void 0",
      /Unsupported non-tail recursive cut/
    ],
    ["const i = index++", "debugger; const i = index++", /Unsupported .*debugger/]
  ] as const
)("rejects %s changed to %s", { timeout: 120_000 }, async (before, after, error) => {
  await expect(proveAll(change(before, after))).rejects.toThrow(error)
})

const core = "node_modules/effect/src/internal/core.ts"
it.each(
  [
    [
      implementation,
      "hasDies(self) ? Result.fail(causeElectDefects",
      "false ? Result.fail(causeElectDefects",
      /Unproved (recover|propagate)/
    ],
    [
      implementation,
      "reason._tag !== \"Interrupt\"",
      "true",
      /Unproved (ignore late|retain non-interrupt|combine composite)/
    ],
    [implementation, "&& !isDone(reason.error)", "", /Unproved (combine composite|propagate)/],
    [
      implementation,
      "new Die(reason.error, reason.annotations)",
      "new Die(reason.error)",
      /Unproved preserve defect annotations/
    ],
    [
      implementation,
      "return Result.succeed(reason.error)",
      "return Result.succeed(undefined)",
      /Unproved first typed error/
    ],
    [
      implementation,
      "reasons.filter((reason) => reason._tag !== \"Interrupt\")",
      "reasons.filter((reason, i) => i < 10)",
      /Unsupported indexed collection callback/
    ],
    [core, "bucket.some((previous) => Equal.equals(previous, reason))", "false", /Unproved update selected bucket/],
    [core, "reason === self.reasons[i]", "true", /Unproved reuse exactly identical members/]
  ] as const
)("rejects changed cause semantics in %s at %s", (file, before, after, error) => {
  const input = new Map(files)
  const source = input.get(file)!
  const changed = source.replace(before, after)
  expect(changed !== source).toBe(true)
  input.set(file, changed)
  expect(() => causeInduction(new Sources(input), implementation)).toThrow(error)
})
