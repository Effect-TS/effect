import { compile, prove } from "#tla"
import ts from "@typescript/typescript6"
import { expect, it } from "vitest"
import { failureProof } from "./proofs/failure.ts"
import { lookupProof } from "./proofs/getCont.ts"
import { inlineProof } from "./proofs/inline.ts"
import { sourceFile } from "./proofs/interpreter.ts"
import { runLoopProof } from "./proofs/runLoop.ts"
import { successes, successProof } from "./proofs/success.ts"
import { whileDriver } from "./proofs/whileLoop.ts"
import { yieldProof } from "./proofs/yieldNow.ts"

// Keep production loop syntax intact. Fail if the named declaration no
// longer contains exactly one loop of the requested kind.
const select = (path: string, name: string, matches: (node: ts.Node) => boolean) => {
  const source = sourceFile(path)
  const loops: Array<ts.Node> = []
  const visit = (node: ts.Node) => {
    if (matches(node)) loops.push(node)
    else ts.forEachChild(node, visit)
  }
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(source) === name) visit(declaration)
    }
  }
  expect(loops).toHaveLength(1)
  return loops[0]
}

const loop = (path: string, name: string, kind: ts.SyntaxKind) =>
  select(path, name, (node) => node.kind === kind).getText()

const verifyLoop = async (source: string) => {
  const spec = await compile({ source, fileName: "scan.ts" })
  const result = await prove({
    ...spec,
    workers: 1,
    loops: { scan: { decreases: "remaining", ensures: "post" } }
  })
  expect(result.missingProofCount).toBe(0)
  expect(result.omittedProofCount).toBe(0)
  const obligations = result.obligations
  expect(obligations.some((o) => o.text.includes("remaining' < remaining"))).toBe(true)
  expect(obligations.some((o) => o.text.includes("=> post"))).toBe(true)
  if (/\bbreak\b/.test(source)) {
    expect(obligations.some((o) => o.text.includes("post'"))).toBe(true)
  }
  expect(obligations.filter((o) => o.status !== "proved" && o.status !== "trivial")).toEqual([])
}

it("Array.dropWhile stops at the first false predicate or the end", { timeout: 120_000 }, async () => {
  // Each boolean represents the result of a total, pure predicate at its index.
  await verifyLoop(`
    let input: boolean[]
    let i = 0
    function predicate(value: boolean, index: number) { return value }
    export function scan() {
      ${loop("Array.ts", "dropWhile", ts.SyntaxKind.WhileStatement)}
    }
    export function valid(): boolean {
      return i >= 0 && i <= input.length && input.every((value, index) => index >= i || value)
    }
    function remaining() { return input.length - i }
    function post() { return i === input.length || !input[i] }
  `)
})

it("prettyLoggerTty logs each remaining message once", { timeout: 120_000 }, async () => {
  // Model the unprocessed suffix and count synchronous, nonthrowing calls.
  await verifyLoop(`
    let message: number[]
    let messageIndex = 0
    let calls = 0
    let ordered = true
    function redact(value: number) { return value }
    function log(value: number) {
      ordered = ordered && value === message[calls]
      calls++
    }
    export function scan() {
      ${loop("internal/effect.ts", "prettyLoggerTty", ts.SyntaxKind.ForStatement)}
    }
    export function valid(): boolean {
      return ordered && calls === messageIndex && messageIndex >= 0 && messageIndex <= message.length
    }
    function remaining() { return message.length - messageIndex }
    function post() { return calls === message.length }
  `)
})

it(
  "Stream.changesWith finishes with distinct adjacent outputs and tracks the last value",
  { timeout: 120_000 },
  async () => {
    // A subsequent chunk with an arbitrary prior value and integer equality.
    await verifyLoop(`
    let arr: number[]
    let prior: number
    let last = prior
    let i = 0
    const out: number[] = []
    function f(a: number, b: number) { return a === b }
    export function scan() {
      ${loop("Stream.ts", "changesWith", ts.SyntaxKind.ForStatement)}
    }
    export function valid(): boolean {
      return i >= 0 && i <= arr.length && out.length <= i &&
        (i === 0 ? last === prior : last === arr[i-1]) &&
        (out.length === 0 ? last === prior : out[out.length-1] === last) &&
        out.every((value, index) => value !== (index === 0 ? prior : out[index-1]))
    }
    function remaining() { return arr.length - i }
    function post() { return i === arr.length }
  `)
  }
)

it("Array.groupWith stops before the first unequal element", { timeout: 120_000 }, async () => {
  // A nonempty integer sequence with an arbitrary head.
  await verifyLoop(`
    let tail: number[]
    let h: number
    let as = [h, ...tail]
    let i = 1
    const out = [h]
    function isEquivalent(a: number, b: number) { return a === b }
    export function scan() {
      ${loop("Array.ts", "groupWith", ts.SyntaxKind.ForStatement)}
    }
    export function valid(): boolean {
      return i >= 1 && i <= as.length && out.length === i &&
        out.every((value, index) => value === h && value === as[index])
    }
    function remaining() { return as.length - i }
    function post() { return i === as.length || as[i] !== h }
  `)
})

it(
  "The While primitive pairs each successful body with one step before checking again",
  { timeout: 120_000 },
  async () => {
    // A finite run has one true check per payload followed by a false check.
    // Observe order and payloads at the call sites, independently of forEach.
    await verifyLoop(`
    let results: number[]
    let checks = 0
    let calls = 0
    let steps = 0
    let ordered = true
    ${
      whileDriver({
        observeGuard: "ordered = ordered && checks === steps && calls === steps; checks++;",
        guard: "checks <= results.length",
        observeBody: "ordered = ordered && checks === calls + 1 && frames === 1; calls++;",
        body: "results[calls - 1]",
        step: "{ ordered = ordered && steps < calls && value === results[steps]; steps++ }"
      })
    }
    export function valid(): boolean {
      return !dispatchError && ordered && steps >= 0 && calls <= results.length &&
        calls === steps + frames && checks === (ended ? calls + 1 : calls) &&
        (frames === 0 || (frames === 1 && payload === results[steps])) &&
        (!ended || (frames === 0 && calls === results.length))
    }
    function remaining() { return results.length - calls }
    function post() { return ended && steps === results.length && frames === 0 }
  `)
  }
)

it("forEachSequential collects successful array results in order", { timeout: 120_000 }, async () => {
  const branch = select(
    "internal/effect.ts",
    "forEachSequential",
    (node) =>
      ts.isIfStatement(node) && node.expression.getText() === "iterate === arrayValues && Array.isArray(iterable)"
  )
  if (!ts.isIfStatement(branch) || !ts.isBlock(branch.thenStatement)) throw new Error("Expected array branch")
  const calls = branch.thenStatement.statements.flatMap((s) =>
    ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) &&
      s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && s.expression.left.getText() === "loop" &&
      ts.isCallExpression(s.expression.right) &&
      s.expression.right.expression.getText() === "whileLoop" ?
      [s.expression.right] :
      []
  )
  expect(calls).toHaveLength(1)
  expect(calls[0].arguments).toHaveLength(1)
  const config = calls[0].arguments[0]
  if (!ts.isObjectLiteralExpression(config)) throw new Error("Expected whileLoop options")
  const [guard, body, step] = config.properties.map((p) => {
    if (!ts.isPropertyAssignment(p) || !ts.isArrowFunction(p.initializer)) throw new Error("Expected callback")
    expect(p.initializer.modifiers).toBeUndefined()
    return p.initializer
  })
  expect(config.properties.map((p) => p.name?.getText())).toEqual(["while", "body", "step"])
  expect(guard.parameters).toHaveLength(0)
  expect(body.parameters).toHaveLength(0)
  expect(ts.isBlock(step.body)).toBe(true)
  expect(step.parameters.map((p) => p.getText())).toEqual(["b"])
  // Inline the array callbacks at the primitive call sites.
  await verifyLoop(`
    let items: number[]
    let index = 0
    let length = Math.trunc(items.length)
    const out: number[] = []
    function f(item: number, i: number) { return item }
    ${
    whileDriver({
      guard: guard.body.getText(),
      body: body.body.getText(),
      step: `{ const b = value; ${step.body.getText()} }`
    })
  }
    export function valid(): boolean {
      return !dispatchError && index >= 0 && index <= length && length === items.length &&
        (frames === 0 || (frames === 1 && index > 0 && payload === items[index-1])) &&
        (!ended || (frames === 0 && index === length)) &&
        out.length + frames === index && out.every((value, j) => value === items[j])
    }
    function remaining() { return length - index }
    function post() { return frames === 0 && out.length === items.length }
  `)
})

it(
  "FiberImpl.getCont selects the nearest handler and invokes each visited hook once",
  { timeout: 120_000 },
  async () => {
    await verifyLoop(lookupProof())
  }
)

for (const kind of Object.keys(successes) as Array<keyof typeof successes>) {
  it(kind + " delivers one value per matching frame and yields at exhaustion", { timeout: 120_000 }, async () => {
    await verifyLoop(successProof(kind))
  })
}

it(
  "Failure skips interruptible handlers and filters typed errors only after skipping recovery",
  { timeout: 120_000 },
  async () => {
    await verifyLoop(failureProof())
  }
)

it("FiberImpl.runLoop resumes saved instructions before testing the budget again", { timeout: 120_000 }, async () => {
  await verifyLoop(runLoopProof())
})

it("FiberImpl.yieldNow suppresses stale scheduled tasks after the first resumption", { timeout: 120_000 }, async () => {
  await verifyLoop(yieldProof())
})

it(
  "succeedWith bounds inline recursion and preserves values across map continuations",
  { timeout: 120_000 },
  async () => {
    await verifyLoop(inlineProof())
  }
)
