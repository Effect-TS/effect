// The fiber from outside: the methods code that holds a fiber calls, and what goes on
// with a fiber that stopped.
import type { Run } from "../../src/compiler/run.ts"
import * as S from "../../src/compiler/schema.ts"
import type { Contract } from "../../src/contracts.ts"
import { files, schemas } from "./fiber.ts"

const { runtime } = files
const fiberOf = (run: Run) => run.state.roots[0] as any
const known = (run: Run) => schemas(run.load(files.core, "Yield"))
const any = (run: Run, hint: string) => run.unknown(hint, S.payload)
const observer = (run: Run) => run.unknown("cb", S.fn(S.event(S.payload)))
const nothing = () => S.constant(undefined)

const method = (
  title: string,
  name: string,
  operator: string,
  args: (run: Run) => ReadonlyArray<unknown>,
  result?: Contract["result"]
): Contract => ({
  title,
  name: "effect/internal/effect#FiberImpl." + name,
  enter: (run) => ({ fn: fiberOf(run)[name], self: fiberOf(run), args: args(run) }),
  module: "Lifecycle",
  operator,
  result
})
// A function a stopped fiber left behind, with the variables it shares with others.
const left = (
  title: string,
  name: string,
  operator: string,
  captured: (run: Run) => Record<string, unknown>,
  args: (run: Run) => ReadonlyArray<unknown> = () => []
): Contract => ({
  title,
  name: "effect/internal/effect#" + name,
  enter: (run) => ({ fn: run.closure(runtime, name, captured(run)), self: undefined, args: args(run) }),
  module: "Lifecycle",
  operator
})

export const lifecycle: ReadonlyArray<Contract> = [
  {
    ...method(
      "FiberImpl.evaluate",
      "evaluate",
      "Evaluates",
      (run) => [run.unknown("effect", known(run).effect)],
      nothing
    ),
    enter: (run) => {
      // Set by Effect.forkChild: what interrupts the children of a fiber that exits. It
      // runs too, up to the effect that interrupts them.
      const fiber = fiberOf(run)
      run.cell(fiber, "_children", S.oneOf(S.constant(undefined), S.object({ size: S.integer(0) })), "_children")
      const interruptChildren = run.closure(runtime, "fiberInterruptChildren", {
        fiberInterruptAll: run.unknown("fiberInterruptAll", S.fn(S.rely("GivesEffect", known(run).effect)))
      })
      return {
        fn: run.closure(runtime, "FiberImpl.evaluate", {
          fiberMiddleware: run.unknown(
            "fiberMiddleware",
            S.object({ interruptChildren: S.oneOf(S.constant(undefined), S.constant(interruptChildren)) })
          )
        }),
        self: fiber,
        args: [run.unknown("effect", known(run).effect)]
      }
    }
  },
  method("fiber.addObserver", "addObserver", "AddsObserver", (run) => [observer(run)]),
  method("fiber.removeObserver", "removeObserver", "RemovesObserver", (run) => [observer(run)]),
  method("fiber.pollUnsafe", "pollUnsafe", "Polls", () => []),
  {
    ...method("fiber.interruptUnsafe", "interruptUnsafe", "InterruptsFiber", () => []),
    enter: (run) => {
      const fiber = fiberOf(run)
      run.cell(fiber, "_running", S.boolean, "_running")
      return {
        fn: fiber.interruptUnsafe,
        self: fiber,
        args: [
          any(run, "fiberId"),
          run.unknown("annotations", S.oneOf(S.constant(undefined), S.object({ mapUnsafe: S.payload })))
        ]
      }
    }
  },
  left(
    "a callback resumes",
    "callbackOptions.fn1.Proto.[evaluate].onCancel.fn1",
    "CallbackResumes",
    (run) => ({
      fiber: fiberOf(run),
      resumed: run.capture("resumed", S.boolean),
      yielded: run.capture("yielded", S.oneOf(S.constant(false), S.constant(true), known(run).effect))
    }),
    (run) => [run.unknown("effect", known(run).effect)]
  ),
  left("a callback is resumed by something else", "callbackOptions.fn1.Proto.[evaluate].fn2", "Unblocks", (run) => ({
    fiber: fiberOf(run),
    resumed: run.capture("resumed", S.boolean)
  })),
  {
    ...left("the scheduler resumes", "FiberImpl.yieldNow.fn1", "SchedulerResumes", () => ({})),
    enter: (run) => ({
      fn: run.closure(runtime, "FiberImpl.yieldNow.fn1", {
        automatic: run.unknown("automatic", S.boolean),
        effect: run.unknown("effect", known(run).effect),
        this: fiberOf(run),
        resumed: run.capture("resumed", S.boolean)
      }),
      self: undefined,
      args: []
    })
  },
  left("a yield is resumed by something else", "FiberImpl.yieldNow.fn2", "Unblocks", (run) => ({
    resumed: run.capture("resumed", S.boolean)
  }))
]
