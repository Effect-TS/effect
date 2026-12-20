import ts from "@typescript/typescript6"
import { files } from "./sources.ts"

const path = "node_modules/effect/src/internal/effect.ts"
const unsupported = (node: ts.Node): never => {
  throw new Error("Unsupported While primitive syntax " + node.getText())
}

// Resolve only the primitive's external operations. Preserve branch order,
// both arms and early returns. Never silently drop an unrecognized statement.
export const whileDriver = (callbacks: {
  readonly guard: string
  readonly observeGuard?: string
  readonly observeBody?: string
  readonly body: string
  readonly step: string
}) => {
  const source = ts.createSourceFile(path, files.get(path)!, ts.ScriptTarget.Latest, true)
  const declarations = source.statements.filter(ts.isVariableStatement)
    .flatMap((s) => s.declarationList.declarations.filter((d) => d.name.getText() === "whileLoop"))
  const call = declarations[0]?.initializer
  if (
    declarations.length !== 1 || !call || !ts.isCallExpression(call) ||
    call.expression.getText() !== "makePrimitive" || call.arguments.length !== 1
  ) {
    throw new Error("Expected a single whileLoop primitive")
  }
  const options = call.arguments[0]
  if (
    !ts.isObjectLiteralExpression(options) || options.properties.length !== 3 ||
    !options.properties.some((p) =>
      ts.isPropertyAssignment(p) && p.name.getText() === "op" &&
      ts.isStringLiteral(p.initializer) && p.initializer.text === "While"
    )
  ) return unsupported(options)

  const lower = (node: ts.Statement, continuation: boolean): string => {
    if (ts.isBlock(node)) return "{\n" + node.statements.map((s) => lower(s, continuation)).join("\n") + "\n}"
    if (ts.isExpressionStatement(node)) {
      switch (node.expression.getText()) {
        case "fiber._stack.push(this)":
          return "frames++;"
        case "this[args].step(value)":
          if (continuation) return callbacks.step
      }
    }
    if (ts.isIfStatement(node) && node.expression.getText() === "this[args].while()") {
      const otherwise = node.elseStatement ? " else " + lower(node.elseStatement, continuation) : ""
      return `{ ${callbacks.observeGuard ?? ""} if (${callbacks.guard}) ${
        lower(node.thenStatement, continuation)
      }${otherwise} }`
    }
    if (ts.isReturnStatement(node)) {
      switch (node.expression?.getText()) {
        case "exitVoid":
          return "{ ended = true; break }"
        case "this[args].body()":
          return `{
          if (frames !== 1) dispatchError = true
          ${callbacks.observeBody ?? ""}
          value = ${callbacks.body}
          continue
        }`
      }
    }
    return unsupported(node)
  }

  const method = (name: string, continuation: boolean) => {
    const member = options.properties.find((p) => p.name?.getText() === name)
    if (
      !member || !ts.isMethodDeclaration(member) || !member.body || member.asteriskToken ||
      member.modifiers?.length || member.parameters.map((p) => p.getText()).join() !==
        (continuation ? "value,fiber" : "fiber")
    ) return unsupported(options)
    return lower(member.body, continuation)
  }

  // A returned body succeeds with its payload. The interpreter must pop
  // exactly one While frame before dispatching its success continuation.
  // Missing returns and missing pushes are explicit errors in the invariant.
  return `
    let ended = false
    let frames = 0
    let value = 0
    let dispatchError = false
    export function scan() {
      while (!ended) {
        if (frames === 0) {
          ${method("[evaluate]", false)}
        } else {
          frames--
          ${method("[contA]", true)}
        }
        dispatchError = true
        break
      }
    }
  `
}
