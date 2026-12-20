import { parseModule } from "#tla"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { expect, it } from "vitest"
import { implementation, proveAll } from "./proofs/all.induction.ts"
import { files } from "./proofs/sources.ts"

const change = (before: string | RegExp, after: string) => {
  const input = new Map(files)
  const source = input.get(implementation)!
  const changed = source.replace(before, () => after)
  expect(changed !== source).toBe(true)
  input.set(implementation, changed)
  return input
}

it("checks the checkout and emits source-bound obligations", { timeout: 180_000 }, async () => {
  const report = await proveAll()
  expect(report.checked).toBeGreaterThan(0)
  expect(report.count).toBeGreaterThan(0)
  for (const batch of report.batches) expect(batch).toContain(report.revision)
  expect(report.readsChecked).toBeGreaterThan(report.count)
  expect(report.assertions).toBeGreaterThan(report.count)
  expect(report.batches[0]).toContain("Load(TRUE,Store(m,w),r)")
  let count = 0
  for (const { source } of report.models()) {
    parseModule(source)
    if (count++ === 0) {
      expect(source).toContain("\"closure\"")
      expect(source).toContain("\"store\"")
      expect(source).toContain("\"notify\"")
      expect(source).toContain("Passed(valid,heap,op)")
      expect(source).toContain("\"expect\"")
      expect(source).toContain("\"assert\"")
    }
  }
  expect(count).toBeGreaterThan(1)
})

it("rejects the coordinator immediately before #12054", { timeout: 120_000 }, async () => {
  const old = readFileSync(new URL("./proofs/iterateConcurrentImpl.before.txt", import.meta.url), "utf8")
  // Extracted with sed -n '/^const iterateConcurrentImpl =/,/^}/p' from
  // packages/effect/src/internal/effect.ts at 53597b351b6677a2a6e8f7b84cfebd960aaafe11.
  expect(createHash("sha256").update(old).digest("hex")).toBe(
    "1c659f3d2614c6b17a66faa112cce0554ad5623960138c1d8f961aa6621fce1e"
  )
  const input = change(/^const iterateConcurrentImpl = [\s\S]*?^}\n/m, old)
  input.set(implementation, input.get(implementation)!.replace("  causeDie,\n", ""))
  await expect(proveAll(input)).rejects.toThrow(/Unproved (join|interrupt) in-flight fork/)
})

it.each(
  [
    ["fibers.size < concurrency", "fibers.size <= concurrency", /Unproved concurrency limit/],
    ["state.out[index] = exit.value", "state.out[index + 1] = exit.value", /Unproved result index/],
    ["resume = onInterrupted", "resume = resume", /Unproved cleanup continuation/],
    ["options?.discard ? void_ : succeed([])", "succeed([])", /Unproved published output/],
    ["if (key in out)", "if (false)", /Unproved bypass inherited setter/],
    ["if (exit._tag === \"Failure\") return exit", "if (exit._tag === \"Failure\") return", /Unproved/],
    ["causeElectDefects(causeCombine(terminal.cause, cause))", "cause", /Unproved terminal exit/],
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
