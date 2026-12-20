import ts from "@typescript/typescript6"
import { methodBody, primitive, statements, unsupported } from "./interpreter.ts"
import { dispatchSuccess } from "./success.ts"

// Resolve only the primitive's external operations. Preserve branch order,
// both arms and early returns. Never silently drop an unrecognized statement.
export const whileDriver = (callbacks: {
  readonly guard: string
  readonly observeGuard?: string
  readonly observeBody?: string
  readonly body: string
  readonly step: string
}) => {
  const members = primitive("internal/effect.ts", "whileLoop", "While")
  if (members.length !== 3) throw new Error("Unexpected While members")
  const method = (name: string, continuation: boolean) => {
    const body = methodBody(members, name, continuation ? "value,fiber" : "fiber")
    const lower = statements({
      condition(node) {
        if (node.getText() !== "this[args].while()") return unsupported(node)
        return callbacks.guard
      },
      operation(node) {
        if (ts.isExpressionStatement(node)) {
          switch (node.expression.getText()) {
            case "fiber._stack.push(this)":
              return "frames++;"
            case "this[args].step(value)":
              if (continuation) return callbacks.step
          }
        }
        if (ts.isReturnStatement(node)) {
          switch (node.expression?.getText()) {
            case "exitVoid":
              return "{ ended = true; break }"
            case "this[args].body()":
              return `{
          if (frames !== 1) dispatchError = true
          ${callbacks.observeBody ?? ""}
          payload = ${callbacks.body}
          continue
        }`
          }
        }
        return unsupported(node)
      },
      beforeCondition: () => callbacks.observeGuard ?? ""
    })
    return lower(body)
  }

  // A returned body succeeds with its payload. The interpreter must pop
  // exactly one While frame before dispatching its success continuation.
  // Missing returns and missing pushes are explicit errors in the invariant.
  return `
    let ended = false
    let frames = 0
    let payload = 0
    let dispatchError = false
    export function scan() {
      while (!ended) {
        if (frames === 0) {
          ${method("[evaluate]", false)}
        } else {
          ${
    dispatchSuccess("Success", {
      callback: "",
      resume: `const value = delivered; ${method("[contA]", true)}`,
      yieldExit: "dispatchError = true; break"
    })
  }
        }
        dispatchError = true
        break
      }
    }
  `
}
