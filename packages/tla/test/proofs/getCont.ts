import ts from "@typescript/typescript6"
import { fiberMethod, statements, unsupported } from "./interpreter.ts"

// Tags are relative to the requested channel. Nonpositive frames skip,
// 1 runs a hook and skips, 2 matches, 3 runs a hook and matches,
// 4 overrides without a match, and higher tags override a match.
export const lookupProof = () => {
  const body = fiberMethod("getCont", "symbol")
  const [entry, loop] = body.statements
  if (
    body.statements.length !== 2 || !ts.isIfStatement(entry) || entry.elseStatement ||
    !ts.isWhileStatement(loop) || loop.expression.kind !== ts.SyntaxKind.TrueKeyword
  ) return unsupported(body)

  const lower = statements({
    condition(node) {
      switch (node.getText()) {
        case "this._deferredInterrupt":
          return "pending"
        case "!op":
          return "!present"
        case "all !== undefined":
          return "all"
        case "cont":
          return "cont"
        case "op[symbol]":
          return "op === 2 || op === 3 || op > 4"
        default:
          return unsupported(node)
      }
    },
    operation(node) {
      switch (node.getText()) {
        case "this._deferredInterrupt = false":
          return "pending = false;"
        case "return deferredInterruptCont":
          return "{ answer = 4; break }"
        case "const op = this._stack.pop()":
          return `const present = depth > 0
            if (present) depth--
            const op = present ? stack[depth] : 0`
        case "return undefined":
          return "{ answer = 1; break }"
        case "const all = op[contAll]":
          return "const all = op === 1 || op >= 3"
        case "const cont = all.call(op, this)":
          return `if (depth === witness) hooks++
            const cont = op >= 4`
        case "(cont as any)[symbol] = cont":
          return "installed = true;"
        case "return cont as any":
          return "{ answer = 3; break }"
        case "return op as any":
          return "{ answer = 2; break }"
        default:
          return unsupported(node)
      }
    }
  })
  // The prelude runs only at entry. Every fallthrough in the production
  // loop takes one more step. A return ends this invocation.
  return `
    let stack: number[]
    let witness: number
    let interrupt: boolean
    let pending = interrupt
    let depth = stack.length
    let answer = 0
    let hooks = 0
    let installed = false
    export function scan() {
      while (answer === 0) {
        if (depth === stack.length) { ${lower(entry)} }
        ${lower(loop.statement)}
      }
    }
    export function valid(): boolean {
      return depth >= 0 && depth <= stack.length &&
        (answer === 0 ? pending === interrupt && (!interrupt || depth === stack.length) : !pending) &&
        (interrupt ? depth === stack.length && (answer === 0 || answer === 4) : answer >= 0 && answer <= 3) &&
        installed === (answer === 3) &&
        (answer !== 1 || depth === 0) &&
        (answer !== 2 || (depth < stack.length && (stack[depth] === 2 || stack[depth] === 3))) &&
        (answer !== 3 || (depth < stack.length && stack[depth] >= 4)) &&
        (witness < depth || witness >= stack.length ||
          ((witness === depth && (answer === 2 || answer === 3)) || stack[witness] < 2)) &&
        hooks === (witness >= depth && witness < stack.length &&
          (stack[witness] === 1 || stack[witness] >= 3) ? 1 : 0)
    }
    function remaining() { return depth }
    function post() { return answer !== 0 && !pending }
  `
}
