import { expect, it } from "vitest"
import { implementation, proveAll } from "./proofs/all.induction.ts"
import { files } from "./proofs/sources.ts"

type Edit = readonly [before: string, after: string]

const reject = (name: string, reason: RegExp, ...edits: Array<Edit>) =>
  it(name, { timeout: 180_000 }, async () => {
    const inputs = new Map(files)
    let source = inputs.get(implementation)!
    for (const [before, after] of edits) {
      expect(source).toContain(before)
      source = source.replace(before, () => after)
    }
    inputs.set(implementation, source)
    await expect(proveAll(inputs)).rejects.toThrow(reason)
  })

// Two successful pending children at concurrency two leave a hole at position one.
reject(
  "rejects a shared flag that suppresses the second observer",
  /Unsupported write to captured cell seen/,
  ["let pumping = false", "let pumping = false\n      let seen = false"],
  [
    "record(item, exit, i)\n              pump()",
    "if (!seen) record(item, exit, i)\n              seen = true\n              pump()"
  ]
)

// Two pending children followed by a failure at concurrency three hang on cleanup.
reject("rejects interruption of only the first sibling", /Unsupported Identifier .*sent/, [
  "fibers.forEach((fiber) => fiber.interruptUnsafe(parent.id, annotations))",
  `let sent = false
          fibers.forEach((fiber) => {
            if (!sent) fiber.interruptUnsafe(parent.id, annotations)
            sent = true
          })`
])

// A Set of three successful effects produces [1, 3].
reject("rejects advancing twice per iterator step", /Unproved one iterator advance/, [
  "        state = iterator.next()",
  "        iterator.next()\n        state = iterator.next()"
])

// The first occurrence is the sequential array branch. [undefined] becomes [].
reject("rejects dropping undefined results", /Unsupported observation of payload/, [
  "if (out) out.push(b)",
  "if (out && b !== undefined) out.push(b)"
])

// An ordinary record can have the empty string as an own enumerable key.
reject("rejects omitting an empty record key", /Unsupported observation of record key/, [
  "out[key] = values[i]",
  "if (key) out[key] = values[i]"
])

// Three immediate successes at concurrency two leave a hole at position two.
reject("rejects skipping a write via a symbolic switch", /Unproved (synchronous success|result delivered)/, [
  "state.out[index] = exit.value",
  "switch (index) { case 2: return }\n      state.out[index] = exit.value"
])
