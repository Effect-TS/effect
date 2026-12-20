import type { Path } from "#tla/induction"

// The only declarations not evaluated from the TypeScript program.
// Callbacks execute on a serial JS stack. A pending child owns one
// notification. Its observer may run inside a later fork or interrupt.
// A cancelled parent invokes the returned finalizer once, and waits for
// its continuation. Both continuations receive a single immutable Exit.
export function fiberRuntime(
  module: string,
  path: Path,
  parent: object,
  fork: (input: unknown) => unknown,
  checkBlocked?: (blocked: object) => boolean
) {
  return new Map<string, unknown>([
    [module + "#getCurrentFiber", () => parent],
    [module + "#fiberStackAnnotations", () => undefined],
    // Whether the runtime wraps continuations for stack attribution.
    [module + "#continuationMarksStack", true],
    [module + "#callbackOptions", (register: unknown, signal: boolean, blocked: object) => {
      path.check(
        "async registration",
        typeof register === "function" && signal === false && (!checkBlocked || checkBlocked(blocked))
      )
      path.step("register", register, blocked)
      return { register }
    }],
    [module + "#forkUnsafe", (owner: object, input: unknown, immediate: boolean, detached: boolean, mask: string) => {
      path.check("fork contract", owner === parent && immediate && detached && mask === "inherit")
      path.step("fork", owner, input)
      return fork(input)
    }]
  ])
}
