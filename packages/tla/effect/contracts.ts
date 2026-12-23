// The contracts of the Effect runtime, which are in fiber/ and effects/.
//
//   pnpm --filter @effect/tla prove
import { fileURLToPath } from "node:url"
import type { Run } from "../src/compiler/run.ts"
import * as S from "../src/compiler/schema.ts"
import { type Client, type Contract, main } from "../src/contracts.ts"
import { constructors } from "./source/constructors.ts"
import { primitivesInSource } from "./source/covered.ts"
import { customEffects } from "./source/custom.ts"
import { fiberWorld, files, keys, schemas } from "./source/fiber.ts"
import { lifecycle } from "./source/lifecycle.ts"
import { primitives } from "./source/primitives.ts"

const fiberOf = (run: Run) => run.state.roots[0] as any
const effect = (run: Run, hint: string) => run.unknown(hint, schemas(run.load(files.core, "Yield")).effect)
const calls = (receiver: any, key: string, args: ReadonlyArray<unknown>) => ({
  fn: receiver[key],
  self: receiver,
  args
})
const whileLoop = (run: Run) =>
  run.load(files.runtime, "whileLoop")(run.unknown(
    "options",
    S.object({
      while: S.fn(S.event(S.boolean)),
      body: S.fn(S.event(S.payload)),
      step: S.fn(S.event(S.payload))
    })
  ))

// Functions that compute a value.
const computes: ReadonlyArray<Contract> = [
  {
    title: "constTrue",
    name: "effect/Function#constTrue",
    enter: (run) => ({ fn: run.load(files.fn, "constTrue"), self: run.unknown("self", S.payload), args: [] }),
    module: "Functions",
    operator: "ConstTrue",
    answers: true
  },
  {
    title: "constUndefined",
    name: "effect/Function#constUndefined",
    enter: (run) => ({ fn: run.load(files.fn, "constUndefined"), self: run.unknown("self", S.payload), args: [] }),
    module: "Functions",
    operator: "ConstUndefined",
    answers: true
  },
  {
    title: "constant(x)",
    name: "effect/Function#constant.fn1",
    enter: (run) => ({
      fn: run.closure(files.fn, "constant.fn1", { value: run.unknown("value", S.payload) }),
      self: run.unknown("self", S.payload),
      args: []
    }),
    module: "Functions",
    operator: "Constant",
    answers: true
  },
  {
    title: "a fiber exits after interrupting its children",
    name: "effect/internal/effect#fiberInterruptChildren.fn1",
    enter: (run) => ({
      fn: run.closure(files.runtime, "fiberInterruptChildren.fn1", { exit: run.unknown("exit", S.payload) }),
      self: run.unknown("self", S.payload),
      args: [run.unknown("x", S.payload)]
    }),
    module: "Functions",
    operator: "GivesTheExit",
    answers: true
  },
  {
    title: "what forever does after each round",
    name: "effect/internal/effect#forever.fn2.body.fn1",
    enter: (run) => ({
      fn: run.closure(files.runtime, "forever.fn2.body.fn1", {}),
      self: run.unknown("self", S.payload),
      args: [run.unknown("x", S.payload)]
    }),
    module: "Functions",
    operator: "GivesYieldNow",
    answers: true
  }
]

export const client: Client = {
  directory: fileURLToPath(new URL(".", import.meta.url)),
  world: fiberWorld,
  mustCover: primitivesInSource,
  facts: [
    "NoFields",
    "FailCauseIsEffect",
    "YieldIsNoEffect",
    "GrowsSame",
    "GrowsMore",
    "GrowsAdded",
    "FunctionsAreNoExits"
  ],
  opaque: ["FailCause", "Die", "Fn", "Closure", "Front", "Last", "Grows", "With", "Ensures"],
  constructors,
  outside: "Outside",
  every: "Every",
  contracts: [
    {
      title: "FiberImpl.getCont",
      name: "effect/internal/effect#FiberImpl.getCont",
      enter: (run) => ({
        fn: fiberOf(run).getCont,
        self: fiberOf(run),
        args: [run.unknown("key", S.oneOf(S.constant(keys.contA), S.constant(keys.contE)))]
      }),
      module: "GetCont",
      operator: "GetContStep",
      facts: ["EnsuresKeepsExit"],
      result: (run) => schemas(run.load(files.core, "Yield")).continuation
    },
    {
      title: "FiberImpl.runLoop",
      name: "effect/internal/effect#FiberImpl.runLoop",
      enter: (run) => ({ fn: fiberOf(run).runLoop, self: fiberOf(run), args: [effect(run, "effect")] }),
      module: "RunLoop",
      operator: "RunLoop",
      result: (run) => schemas(run.load(files.core, "Yield")).stopped
    },
    {
      title: "succeed(x) hands x on",
      of: "succeed",
      name: "effect/internal/core#exitSucceed.[evaluate]",
      enter: (run) =>
        calls(run.load(files.core, "exitSucceed")(run.unknown("x", S.payload)), keys.evaluate, [fiberOf(run)]),
      module: "Succeed",
      operator: "Succeed"
    },
    {
      title: "a failure asks who takes its cause",
      name: "effect/internal/core#exitFailCause.[evaluate]",
      enter: (run) =>
        calls(
          run.load(files.core, "exitFailCause")(run.unknown("cause", schemas(run.load(files.core, "Yield")).cause)),
          keys.evaluate,
          [fiberOf(run)]
        ),
      module: "Fail",
      operator: "Fail"
    },
    ...([["a value", keys.contA], ["a failure", keys.contE]] as const).map(([what, key]) => ({
      title: "a pending interrupt takes the place of " + what,
      name: "effect/internal/effect#deferredInterruptCont.[" + (key === keys.contA ? "contA" : "contE") + "]",
      enter: (run: Run) =>
        calls(run.binding(files.runtime, "deferredInterruptCont"), key, [run.unknown("x", S.payload), fiberOf(run)]),
      module: "Fail",
      operator: "Interrupts"
    })),
    {
      title: "FiberImpl.succeedWith",
      name: "effect/internal/effect#FiberImpl.succeedWith",
      enter: (run) => calls(fiberOf(run), "succeedWith", [run.unknown("x", S.payload)]),
      module: "Succeed",
      operator: "SucceedWith",
      result: (run) => schemas(run.load(files.core, "Yield")).next
    },
    {
      title: "whileLoop asks and runs its body",
      of: "whileLoop",
      name: "effect/internal/effect#whileLoop.[evaluate]",
      enter: (run) => calls(whileLoop(run), keys.evaluate, [fiberOf(run)]),
      module: "WhileLoop",
      operator: "WhileStarts"
    },
    {
      title: "whileLoop goes on when its body succeeds",
      of: "whileLoop",
      name: "effect/internal/effect#whileLoop.[contA]",
      enter: (run) => calls(whileLoop(run), keys.contA, [run.unknown("x", S.payload), fiberOf(run)]),
      module: "WhileLoop",
      operator: "WhileGoesOn"
    },
    ...computes,
    ...primitives,
    ...customEffects,
    ...lifecycle
  ]
}

if (import.meta.main) await main(client)
