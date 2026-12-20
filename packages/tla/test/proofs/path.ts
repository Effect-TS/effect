import ts from "@typescript/typescript6"
import { unsupported } from "./interpreter.ts"

// Partial evaluation for a single path. Concrete values select the path.
// Every decision involving a symbolic integer is retained as a proof
// obligation. Unsupported operations on symbolic values must not coerce them.
export class Integer {
  constructor(readonly sample: number, readonly term: string) {}
  [Symbol.toPrimitive](): never {
    throw new Error("Implicit conversion of " + this.term)
  }
}

type Scope = Map<string, { value: unknown }>
type Completion = { kind: "break" | "continue" | "return"; value?: unknown }

export const path = (source: ts.SourceFile, bindings: Record<string, unknown>) => {
  const conditions: Array<string> = []
  const globals: Scope = new Map()
  for (const [key, value] of Object.entries({ ...bindings, undefined })) globals.set(key, { value })
  const integer = (v: unknown) => {
    if (v instanceof Integer) return v
    if (typeof v !== "number") throw new Error("Expected integer")
    return new Integer(v, String(v))
  }
  const branch = (sample: boolean, condition: string) => {
    conditions.push(sample ? condition : "!(" + condition + ")")
    return sample
  }
  const truth = (v: unknown) => v instanceof Integer ? branch(v.sample !== 0, v.term + " !== 0") : !!v

  // A new environment copies references to the captured cells. New local
  // declarations belong to this activation even after it has returned.
  const closure = (node: ts.ArrowFunction | ts.MethodDeclaration, env: Scope) => {
    if (
      !node.body || node.modifiers?.length ||
      node.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
    ) return unsupported(node)
    const body = node.body
    return (...args: Array<unknown>) => {
      const local = new Map(env)
      node.parameters.forEach((p, i) => local.set(p.name.getText(), { value: args[i] }))
      return ts.isBlock(body) ? execute(body, local)?.value : evaluate(body, local)
    }
  }
  const cell = (node: ts.Expression, env: Scope) => {
    if (!ts.isIdentifier(node)) return unsupported(node)
    return env.get(node.text) ?? unsupported(node)
  }
  const member = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression, env: Scope) => {
    const target = evaluate(node.expression, env)
    if (target == null && node.questionDotToken) return
    if (typeof target !== "object" || !target || target instanceof Integer) return unsupported(node)
    const key = ts.isPropertyAccessExpression(node) ? node.name.text : evaluate(node.argumentExpression, env)
    if (key instanceof Integer) {
      branch(true, key.term + " === " + key.sample)
      return { target, key: key.sample }
    }
    if (typeof key !== "number" && typeof key !== "string") return unsupported(node)
    return { target, key }
  }
  const evaluate = (n: ts.Expression, env: Scope): unknown => {
    if (ts.isIdentifier(n)) return cell(n, env).value
    if (ts.isStringLiteral(n)) return n.text
    if (ts.isNumericLiteral(n)) return Number(n.text)
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false
    if (ts.isNonNullExpression(n) || ts.isParenthesizedExpression(n)) return evaluate(n.expression, env)
    if (ts.isArrowFunction(n)) return closure(n, env)
    if (ts.isObjectLiteralExpression(n)) {
      return Object.fromEntries(n.properties.map((p) => {
        if (!ts.isMethodDeclaration(p) || !ts.isIdentifier(p.name) || p.asteriskToken) return unsupported(p)
        return [p.name.text, closure(p, env)]
      }))
    }
    if (ts.isNewExpression(n) && n.expression.getText() === "Set" && !n.arguments?.length) return new Set()
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const ref = member(n, env)
      return ref && Reflect.get(ref.target, ref.key)
    }
    if (ts.isCallExpression(n) && !n.questionDotToken) {
      const ref = ts.isPropertyAccessExpression(n.expression) ? member(n.expression, env) : undefined
      const fn = ref ? Reflect.get(ref.target, ref.key) : evaluate(n.expression, env)
      if (typeof fn !== "function") return unsupported(n)
      return Reflect.apply(fn, ref?.target, n.arguments.map((arg) => evaluate(arg, env)))
    }
    if (ts.isConditionalExpression(n)) {
      return evaluate(truth(evaluate(n.condition, env)) ? n.whenTrue : n.whenFalse, env)
    }
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
      return !truth(evaluate(n.operand, env))
    }
    if (ts.isPostfixUnaryExpression(n) && n.operator === ts.SyntaxKind.PlusPlusToken) {
      const slot = cell(n.operand, env)
      const old = integer(slot.value)
      slot.value = new Integer(old.sample + 1, "(" + old.term + " + 1)")
      return old
    }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText()
      if (op === "=") {
        if (ts.isElementAccessExpression(n.left)) {
          const ref = member(n.left, env)
          if (!ref || !Array.isArray(ref.target)) return unsupported(n)
          const value = evaluate(n.right, env)
          Reflect.set(ref.target, ref.key, value)
          return value
        }
        const slot = cell(n.left, env)
        return slot.value = evaluate(n.right, env)
      }
      const a = evaluate(n.left, env)
      if (op === "&&") return truth(a) ? evaluate(n.right, env) : a
      if (op === "||") return truth(a) ? a : evaluate(n.right, env)
      if (op === "??") return a ?? evaluate(n.right, env)
      const b = evaluate(n.right, env)
      if (!(a instanceof Integer || b instanceof Integer)) {
        if (op === "===") return a === b
        if (op === "!==") return a !== b
      }
      const l = integer(a)
      const r = integer(b)
      const condition = l.term + " " + op + " " + r.term
      switch (op) {
        case "<":
          return branch(l.sample < r.sample, condition)
        case ">":
          return branch(l.sample > r.sample, condition)
        case "===":
          return branch(l.sample === r.sample, condition)
        case "!==":
          return branch(l.sample !== r.sample, condition)
      }
    }
    return unsupported(n)
  }
  const declare = (list: ts.VariableDeclarationList, env: Scope) => {
    if (!(list.flags & ts.NodeFlags.BlockScoped)) return unsupported(list)
    for (const v of list.declarations) {
      if (!ts.isIdentifier(v.name)) return unsupported(v)
      env.set(v.name.text, { value: v.initializer && evaluate(v.initializer, env) })
    }
  }
  let fuel = 10000
  const execute = (n: ts.Statement, env: Scope): Completion | undefined => {
    if (--fuel < 0) throw new Error("Path did not terminate")
    if (ts.isBlock(n)) {
      const local = new Map(env)
      for (const s of n.statements) {
        const completion = execute(s, local)
        if (completion) return completion
      }
    } else if (ts.isVariableStatement(n)) declare(n.declarationList, env)
    else if (ts.isExpressionStatement(n)) evaluate(n.expression, env)
    else if (ts.isReturnStatement(n)) return { kind: "return", value: n.expression && evaluate(n.expression, env) }
    else if (ts.isBreakStatement(n) && !n.label) return { kind: "break" }
    else if (ts.isContinueStatement(n) && !n.label) return { kind: "continue" }
    else if (ts.isTryStatement(n) && !n.finallyBlock) return execute(n.tryBlock, env)
    else if (ts.isIfStatement(n)) {
      const next = truth(evaluate(n.expression, env)) ? n.thenStatement : n.elseStatement
      if (next) return execute(next, env)
    } else if (ts.isWhileStatement(n) || ts.isForStatement(n)) {
      const loop = new Map(env)
      const init = ts.isForStatement(n) && n.initializer
      if (init) {
        if (!ts.isVariableDeclarationList(init)) return unsupported(init)
        declare(init, loop)
      }
      const test = ts.isForStatement(n) ? n.condition : n.expression
      if (!test) return unsupported(n)
      while (truth(evaluate(test, loop))) {
        const result = execute(n.statement, loop)
        if (result?.kind === "return") return result
        if (result?.kind === "break") break
        if (init) {
          for (const d of init.declarations) {
            const name = d.name.getText()
            loop.set(name, { value: loop.get(name)!.value })
          }
        }
        if (ts.isForStatement(n) && n.incrementor) evaluate(n.incrementor, loop)
      }
    } else return unsupported(n)
    return undefined
  }
  const load = (name: string) => {
    const defs = source.statements.filter(ts.isVariableStatement).flatMap((s) =>
      s.declarationList.declarations.filter((d) => d.name.getText() === name)
    )
    if (defs.length !== 1 || !defs[0].initializer) throw new Error("Expected one " + name)
    const value = evaluate(defs[0].initializer, globals)
    globals.set(name, { value })
    return value
  }
  return { conditions, load }
}
