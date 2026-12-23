// Stable names for functions, call sites and loops of the evaluated program.
//
// A function is named by the module binding that holds it, when there is
// one, and otherwise by the chain of declarations that encloses its source.
// A call site or loop is named by its enclosing function and its position
// among the call sites or loops of that function, in source order. These
// names appear in generated modules and in contracts, so they must not depend
// on line numbers.
import ts from "@typescript/typescript6"
import { relative } from "node:path"

// The same source is named again on every path, so names are kept by node.
const once = <N extends ts.Node, A>(compute: (node: N) => A): (node: N) => A => {
  const known = new WeakMap<N, A>()
  return (node) => {
    if (!known.has(node)) known.set(node, compute(node))
    return known.get(node)!
  }
}

export function moduleName(root: string, file: string): string {
  const path = relative(root, file).replace(/\\/g, "/")
  const match = /^packages\/([^/]+)\/src\/(.*)\.tsx?$/.exec(path)
  return match ? match[1] + "/" + match[2] : path.replace(/\.tsx?$/, "")
}

const memberName = (name: ts.PropertyName | ts.BindingName): string =>
  ts.isComputedPropertyName(name) ? "[" + name.expression.getText() + "]" : name.getText()

// The declaration path of a node, such as "FiberImpl.runLoop" or
// "exitSucceed.[evaluate]". Anonymous functions are numbered within their
// enclosing declaration.
function declarationPathOf(node: ts.Node): string {
  const parts: Array<string> = []
  let current: ts.Node | undefined = node
  while (current && !ts.isSourceFile(current)) {
    const parent: ts.Node | undefined = current.parent
    if (
      ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current) ||
      ts.isMethodDeclaration(current) || ts.isGetAccessorDeclaration(current) ||
      ts.isSetAccessorDeclaration(current)
    ) {
      if (current.name) parts.push(memberName(current.name))
      else parts.push(anonymous(current))
    } else if (ts.isConstructorDeclaration(current)) {
      parts.push("constructor")
    } else if (ts.isVariableDeclaration(current) || ts.isPropertyAssignment(current)) {
      parts.push(memberName(current.name))
    } else if (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) {
      const named = parent && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
        parent.initializer === current
      if (!named) parts.push(anonymous(current))
    } else if (
      ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent && ts.isExpressionStatement(parent) && ts.isSourceFile(parent.parent)
    ) {
      parts.push(current.left.getText())
    }
    current = parent
  }
  return parts.reverse().join(".")
}
export const declarationPath = once(declarationPathOf)

// The index of an anonymous function among the anonymous functions of its
// nearest named ancestor.
function anonymous(node: ts.Node): string {
  let scope: ts.Node = node.parent
  while (
    !ts.isSourceFile(scope) && !ts.isFunctionDeclaration(scope) && !ts.isMethodDeclaration(scope) &&
    !ts.isVariableDeclaration(scope) && !ts.isPropertyAssignment(scope) && !ts.isClassDeclaration(scope)
  ) scope = scope.parent
  let index = 0
  let found = -1
  const visit = (n: ts.Node) => {
    if (found >= 0) return
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) && n !== scope) {
      const named = n.parent && (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent)) &&
        n.parent.initializer === n
      if (!named && !(ts.isFunctionDeclaration(n) && n.name)) {
        index++
        if (n === node) found = index
      }
    }
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(scope, visit)
  return "fn" + (found >= 0 ? found : "?")
}

// The innermost function-like declaration containing a node.
export function enclosingFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let current: ts.Node | undefined = node.parent
  while (current && !ts.isSourceFile(current)) {
    if (ts.isFunctionLike(current) && "body" in current && (current as ts.FunctionLikeDeclaration).body) {
      return current as ts.FunctionLikeDeclaration
    }
    current = current.parent
  }
  return undefined
}

// "call3" or "loop1": the position of a call site or loop among those of its
// enclosing function, counting from 1 in source order. Nested functions are
// not counted.
function siteNameOf(node: ts.Node): string {
  const owner = enclosingFunction(node)
  const isLoop = ts.isIterationStatement(node, false)
  const kind = isLoop ? "loop" : "call"
  let index = 0
  let found = 0
  const visit = (n: ts.Node) => {
    if (found) return
    if (n !== owner && ts.isFunctionLike(n)) return
    const matches = isLoop ? ts.isIterationStatement(n, false) : ts.isCallExpression(n) || ts.isNewExpression(n)
    if (matches) {
      index++
      if (n === node) found = index
    }
    ts.forEachChild(n, visit)
  }
  if (owner?.body) visit(owner.body)
  else ts.forEachChild(node.getSourceFile(), visit)
  return kind + found
}
export const siteName = once(siteNameOf)

// Names a closure reads from enclosing functions: references that are
// declared neither inside the closure nor at module level. "this" is
// captured by an arrow function that uses it. A binding is mutable when it
// is declared with let or var, or assigned anywhere in its function.
function capturedNamesOf(node: ts.FunctionLikeDeclaration): Array<{ name: string; mutable: boolean }> {
  const declaredIn = (scope: ts.Node, stopAtFunctions: boolean): Set<string> => {
    const names = new Set<string>()
    const bind = (name: ts.BindingName) => {
      if (ts.isIdentifier(name)) names.add(name.text)
      else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name)
    }
    const visit = (n: ts.Node) => {
      if (n !== scope && stopAtFunctions && ts.isFunctionLike(n)) {
        if (ts.isFunctionDeclaration(n) && n.name) names.add(n.name.text)
        return
      }
      if (ts.isParameter(n)) bind(n.name)
      else if (ts.isVariableDeclaration(n)) bind(n.name)
      else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name && n !== scope) {
        names.add(n.name.text)
      } else if (ts.isCatchClause(n) && n.variableDeclaration) bind(n.variableDeclaration.name)
      ts.forEachChild(n, visit)
    }
    visit(scope)
    return names
  }
  const local = declaredIn(node, false)
  const references = new Set<string>()
  let usesThis = false
  const visit = (n: ts.Node, arrowOnly: boolean) => {
    if (n !== node && ts.isFunctionLike(n) && !ts.isArrowFunction(n)) arrowOnly = false
    if (n.kind === ts.SyntaxKind.ThisKeyword && arrowOnly) usesThis = true
    if (ts.isIdentifier(n)) {
      const parent = n.parent
      const isProperty = (ts.isPropertyAccessExpression(parent) && parent.name === n) ||
        (ts.isPropertyAssignment(parent) && parent.name === n) ||
        ((ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === n) ||
        (ts.isBindingElement(parent) && parent.propertyName === n)
      if (!isProperty) references.add(n.text)
    }
    ts.forEachChild(n, (c) => visit(c, arrowOnly))
  }
  ts.forEachChild(node, (c) => visit(c, ts.isArrowFunction(node)))
  const captured: Array<{ name: string; mutable: boolean }> = []
  for (const name of [...references].sort()) {
    if (local.has(name)) continue
    for (let scope: ts.Node | undefined = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
      if (ts.isFunctionLike(scope) && declaredIn(scope, true).has(name)) {
        captured.push({ name, mutable: isMutable(scope, name) })
        break
      }
    }
  }
  if (usesThis) {
    for (let scope: ts.Node | undefined = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
      if (ts.isFunctionLike(scope) && !ts.isArrowFunction(scope)) {
        captured.push({ name: "this", mutable: false })
        break
      }
    }
  }
  return captured
}
export const capturedNames = once(capturedNamesOf)

function isMutable(scope: ts.Node, name: string): boolean {
  let mutable = false
  const visit = (n: ts.Node) => {
    if (mutable) return
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) {
      if (!(n.parent.flags & ts.NodeFlags.Const)) mutable = true
    }
    if (
      ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(n.left) && n.left.text === name
    ) mutable = true
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && ts.isIdentifier(n.operand) &&
      n.operand.text === name &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    ) mutable = true
    ts.forEachChild(n, visit)
  }
  visit(scope)
  return mutable
}
