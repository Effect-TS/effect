// Every primitive of the runtime: how to build one that stands for all, which of
// its methods the fiber calls, and the contract that says what the method does.
import type { Run } from "../../src/compiler/run.ts"
import * as S from "../../src/compiler/schema.ts"
import type { Contract } from "../../src/contracts.ts"
import { files, keys, schemas } from "./fiber.ts"

const { core, datagram, http, queue, runtime } = files
const known = (run: Run) => schemas(run.load(core, "Yield"))
const effect = (run: Run, hint = "self") => run.unknown(hint, known(run).effect)
const any = (run: Run, hint: string) => run.unknown(hint, S.payload)
const cause = (run: Run) => run.unknown("cause", known(run).cause)
// Functions of outside code, by what they return.
const gives = (result: (run: Run) => S.Schema) => (run: Run) =>
  run.unknown("f", S.fn(S.event(result(run)), { [keys.EffectTypeId]: S.absent }))
const givesEffect = gives((run) => known(run).effect)
const givesValue = gives(() => S.payload)
// A function that is given the fiber: calling it is a step of its own.
const withFiber = (result: (run: Run) => S.Schema) => (run: Run) => run.unknown("f", S.fn(S.split(result(run))))
const handlers = (run: Run) =>
  run.unknown("handlers", S.object({ onSuccess: S.fn(S.event(S.payload)), onFailure: S.fn(S.event(S.payload)) }))

// How the fiber calls each method. A success or a failure may come with the exit
// it is the outcome of.
const methods = {
  evaluate: { key: keys.evaluate, args: (_: Run, fiber: any) => [fiber] },
  contAll: { key: keys.contAll, args: (_: Run, fiber: any) => [fiber] },
  contA: {
    key: keys.contA,
    args: (run: Run, fiber: any) => {
      const x = any(run, "x")
      return [x, fiber, run.unknown("exit", exitOr(run.load(core, "exitSucceed")(x)))]
    }
  },
  contE: {
    key: keys.contE,
    args: (run: Run, fiber: any) => {
      const c = cause(run)
      return [c, fiber, run.unknown("exit", exitOr(run.load(core, "exitFailCause")(c)))]
    }
  }
}
const exitOr = (exit: unknown) => S.oneOf(S.constant(undefined), S.constant(exit))
type Method = keyof typeof methods

// The methods of what a constructor builds: the function that runs, and the
// operator that says what it does.
const node = (
  title: string,
  of: string | undefined,
  module: string,
  build: (run: Run) => any,
  functions: Partial<Record<Method, readonly [name: string, operator: string]>>
): Array<Contract> =>
  Object.entries(functions).map(([method, [name, operator]]) => {
    const { args, key } = methods[method as Method]
    return {
      title: title + ", " + method,
      name: "effect/" + name,
      enter: (run) => {
        const self = build(run)
        return { fn: self[key], self, args: args(run, run.state.roots[0]) }
      },
      module,
      operator,
      of
    }
  })

// The runtime's own functions that are given the fiber and reach its stack.
const reaches = (
  title: string,
  name: string,
  enter: (run: Run, fiber: any) => ReturnType<Contract["enter"]>,
  [module, operator]: readonly [module: string, operator: string],
  answers?: boolean
): Contract => ({
  title,
  name: "effect/" + name,
  enter: (run) => enter(run, run.state.roots[0]),
  module,
  operator,
  answers
})
// A function the runtime gives withFiber.
const callback = (
  title: string,
  name: string,
  operator: string,
  captured: (run: Run) => Record<string, unknown>
) =>
  reaches(title, "internal/effect#" + name, (run, fiber) => ({
    fn: run.closure(runtime, name, captured(run)),
    self: any(run, "receiver"),
    args: [fiber]
  }), ["Interruption", operator])

const e = "internal/effect#"
const c = "internal/core#"
export const primitives: ReadonlyArray<Contract> = [
  // Effects.
  ...node("sync(f)", "sync", "Start", (run) => run.load(runtime, "sync")(givesValue(run)), {
    evaluate: [e + "sync.[evaluate]", "Sync"]
  }),
  ...node("suspend(f)", "suspend", "Start", (run) => run.load(runtime, "suspend")(givesEffect(run)), {
    evaluate: [e + "suspend.[evaluate]", "Suspend"]
  }),
  ...node(
    "withFiber(f)",
    "withFiber",
    "Start",
    (run) => run.load(core, "withFiber")(withFiber((run) => known(run).effect)(run)),
    { evaluate: [c + "withFiber.[evaluate]", "WithFiber"] }
  ),
  ...node(
    "withFiberSucceed(f)",
    "withFiberSucceed",
    "Start",
    (run) => run.load(core, "withFiberSucceed")(withFiber(() => S.payload)(run)),
    { evaluate: [c + "withFiberSucceed.[evaluate]", "WithFiberSucceed"] }
  ),
  ...node(
    "yieldNow",
    "yieldNowWith",
    "Start",
    (run) => run.load(runtime, "yieldNowWith")(run.unknown("priority", S.oneOf(S.constant(undefined), S.integer()))),
    { evaluate: [e + "yieldNowWith.[evaluate]", "YieldNow"] }
  ),
  ...node("callback(register)", "callback", "Start", (run) => {
    const { effect } = known(run)
    // It may resume at once, and may return an effect that cancels.
    const register = S.event(S.oneOf(S.constant(undefined), effect), true, { argument: 0, with: effect })
    return run.binding(runtime, "callbackOptions")(
      run.unknown("register", S.fn(register)),
      run.unknown("withSignal", S.boolean),
      any(run, "blockedOn")
    )
  }, { evaluate: [e + "callbackOptions.fn1.Proto.[evaluate]", "Callback"] }),
  ...node("gen", "iterate", "Start", (run) => {
    const { effect, exit } = known(run)
    const result = S.object({ done: S.boolean, value: S.oneOf(exit, effect) })
    return run.binding(runtime, "fromIteratorUnsafe")(
      run.unknown("iterator", S.object({ next: S.fn(S.event(result)) }))
    )
  }, {
    evaluate: [e + "fromIteratorUnsafe.fn1.Proto.[evaluate]", "IterateStarts"],
    contA: [e + "fromIteratorUnsafe.fn1.Proto.[contA]", "IterateGoesOn"]
  }),
  // An error can be run: it fails with itself.
  reaches("an error", c + "YieldableError.fn1.proto.[evaluate]", (run, fiber) => ({
    fn: run.closure(core, "YieldableError.fn1.proto.[evaluate]", {}),
    self: any(run, "error"),
    args: [fiber]
  }), ["Start", "FailsWithItself"]),

  // Frames: what waits on the stack for an outcome.
  {
    title: "a frame runs its effect",
    name: "effect/" + e + "evaluateCont",
    enter: (run) => ({
      fn: run.binding(runtime, "evaluateCont"),
      self: run.unknown("frame", S.object({ [keys.args]: known(run).effect })),
      args: [run.state.roots[0]]
    }),
    module: "Frames",
    operator: "RunsFirst",
    of: [
      "andThen",
      "as",
      "flatMap",
      "map",
      "tap",
      "tapWith",
      "andGive",
      "catchCause",
      "matchCauseEffect",
      "match",
      "matchCause"
    ]
  },
  ...node(
    "andThen(e, next)",
    "andThen",
    "Frames",
    (run) => run.load(runtime, "andThen")(effect(run), effect(run, "next")),
    { contA: [e + "returnPayload", "AndThen"] }
  ),
  ...node("flatMap(e, f)", "flatMap", "Frames", (run) => run.load(runtime, "flatMap")(effect(run), givesEffect(run)), {
    contA: [e + "andThenCont", "FlatMap"]
  }),
  ...node("map(e, f)", "map", "Frames", (run) => run.load(runtime, "map")(effect(run), givesValue(run)), {
    contA: [e + "mapCont", "Map"]
  }),
  ...node("tap(e, f)", "tap", "Frames", (run) => run.load(runtime, "tap")(effect(run), givesEffect(run)), {
    contA: [e + "tapCont", "Tap"]
  }),
  ...node(
    "tap(e, other)",
    "tapWith",
    "Frames",
    (run) => run.load(runtime, "tap")(effect(run), effect(run, "other")),
    { contA: [e + "tapEffectCont", "TapWith"] }
  ),
  ...node("tap, afterwards", "andGive", "Frames", (run) => {
    const ContImpl = run.binding(runtime, "ContImpl")
    return new ContImpl(effect(run), run.binding(runtime, "succeedPayload"), any(run, "value"))
  }, { contA: [e + "succeedPayload", "AndGive"] }),
  ...node(
    "catchCause(e, f)",
    "catchCause",
    "Frames",
    (run) => run.load(runtime, "catchCause")(effect(run), givesEffect(run)),
    { contE: [e + "andThenCont", "CatchCause"] }
  ),
  ...node(
    "matchCauseEffect(e, options)",
    "matchCauseEffect",
    "Frames",
    (run) =>
      run.load(runtime, "matchCauseEffect")(effect(run), {
        onSuccess: givesEffect(run),
        onFailure: run.unknown("g", S.fn(S.event(known(run).effect)))
      }),
    {
      contA: [e + "andThenCont", "MatchEffectSuccess"],
      contE: [e + "OnSuccessAndFailureProto.[contE]", "MatchEffectFailure"]
    }
  ),
  ...node("match(e, options)", "match", "Frames", (run) => run.load(runtime, "match")(effect(run), handlers(run)), {
    contA: [e + "matchSuccess", "MatchSuccess"],
    contE: [e + "MatchImpl.[contE]", "MatchFailure"]
  }),
  ...node(
    "matchCause(e, options)",
    "matchCause",
    "Frames",
    (run) => run.load(runtime, "matchCause")(effect(run), handlers(run)),
    {
      contA: [e + "matchSuccess", "MatchCauseSuccess"],
      contE: [e + "MatchCauseImpl.[contE]", "MatchCauseFailure"]
    }
  ),
  ...node("exit(e)", "exitOf", "Frames", (run) => run.binding(runtime, "exitPrimitive")(effect(run)), {
    evaluate: [e + "exitPrimitive.[evaluate]", "ExitRuns"],
    contA: [e + "exitPrimitive.[contA]", "ExitSuccess"],
    contE: [e + "exitPrimitive.[contE]", "ExitFailure"]
  }),
  ...node(
    "onExit(e, f)",
    "onExit",
    "OnExit",
    (run) =>
      run.load(runtime, "onExitPrimitive")(
        effect(run),
        gives((run) => S.oneOf(S.constant(undefined), known(run).effect))(run),
        run.unknown("interruptible", S.oneOf(S.constant(undefined), S.boolean))
      ),
    {
      evaluate: [e + "OnExitImpl.fn1.Proto.[evaluate]", "OnExitRuns"],
      contAll: [e + "OnExitImpl.fn1.Proto.[contAll]", "OnExitShields"],
      contA: [e + "OnExitImpl.fn1.Proto.[contA]", "OnExitSuccess"],
      contE: [e + "OnExitImpl.fn1.Proto.[contE]", "OnExitFailure"]
    }
  ),
  reaches(
    "a finalizer that fails too",
    e + "combineFinalizerCause.fn1",
    (run) => ({
      fn: run.closure(runtime, "combineFinalizerCause.fn1", {
        exit_: run.load(core, "exitFailCause")(any(run, "first"))
      }),
      self: undefined,
      args: [any(run, "second")]
    }),
    ["OnExit", "BothFailed"],
    true
  ),
  reaches("adding a finalizer", e + "onExitUnsafe", (run, fiber) => ({
    fn: run.load(runtime, "onExitUnsafe"),
    self: undefined,
    args: [fiber, givesEffect(run)]
  }), ["OnExit", "AddsFinalizer"]),

  // Interruption.
  ...node(
    "callback's cancellation",
    "cancelsWith",
    "Interruption",
    (run) => run.binding(runtime, "asyncFinalizer")(effect(run)),
    {
      contAll: [e + "asyncFinalizer.[contAll]", "CancelShields"],
      contE: [e + "asyncFinalizer.[contE]", "Cancels"]
    }
  ),
  ...node(
    "restoring interruptibility",
    "restores",
    "Interruption",
    (run) => run.binding(runtime, "setInterruptible")(run.unknown("on", S.boolean)),
    { contAll: [e + "setInterruptible.[contAll]", "Restores"] }
  ),
  reaches("an interrupt that waited", e + "setInterruptible.[contAll].fn1", (run, fiber) => ({
    fn: run.closure(runtime, "setInterruptible.[contAll].fn1", { fiber }),
    self: any(run, "receiver"),
    args: [any(run, "x"), fiber]
  }), ["Interruption", "InterruptWaited"]),
  callback("uninterruptible(e)", "uninterruptible.fn1", "Uninterruptible", (run) => ({ self: effect(run) })),
  callback("interruptible(e)", "interruptible.fn1", "Interruptible", (run) => ({ self: effect(run) })),
  callback(
    "uninterruptibleMask(f)",
    "uninterruptibleMask.fn1",
    "UninterruptibleMask",
    (run) => ({ f: givesEffect(run) })
  ),
  callback("interruptibleMask(f)", "interruptibleMask.fn1", "InterruptibleMask", (run) => ({ f: givesEffect(run) })),
  reaches("entering an uninterruptible region", e + "fiberEnterUninterruptibleUnsafe", (run, fiber) => ({
    fn: run.load(runtime, "fiberEnterUninterruptibleUnsafe"),
    self: undefined,
    args: [fiber]
  }), ["Interruption", "EntersUninterruptible"]),
  reaches("entering an interruptible region", e + "fiberEnterInterruptibleUnsafe", (run, fiber) => ({
    fn: run.load(runtime, "fiberEnterInterruptibleUnsafe"),
    self: undefined,
    args: [fiber]
  }), ["Interruption", "EntersInterruptible"]),

  // Of modules built on the runtime.
  ...node("Queue.take", "takeOne", "Modules", (run) => run.load(queue, "take")(any(run, "queue")), {
    evaluate: ["Queue#take.[core.evaluate]", "TakesOne"]
  }),
  ...node("Queue, taking several", undefined, "Modules", (run) => {
    const { effect, exit } = known(run)
    return run.binding(queue, "suspendTake")(gives(() => S.oneOf(exit, effect))(run))
  }, { evaluate: ["Queue#suspendTake.[core.evaluate]", "TakesSeveral"] }),

  ...node("DatagramSocket, unpark", undefined, "Modules", (run) => {
    return run.binding(datagram, "unpark")(
      run.unknown("state", S.object({ removeWaiter: S.fn(S.harmless(S.payload)) }))
    )
  }, { contAll: ["socket/DatagramSocket#unpark.[contAll]", "Unparks"] }),
  reaches("DatagramSocket, pull", "socket/DatagramSocket#makePull.fn1", (run, fiber) => {
    const { effect } = known(run)
    const state = S.object({
      buffer: S.object({ length: S.integer(0) }),
      take: S.fn(S.event(S.payload)),
      failure: S.oneOf(S.constant(undefined), effect),
      park: S.fn(S.harmless(S.payload)),
      unpark: S.payload
    })
    return {
      fn: run.closure(datagram, "makePull.fn1", { state: run.unknown("state", state) }),
      self: any(run, "receiver"),
      args: [fiber]
    }
  }, ["Modules", "Pulls"]),
  ...(["contA", "contE"] as const).map((method) =>
    reaches(
      "HttpEffect, request frame, " + method,
      "http/HttpEffect#toHandled.RequestFrame.[" + method + "]",
      (run, fiber) => {
        const { cause, effect, exit } = known(run)
        const frame = S.object({ prev: S.payload, finish: S.fn(S.event(S.oneOf(S.constant(undefined), effect))) })
        const captured = {
          finishAfter: run.closure(http, "toHandled.finishAfter", { RequestFrame: undefined }),
          ...(method === "contA"
            ? { sendResponse: run.unknown("sendResponse", S.fn(S.harmless(S.oneOf(exit, effect)))) }
            : { handleCause: run.unknown("handleCause", S.fn(S.harmless(effect))) })
        }
        return {
          fn: run.closure(http, "toHandled.RequestFrame.[" + method + "]", captured),
          self: run.unknown("frame", frame),
          args: [method === "contA" ? any(run, "x") : run.unknown("cause", cause), fiber]
        }
      },
      ["Modules", method === "contA" ? "SendsResponse" : "HandlesRequestCause"]
    )
  ),
  reaches("HttpEffect, starting a request", "http/HttpEffect#toHandled.fn12", (run, fiber) => {
    const gives = S.fn(S.event(known(run).effect))
    run.cell(fiber, "context", S.payload, "context")
    return {
      fn: run.closure(http, "toHandled.fn12", {
        self: effect(run),
        middleware: run.unknown("middleware", S.oneOf(S.constant(undefined), S.object({}))),
        // What the frame is made of does not matter here: any constructor does.
        RequestFrame: run.binding(runtime, "ContImpl"),
        traced: run.unknown("traced", gives),
        withMiddleware: run.unknown("withMiddleware", gives),
        finishAfter: run.closure(http, "toHandled.finishAfter", { RequestFrame: undefined })
      }),
      self: any(run, "receiver"),
      args: [fiber]
    }
  }, ["Modules", "StartsRequest"])
]
