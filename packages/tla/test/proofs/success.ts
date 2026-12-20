import ts from "@typescript/typescript6"
import { methodBody, primitive, returned, statements, unsupported } from "./interpreter.ts"

export const successes = {
  Success: ["internal/core.ts", "exitSucceed", "makeExit"],
  Sync: ["internal/effect.ts", "sync", "makePrimitive"],
  WithFiberSucceed: ["internal/core.ts", "withFiberSucceed", "makePrimitive"]
} as const

// payload is the value stored in Success or supplied by a total callback.
// All frames in these callers have a success field, no hook and no mask
// changes. Apply the corresponding getCont case to the pending frame count.
export const dispatchSuccess = (kind: keyof typeof successes, bind: {
  readonly callback: string
  readonly resume: string
  readonly yieldExit: string
}) => {
  const [path, name, factory] = successes[kind]
  const body = methodBody(primitive(path, name, kind, factory), "[evaluate]", "fiber")
  const lower = statements({
    condition: unsupported,
    operation(node) {
      if (ts.isReturnStatement(node) && node.expression) {
        return returned(node.expression, (expr) => {
          switch (expr.getText()) {
            case "cont":
              return "hasCont"
            case "cont[contA](this[args], fiber, this)":
              if (kind === "Success") return `const delivered = payload; ${bind.resume}`
              break
            case "cont[contA](value, fiber)":
              if (kind !== "Success") return `const delivered = computed; ${bind.resume}`
              break
            case "fiber.yieldWith(this)":
              if (kind === "Success") return `const delivered = payload; ${bind.yieldExit}`
              break
            case "fiber.yieldWith(exitSucceed(value))":
              if (kind !== "Success") return `const delivered = computed; ${bind.yieldExit}`
          }
          return unsupported(expr)
        })
      }
      switch (node.getText()) {
        case "const cont = fiber.getCont(contA)":
          return "const hasCont = frames > 0; if (hasCont) frames--;"
        case "const thunk = this[args]":
          if (kind === "Sync") return "const thunk = payload;"
          break
        case "const value = thunk()":
          if (kind === "Sync") return `${bind.callback} const computed = thunk;`
          break
        case "const value = this[args](fiber)":
          if (kind === "WithFiberSucceed") return `${bind.callback} const computed = payload;`
      }
      return unsupported(node)
    }
  })
  return lower(body)
}

export const successProof = (kind: keyof typeof successes) => `
  let inputs: number[]
  let payload: number
  let frames = inputs.length
  let callbacks = 0
  let resumes = 0
  let ended = false
  let correct = true
  export function scan() {
    while (!ended) {
      ${
  dispatchSuccess(kind, {
    callback: "callbacks++;",
    resume: "correct = correct && delivered === payload; resumes++; continue",
    yieldExit: "correct = correct && delivered === payload; ended = true; break"
  })
}
      correct = false
      break
    }
  }
  export function valid(): boolean {
    return correct && frames >= 0 && resumes >= 0 && resumes + frames === inputs.length &&
      callbacks === ${kind === "Success" ? "0" : "(ended ? resumes + 1 : resumes)"} &&
      (!ended || frames === 0)
  }
  function remaining() { return frames }
  function post() { return ended && resumes === inputs.length }
`
