// The name of a function: the chain of declarations around it, such as "FiberImpl.getCont" or
// "exitSucceed.[evaluate]". Functions without a name of their own have none.
import ts from "@typescript/typescript6"

const memberName = (name: ts.PropertyName | ts.BindingName): string =>
  ts.isComputedPropertyName(name) ? "[" + name.expression.getText() + "]" : name.getText()

export function functionName(node: ts.Node): string | undefined {
  const parts: Array<string> = []
  for (let current = node; !ts.isSourceFile(current); current = current.parent) {
    if (
      ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current) || ts.isMethodDeclaration(current) ||
      ts.isAccessor(current) || ts.isVariableDeclaration(current) || ts.isPropertyAssignment(current)
    ) {
      if (current.name) parts.push(memberName(current.name))
    } else if (ts.isFunctionLike(current)) {
      // The variable or property it is the value of names it.
      const holder = current.parent
      if (!(ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder)) || holder.initializer !== current) {
        return undefined
      }
    }
  }
  return parts.reverse().join(".")
}
