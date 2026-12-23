// Finds the primitives of the runtime in its source: every function an effect or
// a frame gives the fiber to call, and every function that reaches the stack or sets
// what only the fiber may.
import ts from "@typescript/typescript6"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { declarationPath, moduleName } from "../../src/compiler/naming.ts"
import { files, root } from "./fiber.ts"

const methods = new Set(["evaluate", "contA", "contE", "contAll"])
const methodOf = (name: ts.PropertyName | undefined) => {
  if (!name || !ts.isComputedPropertyName(name)) return undefined
  const key = name.expression
  const text = ts.isPropertyAccessExpression(key) ? key.name.text : key.getText()
  return methods.has(text) ? text : undefined
}

// Whether an object is only there to have its methods called, by name, in the function
// that makes it. Then it is no effect and no frame: the fiber never gets it.
const isCalledInPlace = (object: ts.Node) => {
  const declaration = object.parent
  const owner = ts.findAncestor(object, ts.isFunctionLike)
  if (!owner || !ts.isVariableDeclaration(declaration)) return false
  let only = true
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && n !== declaration.name && n.text === declaration.name.getText()) {
      const read = n.parent
      only &&= ts.isElementAccessExpression(read) && read.expression === n &&
        ts.isCallExpression(read.parent) && read.parent.expression === read
    }
    ts.forEachChild(n, visit)
  }
  visit(owner)
  return only
}

// What Effectable.Prototype is given: the evaluate of an effect of the package.
const custom = (n: ts.Node): ts.ObjectLiteralExpression | undefined => {
  if (!ts.isCallExpression(n) || !/^(Effectable\.)?Prototype$/.test(n.expression.getText())) return undefined
  const given = n.arguments[0]
  return given && ts.isObjectLiteralExpression(given) ? given : undefined
}

// What the fiber keeps to itself, and how a field is set.
const kept = new Set(["_exit", "_observers", "_yielded", "_deferredInterrupt", "_interruptedCause", "_running"])
const assigns = new Set([ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken])
const untraced = "effect/internal/effect#fnUntraced.fn.fn1"

export function primitivesInSource(): Array<string> {
  const source = dirname(files.effect)
  const found = new Set<string>()
  for (const entry of readdirSync(source, { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".ts")) continue
    const file = join(source, entry)
    const text = readFileSync(file, "utf8")
    if (!/\bevaluate\b|\bcontA\b|\bcontE\b|\bcontAll\b|\b_stack\b|\b_exit\b|new ContImpl|Effectable/.test(text)) {
      continue
    }
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const add = (path: string) => found.add(moduleName(root, file) + "#" + path)
    const visit = (n: ts.Node) => {
      for (const p of custom(n)?.properties ?? []) {
        if (p.name?.getText() !== "evaluate") continue
        // Written with fnUntraced, the function is the one that makes.
        if (ts.isMethodDeclaration(p)) add(declarationPath(p))
        else if ((p as ts.PropertyAssignment).initializer.getText().startsWith("Effect.fnUntraced(")) {
          found.add(untraced)
        } else throw new Error("An evaluate that is not a function: " + p.getText())
      }
      if (ts.isMethodDeclaration(n) && n.body && methodOf(n.name) && !isCalledInPlace(n.parent)) {
        // const f = { [contA]() { ... } }[contA] is a function named f.
        const holder = n.parent.parent
        const named = ts.isElementAccessExpression(holder) && ts.isVariableDeclaration(holder.parent)
        add(named ? holder.parent.name.getText() : declarationPath(n))
        // A function contAll returns is a continuation too.
        if (methodOf(n.name) === "contAll") {
          const returned = (x: ts.Node): void => {
            if (ts.isReturnStatement(x) && x.expression && ts.isFunctionLike(x.expression)) {
              add(declarationPath(x.expression))
            } else ts.forEachChild(x, returned)
          }
          returned(n.body)
        }
      } else if (ts.isPropertyAssignment(n) && methodOf(n.name) && ts.isIdentifier(n.initializer)) {
        add(n.initializer.text)
      } else if (
        ts.isNewExpression(n) && n.expression.getText() === "ContImpl" && n.arguments?.[1] &&
        ts.isIdentifier(n.arguments[1])
      ) add(n.arguments[1].text)
      else if (
        ts.isConditionalExpression(n) && ts.isNewExpression(n.parent) && n.parent.expression.getText() === "ContImpl"
      ) {
        for (const x of [n.whenTrue, n.whenFalse]) if (ts.isIdentifier(x)) add(x.text)
      } else if (ts.isPropertyAccessExpression(n) && n.name.text === "_stack") {
        const owner = ts.findAncestor(n, (x) => ts.isFunctionLike(x) && "body" in x)
        if (owner && !ts.isConstructorDeclaration(owner)) add(declarationPath(owner))
      } else if (
        ts.isBinaryExpression(n) && assigns.has(n.operatorToken.kind) && ts.isPropertyAccessExpression(n.left) &&
        kept.has(n.left.name.text)
      ) {
        const owner = ts.findAncestor(n, (x) => ts.isFunctionLike(x) && "body" in x)
        if (owner && !ts.isConstructorDeclaration(owner)) add(declarationPath(owner))
      }
      ts.forEachChild(n, visit)
    }
    visit(tree)
  }
  return [...found].sort()
}
