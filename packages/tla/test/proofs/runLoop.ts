import ts from "@typescript/typescript6"
import { fiberMethod, statements, unsupported } from "./interpreter.ts"

// The instruction at i returns i + 1, except the last one, which signals
// an Exit. Automatic yield schedules the same instruction for a fresh slice.
// No tracer, interruption, explicit suspension, throwing or reentrancy.
export const runLoopProof = () => {
  const body = fiberMethod("runLoop", "effect")
  const outer = body.statements.at(-1)
  if (
    !outer || !ts.isTryStatement(outer) || outer.catchClause || !outer.finallyBlock ||
    outer.tryBlock.statements.length !== 1
  ) return unsupported(body)
  const loop = outer.tryBlock.statements[0]
  if (
    !ts.isWhileStatement(loop) || loop.expression.kind !== ts.SyntaxKind.TrueKeyword ||
    !ts.isBlock(loop.statement) || loop.statement.statements.length !== 1
  ) return unsupported(loop)
  const inner = loop.statement.statements[0]
  if (!ts.isTryStatement(inner) || inner.finallyBlock) return unsupported(inner)

  const restore = statements({
    condition: unsupported,
    operation(node) {
      switch (node.getText().replace(/\s*;$/, "")) {
        case "this._running = prevRunning":
          return "running = false;"
        case "(globalThis as any)[currentFiberTypeId] = prevFiber":
          return ";"
        default:
          return unsupported(node)
      }
    }
  })(outer.finallyBlock)

  // A positive request without preventYield is encoded as 1. Tag 3
  // requests a yield with preventYield set. The other cases decline.
  const condition = (node: ts.Expression): string => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      return `(${condition(node.left)} && ${condition(node.right)})`
    }
    switch (node.getText()) {
      case "this._deferredInterrupt":
        return "false"
      case "current === Yield":
        return "current === -1"
      case "ExitTypeId in yielded":
        return "isExit"
      case "!resuming":
        return "!resuming"
      case "!yielding":
        return "!yielding"
      case "!cache.preventYield":
        return "decision < 2"
      case "cache.scheduler.shouldYield(this as any)":
        return "(decision === 1 || decision === 3)"
      default:
        return unsupported(node)
    }
  }
  const lower = statements({
    condition,
    beforeCondition(node) {
      if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) return ""
      // The left operand is exactly the condition under which JS evaluates
      // the scheduler call. Check this even when the scheduler would decline.
      if (node.right.getText() !== "cache.scheduler.shouldYield(this as any)") return unsupported(node)
      return `correct = correct && ((${condition(node.left)}) === (!wasScheduled && decision < 2));`
    },
    operation(node) {
      const text = node.getText().replace(/\s*;$/, "").replace(/\s+/g, " ")
      switch (text) {
        case "const prevFiber = (globalThis as any)[currentFiberTypeId]":
        case "(globalThis as any)[currentFiberTypeId] = this":
        case "const prevRunning = this._running":
        case "this._yielded = undefined":
        case "this._deferredInterrupt = false":
          return ";"
        case "this._running = true":
          return "running = true;"
        case "let yielding = false":
          return "yielding = false;"
        case "let resuming = this._autoYielded":
          return "resuming = automatic;"
        case "this._autoYielded = false":
          return "automatic = false;"
        case "let current: Primitive | Yield = effect":
          return "current = saved;"
        case "this.currentOpCount = resuming ? 1 : 0":
          return "ops = resuming ? 1 : 0;"
        case "this.currentOpCount++":
          return "ops++;"
        case "const cache = this.cache":
          return "const decision = current < plan.length ? plan[current] : last;"
        case "yielding = true":
        case "resuming = false":
          return text + ";"
        case "current = this.yieldNow(current as Primitive, 0, true)":
          return `correct = correct && !wasScheduled && decision === 1 && current === pc
            saved = current
            automatic = true
            current = -1
            terminal = false`
        case "current = cache.tracerContext ? cache.tracerContext(current as any, this) : (current as any)[evaluate](this)":
          return `correct = correct && running && current === pc && ops > 0 &&
              (wasScheduled ? ops === 2 : decision !== 1)
            terminal = current === plan.length
            current = terminal ? -1 : current + 1
            pc++`
        case "const yielded = this._yielded!":
          return "const isExit = terminal;"
        case "return yielded":
          return `{ ${restore} ended = true; break }`
        case "return Yield":
          return `{ ${restore} continue }`
        // A deferred interrupt is excluded. Fail closed if this changes.
        case "current = failCause(this._interruptedCause!) as any":
        case "yielded()":
          return "correct = false;"
        case "continue":
          return "continue;"
        default:
          return unsupported(node)
      }
    }
  })

  return `
    let plan: number[]
    let last: number
    let pc = 0
    let current = 0
    let saved = 0
    let running = false
    let automatic = false
    let resuming = false
    let yielding = false
    let terminal = false
    let ended = false
    let correct = true
    let ops = 0
    export function scan() {
      while (!ended) {
        if (!running) {
          ${body.statements.slice(0, -1).map(lower).join("\n")}
          continue
        }
        const wasScheduled = resuming
        ${lower(inner.tryBlock)}
      }
    }
    export function valid(): boolean {
      return correct && ops >= 0 && pc >= 0 &&
        (ended ? pc === plan.length + 1 && terminal && !running && !automatic :
          pc <= plan.length && !terminal &&
          (running ? (!resuming || ops === 1) && !yielding && !automatic && current === pc :
            saved === pc && (automatic || pc === 0)))
    }
    function remaining() { return 3 * (plan.length + 1 - pc) + (running ? (resuming ? 0 : 2) : (automatic ? 1 : 3)) }
    function post() { return ended && pc === plan.length + 1 }
  `
}
