import ts from "@typescript/typescript6"
import { fiberMethod, methodBody, returned, sourceFile, statements, unsupported } from "./interpreter.ts"
import { dispatchSuccess } from "./success.ts"

const initializer = (name: string) => {
  const matches = sourceFile("internal/effect.ts").statements.filter(ts.isVariableStatement)
    .flatMap((s) => s.declarationList.declarations.filter((d) => d.name.getText() === name))
  if (matches.length !== 1 || !matches[0].initializer) throw new Error("Expected initializer for " + name)
  return matches[0].initializer
}

// We start with a prepared stack of map continuations. Represent each
// total callback by its result on this invocation and observe its argument.
const mapHandler = () => {
  const expr = initializer("mapCont")
  if (
    !ts.isElementAccessExpression(expr) || expr.argumentExpression.getText() !== "contA" ||
    !ts.isObjectLiteralExpression(expr.expression) || expr.expression.properties.length !== 1
  ) return unsupported(expr)
  const method = methodBody(expr.expression.properties, "[contA]", "this,value,fiber")
  const [binding, result] = method.statements
  if (
    method.statements.length !== 2 || binding.getText() !== "const f = this.payload" ||
    !ts.isReturnStatement(result) || !result.expression || !ts.isCallExpression(result.expression) ||
    result.expression.expression.getText() !== "fiber.succeedWith" || result.expression.arguments.length !== 1
  ) {
    return unsupported(method)
  }
  return returned(result.expression.arguments[0], (node) => {
    switch (node.getText()) {
      case "continuationMarksStack":
        return "marked"
      case "f(value)":
      case "internalCall(() => f(value))":
        return `correct = correct && delivered === (calls === 0 ? seed : outputs[calls-1])
          payload = outputs[calls]
          calls++
          direct = true
          continue`
      default:
        return unsupported(node)
    }
  })
}

export const inlineProof = () => {
  const limit = initializer("maxInlineSteps")
  if (!ts.isNumericLiteral(limit)) return unsupported(limit)
  const budget = Number(limit.text)
  if (budget < 2 || budget > 2 ** 30 || !Number.isInteger(Math.log2(budget))) return unsupported(limit)
  // For a power of two the masked counter is its residue. The low bits
  // advance independently of the higher bits until integer precision is lost.
  const tick = `phase = phase === ${budget - 1} ? 0 : phase + 1;`
  const resume = mapHandler()
  const yieldExit = "correct = correct && delivered === payload; ended = true; break"
  const lower = statements({
    beforeCondition: () => tick,
    condition(node) {
      if (node.getText() !== "(++this.currentOpCount & (maxInlineSteps - 1)) === 0") return unsupported(node)
      return "phase === 0"
    },
    operation(node) {
      if (node.getText() === "const cont = this.getCont(contA)") {
        return "const hasCont = frames > 0; if (hasCont) frames--;"
      }
      if (!ts.isReturnStatement(node) || !node.expression) return unsupported(node)
      return returned(node.expression, (expr) => {
        switch (expr.getText()) {
          case "exitSucceed(value) as any":
            return "direct = false; nested = 0; continue"
          case "cont":
            return "hasCont"
          case "cont[contA](value, this)":
            return `nested++; const delivered = payload; ${resume}`
          case "this.yieldWith(exitSucceed(value))":
            return `const delivered = payload; ${yieldExit}`
          default:
            return unsupported(expr)
        }
      })
    }
  })
  return `
    let outputs: number[]
    let seed: number
    let marked: boolean
    let offset: number
    let phase = offset >= 0 && offset < ${budget} ? offset : 0
    let nested = 0
    let payload = seed
    let frames = outputs.length
    let calls = 0
    let direct = false
    let ended = false
    let correct = true
    export function scan() {
      while (!ended) {
        if (direct) ${lower(fiberMethod("succeedWith", "value"))}
        else {
          ${tick}
          ${dispatchSuccess("Success", { callback: "", resume, yieldExit })}
        }
        correct = false
        break
      }
    }
    export function valid(): boolean {
      return correct && calls >= 0 && frames >= 0 && frames + calls === outputs.length &&
        payload === (calls === 0 ? seed : outputs[calls-1]) &&
        phase >= 0 && phase < ${budget} && nested >= 0 && nested <= phase &&
        (direct || nested === 0) && (!ended || frames === 0)
    }
    function remaining() { return 2 * frames + (direct ? 1 : 0) }
    function post() { return ended && calls === outputs.length }
  `
}
