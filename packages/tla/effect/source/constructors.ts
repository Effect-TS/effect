// The functions that build effects and frames, by the names contracts use for what
// they build. What a name stands for is taken from the function's source.
import type { Run } from "../../src/compiler/run.ts"
import * as S from "../../src/compiler/schema.ts"
import type { Constructor } from "../../src/contracts.ts"
import { files, schemas } from "./fiber.ts"

const { core, queue, runtime } = files
const effect = (run: Run, hint = "self") => run.unknown(hint, schemas(run.load(core, "Yield")).effect)
const any = (run: Run, hint: string) => run.unknown(hint, S.payload)
const func = (run: Run, hint: string) => run.unknown(hint, S.fn(S.event(S.payload), { "~effect/Effect": S.absent }))

const builds = (
  as: string,
  name: string,
  args: (run: Run) => ReadonlyArray<unknown>,
  { contract, file = runtime, partly }: {
    readonly contract: string
    readonly file?: string
    readonly partly?: boolean
  }
): Constructor => ({
  name: (file === core ? "effect/internal/core#" : file === queue ? "effect/Queue#" : "effect/internal/effect#") + name,
  as,
  enter: (run) => ({ fn: run.binding(file, name), self: undefined, args: args(run) }),
  partly,
  contract
})

// Each may be built from the ones before it.
export const constructors: ReadonlyArray<Constructor> = [
  builds("succeed", "exitSucceed", (run) => [any(run, "value")], { contract: "SucceedContract", file: core }),
  builds("sync", "sync", (run) => [any(run, "f")], { contract: "SyncContract" }),
  builds("suspend", "suspend", (run) => [any(run, "f")], { contract: "SuspendContract" }),
  builds("withFiber", "withFiber", (run) => [any(run, "f")], { contract: "WithFiberContract", file: core }),
  builds("withFiberSucceed", "withFiberSucceed", (run) => [any(run, "f")], {
    contract: "WithFiberSucceedContract",
    file: core
  }),
  builds("yieldNowWith", "yieldNowWith", (run) => [any(run, "priority")], { contract: "YieldNowContract" }),
  builds(
    "callback",
    "callbackOptions",
    (run) => [any(run, "register"), any(run, "withSignal"), any(run, "blockedOn")],
    { contract: "CallbackContract" }
  ),
  builds("cancelsWith", "asyncFinalizer", (run) => [any(run, "cancel")], { contract: "CancelsContract" }),
  builds("iterate", "fromIteratorUnsafe", (run) => [any(run, "iterator")], {
    contract: "IterateContract",
    partly: true
  }),
  // andThen and tap take a function or an effect. With a function, andThen is
  // flatMap.
  builds("andThen", "andThen", (run) => [effect(run), effect(run, "next")], {
    contract: "AndThenContract",
    partly: true
  }),
  builds("as", "as", (run) => [effect(run), any(run, "value")], { contract: "AsContract" }),
  builds("flatMap", "flatMap", (run) => [effect(run), any(run, "f")], { contract: "FlatMapContract" }),
  builds("map", "map", (run) => [effect(run), any(run, "f")], { contract: "MapContract" }),
  builds("tap", "tap", (run) => [effect(run), func(run, "f")], { contract: "TapContract", partly: true }),
  builds("tapWith", "tap", (run) => [effect(run), effect(run, "other")], { contract: "TapWithContract", partly: true }),
  {
    // andGive(e, x) runs e and then succeeds with x: what tap goes on with.
    name: "effect/internal/effect#tapEffectCont",
    as: "andGive",
    enter: (run) => ({
      fn: run.binding(runtime, "tapEffectCont"),
      self: { payload: effect(run) },
      args: [any(run, "value")]
    }),
    partly: true,
    contract: "AndGiveContract"
  },
  builds("catchCause", "catchCause", (run) => [effect(run), any(run, "f")], { contract: "CatchCauseContract" }),
  builds(
    "matchCauseEffect",
    "matchCauseEffect",
    (run) => [effect(run), { onSuccess: any(run, "onSuccess"), onFailure: any(run, "onFailure") }],
    { contract: "MatchCauseEffectContract", partly: true }
  ),
  builds("match", "match", (run) => [effect(run), any(run, "handlers")], { contract: "MatchContract" }),
  builds("matchCause", "matchCause", (run) => [effect(run), any(run, "handlers")], { contract: "MatchCauseContract" }),
  // exit(e), for an e that is not already an exit.
  builds("exitOf", "exitPrimitive", (run) => [effect(run)], { contract: "ExitOfContract" }),
  builds("onExit", "onExitPrimitive", (run) => [effect(run), any(run, "f"), any(run, "interruptible")], {
    contract: "OnExitContract"
  }),
  builds("restores", "setInterruptible", (run) => [any(run, "on")], { contract: "RestoresContract" }),
  builds("uninterruptible", "uninterruptible", (run) => [effect(run)], { contract: "UninterruptibleContract" }),
  builds("interruptible", "interruptible", (run) => [effect(run)], { contract: "InterruptibleContract" }),
  builds("uninterruptibleMask", "uninterruptibleMask", (run) => [any(run, "f")], {
    contract: "UninterruptibleMaskContract"
  }),
  builds("interruptibleMask", "interruptibleMask", (run) => [any(run, "f")], { contract: "InterruptibleMaskContract" }),
  builds("takeOne", "take", (run) => [any(run, "queue")], { contract: "TakeOneContract", file: queue, partly: true }),
  builds("whileLoop", "whileLoop", (run) => [any(run, "options")], { contract: "WhileLoopContract" }),
  builds("forever", "forever", (run) => [effect(run)], { contract: "ForeverContract" })
]
