import { compile, prove } from "#tla"
import ts from "@typescript/typescript6"
import { expect, it } from "vitest"
import { files } from "./proofs/sources.ts"

// Keep production loop syntax intact. Fail if the named declaration no
// longer contains exactly one loop of the requested kind.
const loop = (path: string, name: string, kind: ts.SyntaxKind) => {
  const source = ts.createSourceFile(path, files.get("node_modules/effect/src/" + path)!, ts.ScriptTarget.Latest, true)
  const loops: Array<string> = []
  const visit = (node: ts.Node) => {
    if (node.kind === kind) loops.push(node.getText(source))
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
