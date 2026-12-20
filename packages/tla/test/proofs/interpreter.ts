import ts from "@typescript/typescript6"
import { files } from "./sources.ts"

const cache = new Map<string, ts.SourceFile>()
export const sourceFile = (path: string) => {
  const cached = cache.get(path)
  if (cached) return cached
  const source = ts.createSourceFile(path, files.get("node_modules/effect/src/" + path)!, ts.ScriptTarget.Latest, true)
  cache.set(path, source)
  return source
}

export const unsupported = (node: ts.Node): never => {
  throw new Error("Unsupported interpreter syntax in " + node.getSourceFile().fileName + " at " + node.getText())
}

export const methodBody = (members: ReadonlyArray<ts.Node>, name: string, parameters: string) => {
  const methods = members.filter(ts.isMethodDeclaration).filter((m) => m.name.getText() === name)
  const m = methods[0]
  if (
    methods.length !== 1 || !m.body || m.asteriskToken || m.modifiers?.length ||
    m.parameters.map((p) => p.name.getText() + (p.initializer ? "=" + p.initializer.getText() : "")).join() !==
      parameters ||
    m.parameters.some((p) => p.dotDotDotToken)
  ) throw new Error("Expected method " + name)
  return m.body
}

export const fiberMethod = (name: string, parameters: string) => {
  const classes = sourceFile("internal/effect.ts").statements.filter(ts.isClassDeclaration)
    .filter((c) => c.name?.text === "FiberImpl")
  if (classes.length !== 1) throw new Error("Expected FiberImpl")
  return methodBody(classes[0].members, name, parameters)
}

// Control flow comes from the source. The caller defines the meaning of
// primitive operations, including any effects of evaluating a condition.
export const statements = (bind: {
  readonly beforeCondition?: (node: ts.Expression) => string
  readonly condition: (node: ts.Expression) => string
  readonly operation: (node: ts.Statement) => string
}) => {
  const lower = (node: ts.Statement): string => {
    if (ts.isEmptyStatement(node)) return ";"
    if (ts.isBlock(node)) return "{\n" + node.statements.map(lower).join("\n") + "\n}"
    if (ts.isIfStatement(node)) {
      const otherwise = node.elseStatement ? " else { " + lower(node.elseStatement) + " }" : ""
      return `{ ${bind.beforeCondition?.(node.expression) ?? ""} if (${bind.condition(node.expression)}) { ${
        lower(node.thenStatement)
      } }${otherwise} }`
    }
    return bind.operation(node)
  }
  return lower
}

export const primitive = (path: string, name: string, op: string, factory = "makePrimitive") => {
  const declarations = sourceFile(path).statements.filter(ts.isVariableStatement)
    .flatMap((s) => s.declarationList.declarations.filter((d) => d.name.getText() === name))
  const call = declarations[0]?.initializer
  if (
    declarations.length !== 1 || !call || !ts.isCallExpression(call) ||
    call.expression.getText() !== factory || call.arguments.length !== 1
  ) {
    throw new Error("Expected a single " + name + " definition")
  }
  const options = call.arguments[0]
  if (
    !ts.isObjectLiteralExpression(options) ||
    !options.properties.some((p) =>
      ts.isPropertyAssignment(p) && p.name.getText() === "op" &&
      ts.isStringLiteral(p.initializer) && p.initializer.text === op
    )
  ) return unsupported(options)
  for (const member of options.properties) {
    if (ts.isMethodDeclaration(member)) continue
    if (
      ts.isPropertyAssignment(member) && ts.isStringLiteral(member.initializer) &&
      (member.name.getText() === "op" || member.name.getText() === "prop")
    ) continue
    return unsupported(member)
  }
  return options.properties
}

export const returned = (node: ts.Expression, bind: (node: ts.Expression) => string): string =>
  ts.isConditionalExpression(node)
    ? `if (${bind(node.condition)}) { ${returned(node.whenTrue, bind)} } else { ${returned(node.whenFalse, bind)} }`
    : bind(node)
