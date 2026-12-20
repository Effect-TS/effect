import ts from "@typescript/typescript6"
import { methodBody, primitive, returned, statements, unsupported } from "./interpreter.ts"

// Each lookup returns the next continuation and its interruptibility after
// hooks have run. Nonpositive means masked, 1 is an anonymous restoration,
// and greater values are identified handlers. Exhaustion has its own mask.
export const failureProof = () => {
  const body = methodBody(primitive("internal/core.ts", "exitFailCause", "Failure", "makeExit"), "[evaluate]", "fiber")
  const branch = body.statements.find((s) =>
    ts.isIfStatement(s) &&
    s.expression.getText() === "interruptedCause && fiber.interruptible"
  )
  if (!branch || !ts.isIfStatement(branch) || branch.elseStatement || !ts.isBlock(branch.thenStatement)) {
    return unsupported(body)
  }
  const inner = branch.thenStatement.statements
  const index = inner.findIndex(ts.isWhileStatement)
  const loop = inner[index]
  if (!loop || !ts.isWhileStatement(loop) || loop.expression.getText() !== "cont && fiber.interruptible") {
    return unsupported(branch)
  }
  const lookup = `position++
    cont = position < handlers.length
    enabled = cont ? handlers[position] > 0 : exhausted`
  const lower = statements({
    condition(node) {
      switch (node.getText()) {
        case "fiber.cache.stackFrame && needsStackFrame(cause)":
          return "trace"
        case "skippedHandler":
          return "skipped"
        default:
          return unsupported(node)
      }
    },
    operation(node) {
      if (ts.isReturnStatement(node) && node.expression) {
        return returned(node.expression, (expr) => {
          switch (expr.getText()) {
            case "cont":
              return "cont"
            case "cont[contE](cause, fiber, annotated ? undefined : this)":
              return "resumed = true; reused = !annotated; ended = true; break"
            case "fiber.yieldWith(annotated ? exitFailCause(cause) : this)":
              return "resumed = false; reused = !annotated; ended = true; break"
            default:
              return unsupported(expr)
          }
        })
      }
      switch (node.getText()) {
        case "let cause = this[args]":
          return "dropped = false; added = false;"
        case "let annotated = false":
          return "annotated = false;"
        case "cause = causeAnnotateMap(cause, new Map([[StackTraceKey, fiber.cache.stackFrame]]))":
          return "traced = true;"
        case "annotated = true":
          return "annotated = true;"
        case "let cont = fiber.getCont(contE)":
        case "cont = fiber.getCont(contE)":
          return lookup
        case "const interruptedCause = fiber._interruptedCause":
          return "interruptedCause = interrupted;"
        case "let skippedHandler = false":
          return "skipped = false;"
        case "skippedHandler ||= identifier in cont":
          return "skipped = skipped || handlers[position] > 1;"
        case "cause = causeFromReasons(cause.reasons.filter((reason) => reason._tag !== \"Fail\"))":
          return "dropped = true;"
        case "cause = causeAddInterrupts(cause, interruptedCause)":
          return "added = true;"
        default:
          return unsupported(node)
      }
    }
  })
  // Split this single inner loop at its back edge. The outer interruption
  // condition is evaluated once, even if later lookups restore a mask.
  const split = body.statements.indexOf(branch)
  return `
    let handlers: number[]
    let interrupted: boolean
    let exhausted: boolean
    let trace: boolean
    let position = -1
    let enabled = false
    let cont = false
    let interruptedCause = false
    let entering = false
    let skipped = false
    let added = false
    let dropped = false
    let traced = false
    let annotated = false
    let ended = false
    let resumed = false
    let reused = false
    export function scan() {
      while (!ended) {
        if (position < 0) {
          ${body.statements.slice(0, split).map(lower).join("\n")}
          entering = interruptedCause && enabled
          if (entering) { ${inner.slice(0, index).map(lower).join("\n")} }
          continue
        }
        if (entering) {
          if (cont && enabled) {
            ${lower(loop.statement)}
            continue
          }
          ${inner.slice(index + 1).map(lower).join("\n")}
        }
        ${body.statements.slice(split + 1).map(lower).join("\n")}
        break
      }
    }
    export function valid(): boolean {
      return position >= -1 && position <= handlers.length &&
        (position < 0 ? !ended && !traced && !skipped : (
          cont === (position < handlers.length) &&
          enabled === (cont ? handlers[position] > 0 : exhausted) &&
          entering === (interrupted && (handlers.length > 0 ? handlers[0] > 0 : exhausted)) &&
          (position === 0 || entering) && traced === trace &&
          annotated === (trace || (ended && entering)) &&
          handlers.every((v, i) => i >= position || v > 0) &&
          skipped === handlers.some((v, i) => i < position && v > 1)
        )) &&
        dropped === (ended && skipped) && added === (ended && entering) &&
        (!ended || (resumed === cont && reused === !annotated && !(entering && cont && enabled)))
    }
    function remaining() { return handlers.length - position }
    function post() { return ended && position >= 0 }
  `
}
