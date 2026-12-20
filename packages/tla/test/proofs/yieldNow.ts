import ts from "@typescript/typescript6"
import { fiberMethod, statements, unsupported } from "./interpreter.ts"

const callback = (node: ts.Expression) => {
  if (!ts.isArrowFunction(node) || node.parameters.length || node.modifiers?.length || !ts.isBlock(node.body)) {
    return unsupported(node)
  }
  return node.body
}

// An event is delivery of this particular scheduled task or entry into
// evaluate by some other route. Only the first entry sees this yield hook.
export const yieldProof = () => {
  const body = fiberMethod("yieldNow", "effect,priority=0,automatic=false,dispatcher=this.currentDispatcher")
  const [init, register, suspend] = body.statements
  if (
    body.statements.length !== 3 || init.getText() !== "let resumed = false" ||
    !ts.isExpressionStatement(register) || !ts.isCallExpression(register.expression) ||
    register.expression.expression.getText() !== "dispatcher.scheduleTask" ||
    register.expression.arguments.length !== 2 || register.expression.arguments[1].getText() !== "priority" ||
    !ts.isReturnStatement(suspend) || !suspend.expression || !ts.isCallExpression(suspend.expression) ||
    suspend.expression.expression.getText() !== "this.yieldWith" || suspend.expression.arguments.length !== 1
  ) {
    return unsupported(body)
  }
  const task = callback(register.expression.arguments[0])
  const cleanup = callback(suspend.expression.arguments[0])
  const yieldWith = fiberMethod("yieldWith", "value")
  if (yieldWith.statements.map((s) => s.getText()).join(";") !== "this._yielded = value;return Yield") {
    return unsupported(yieldWith)
  }

  // Specialize evaluate to a live fiber after entering its async context.
  const entry = fiberMethod("evaluate", "effect")
  const check = entry.statements[0]
  if (
    !ts.isIfStatement(check) || check.expression.getText() !== "this._exit" ||
    !check.elseStatement || !ts.isIfStatement(check.elseStatement) ||
    check.elseStatement.expression.getText() !== "this._asyncContext !== undefined" ||
    !check.elseStatement.elseStatement || entry.statements[1].getText() !== "const exit = this.runLoop(effect)"
  ) {
    return unsupported(entry)
  }
  const enter = statements({
    condition: (n) => n.getText() === "this._yielded !== undefined" ? "registered" : unsupported(n),
    operation(n) {
      switch (n.getText()) {
        case "const yielded = this._yielded as () => void":
          return "const hook = registered;"
        case "this._yielded = undefined":
          return "registered = false;"
        case "yielded()":
          if (cleanup.statements.length !== 1 || cleanup.statements[0].getText() !== "resumed = true") {
            return unsupported(cleanup)
          }
          return "correct = correct && hook && !registered; cleanups++; resumed = true;"
        default:
          return unsupported(n)
      }
    }
  })(check.elseStatement.elseStatement)
  const delivery = statements({
    condition: (n) => n.getText() === "resumed" ? "resumed" : unsupported(n),
    operation(n) {
      switch (n.getText()) {
        case "return":
          return "continue;"
        case "this._autoYielded = automatic":
          return "flag = automatic;"
        case "this.evaluate(effect)":
          return `calls++; correct = correct && flag === automatic; ${enter}`
        default:
          return unsupported(n)
      }
    }
  })(task)
  return `
    let events: boolean[]
    let automatic: boolean
    let flag = false
    let registered = true
    ${init.getText()}
    let i = 0
    let correct = true
    let cleanups = 0
    let calls = 0
    export function scan() {
      while (i < events.length) {
        const scheduled = events[i]
        i++
        if (scheduled) ${delivery} else ${enter}
      }
    }
    export function valid(): boolean {
      return correct && i >= 0 && i <= events.length &&
        registered === (i === 0) && resumed === (i > 0) &&
        cleanups === (i > 0 ? 1 : 0) &&
        calls === (i > 0 && events[0] ? 1 : 0) &&
        flag === (calls === 1 && automatic)
    }
    function remaining() { return events.length - i }
    function post() { return i === events.length && calls <= 1 }
  `
}
