// What the compiler cannot know about Effect: which fields of a fiber are the
// program state and what they can hold, what may be asked of an unknown effect
// or frame, and which calls are steps of their own. Nothing here says what the
// runtime does: that comes from running its source.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Sources } from "../../src/compiler/evaluator.ts"
import type { LoopPolicy, Run, State, World } from "../../src/compiler/run.ts"
import * as S from "../../src/compiler/schema.ts"
import type { Schema } from "../../src/compiler/schema.ts"
import * as T from "../../src/compiler/term.ts"

const resolve = (specifier: string) => fileURLToPath(import.meta.resolve(specifier))
export const files = {
  effect: resolve("effect/Effect"),
  context: resolve("effect/Context"),
  fn: resolve("effect/Function"),
  runtime: resolve("effect/Effect").replace(/Effect\.ts$/, "internal/effect.ts"),
  queue: resolve("effect/Queue"),
  datagram: resolve("effect/socket/DatagramSocket"),
  http: resolve("effect/http/HttpEffect"),
  effectable: resolve("effect/Effectable"),
  config: resolve("effect/Config"),
  prompt: resolve("effect/cli/Prompt"),
  command: resolve("effect/Effect").replace(/Effect\.ts$/, "cli/internal/command.ts"),
  process: resolve("effect/process/ChildProcess"),
  statement: resolve("effect/sql/Statement"),
  activity: resolve("effect/Effect").replace(/Effect\.ts$/, "workflow/internal/activity.ts"),
  core: resolve("effect/Effect").replace(/Effect\.ts$/, "internal/core.ts")
}
export const root = fileURLToPath(new URL("../../../..", import.meta.url))

// The protocol keys of the runtime. They are plain strings.
export const keys = {
  evaluate: "~effect/Effect/evaluate",
  contA: "~effect/Effect/successCont",
  contE: "~effect/Effect/failureCont",
  contAll: "~effect/Effect/ensureCont",
  identifier: "~effect/Effect/identifier",
  args: "~effect/Effect/args",
  EffectTypeId: "~effect/Effect",
  ExitTypeId: "~effect/Exit"
} as const

const protocol = [keys.identifier, keys.evaluate, keys.contA, keys.contE, keys.contAll]

// Unknown effects, frames and exits. An effect may only be evaluated, and a
// frame only asked for its continuations. Both are steps of their own.
export function schemas(Yield: unknown) {
  const effect: { kind: "object"; fields: Record<string, Schema> } = { kind: "object", fields: {} }
  const next = S.oneOf(S.constant(Yield), effect)
  // A value without an evaluate method is not a valid effect: the run loop
  // rejects it.
  effect.fields[keys.evaluate] = S.oneOf(S.absent, S.fn(S.split(next)))
  effect.fields[keys.ExitTypeId] = S.absent
  effect.fields[keys.EffectTypeId] = S.payload
  const handler = S.oneOf(S.constant(undefined), S.fn(S.split(next)))
  const frame = S.object({
    // It may change the fiber, and returns the continuation to use instead of
    // the frame's own, or undefined.
    [keys.contAll]: S.oneOf(
      S.constant(undefined),
      S.fn(S.rely("Ensures", S.oneOf(S.constant(undefined), S.object({})), true))
    ),
    [keys.contA]: handler,
    [keys.contE]: handler,
    [keys.identifier]: S.oneOf(S.absent, S.payload)
  })
  const exit = S.object({
    [keys.ExitTypeId]: S.constant(keys.ExitTypeId),
    [keys.evaluate]: S.fn(S.split(next)),
    _tag: S.oneOf(S.constant("Success"), S.constant("Failure")),
    value: S.payload
  })
  // What a suspended fiber keeps: nothing, its exit, or the function that
  // marks it resumed.
  const resume = S.fn(S.event(S.constant(undefined), false), { [keys.ExitTypeId]: S.absent })
  // What getCont gives: nothing, or something that takes the outcome.
  const taker = S.fn(S.split(next))
  const continuation = S.oneOf(
    S.constant(undefined),
    S.object({ [keys.contA]: taker, [keys.contE]: taker, [keys.identifier]: S.oneOf(S.absent, S.payload) })
  )
  // A cause. Only its reasons are read, to leave some of them out.
  const cause = S.object({ reasons: S.object({ filter: S.fn(S.rely("Unchanged", S.payload)) }) })
  // What the run loop gives: it stopped, or the exit.
  const stopped = S.oneOf(S.constant(Yield), exit)
  return { effect, next, frame, exit, resume, continuation, cause, stopped }
}

// The source is read and parsed once.
const sources = new Sources({ get: (file: string) => readFileSync(file, "utf8") })

export function fiberWorld(contract: World["contract"]): World {
  const fibers = new WeakSet<object>()
  const controllers = new WeakSet<object>()
  const signal = {}
  let Yield: unknown
  const world: World = {
    sources,
    root,
    globals: {
      undefined,
      Symbol,
      Object,
      Array,
      Map,
      WeakMap,
      Set,
      WeakSet,
      Reflect,
      Number,
      Math,
      ArrayBuffer,
      Date,
      RegExp,
      // oxlint-disable-next-line unicorn/no-thenable
      Promise: { resolve: () => ({ then: () => undefined }) },
      Error: function(this: { stack: string }) {
        this.stack = "~effect/Effect/successCont"
      },
      globalThis: { Array },
      AbortController: function(this: { signal: object; abort: () => void }) {
        this.signal = signal
        this.abort = () => {}
        controllers.add(this)
      }
    },
    state: (run) => {
      Yield = run.load(files.core, "Yield")
      return fiberState(run)
    },
    named(value) {
      if (value === Yield && Yield !== undefined) return "Yield"
      if (value !== null && typeof value === "object" && fibers.has(value)) return "Fiber"
      if (value === signal) return "Signal"
      if (value !== null && typeof value === "object" && controllers.has(value)) return "Controller"
      return undefined
    },
    keys(object) {
      const own = Object.keys(object)
      if (keys.evaluate in object) {
        const extra: Array<string> = protocol.filter((k) => !own.includes(k))
        if (keys.ExitTypeId in object) extra.push(keys.ExitTypeId, "_tag")
        return [...own, ...extra]
      }
      return own
    },
    ...(contract ? { contract } : {}),
    names,
    decide(run, fn, receiver) {
      // What is in a cause does not matter here: it is made by a function that is
      // not looked at.
      const made = causes[run.nameOf(fn)]
      if (made) return { kind: "pure", term: (_, args) => T.app(made, ...args) } as const
      // It replaces the fiber's context and what is kept with it, not the stack.
      if (run.nameOf(fn) === "effect/internal/effect#FiberImpl.setContext") {
        return { kind: "rely", relation: "SetsContext", result: S.constant(undefined) } as const
      }
      const result = computed(schemas(Yield))[run.nameOf(fn)]
      if (result) {
        return { kind: "computes", result, term: asked[run.nameOf(fn)] } as const
      }
      // Evaluating an effect, or handing an outcome to a frame, is a step.
      if (receiver !== null && typeof receiver === "object" && !run.isUnknown(receiver)) {
        for (const key of [keys.evaluate, keys.contA, keys.contE]) {
          if (key in receiver && (receiver as any)[key] === fn) {
            return { kind: "split", result: schemas(Yield).next } as const
          }
        }
      }
      return undefined
    },
    loop(_run, _head, site): LoopPolicy | undefined {
      const s = schemas(Yield)
      if (site.endsWith("#FiberImpl.runLoop#loop1")) {
        // The run loop reaches its head with Yield only to deliver an interrupt.
        return { kind: "generalize", bindings: { current: s.next, yielding: S.boolean, resuming: S.boolean } }
      }
      if (site.endsWith("#exitFailCause.[evaluate]#loop1")) {
        return { kind: "generalize", bindings: { cont: s.continuation, skippedHandler: S.boolean } }
      }
      if (site.endsWith("#fromIteratorUnsafe.fn1.Proto.[contA]#loop1")) {
        return { kind: "generalize", bindings: { value: S.payload } }
      }
      if (site.endsWith("#FiberImpl.evaluate#loop1")) return { kind: "generalize", bindings: { i: S.integer(0) } }
      if (site.endsWith("#FiberImpl.getCont#loop1")) return { kind: "generalize", bindings: {} }
      return undefined
    }
  }

  // The fiber: a real FiberImpl whose fields are unknown at the start of
  // every piece.
  function fiberState(run: Run): State {
    const FiberImpl = run.load(files.runtime, "FiberImpl")
    const empty = run.load(files.context, "empty")
    const fiber = new FiberImpl(empty(), true)
    fibers.add(fiber)
    const s = schemas(Yield)
    const dispatcher = S.object({ scheduleTask: S.fn(S.event(S.constant(undefined), false)) })
    const scheduler = S.object({
      shouldYield: S.fn(S.rely("Unchanged", S.boolean)),
      makeDispatcher: S.fn(S.event(dispatcher, false))
    })
    const cache = S.object({
      scheduler,
      preventYield: S.boolean,
      tracerContext: S.constant(undefined),
      tracer: S.oneOf(S.constant(undefined), S.object({})),
      stackFrame: S.constant(undefined),
      runtimeMetrics: S.constant(undefined),
      span: S.constant(undefined)
    })
    const fields: Record<string, Schema> = {
      _deferredInterrupt: S.boolean,
      _interruptedCause: S.oneOf(S.constant(undefined), s.cause),
      interruptible: S.boolean,
      _yielded: S.oneOf(S.constant(undefined), s.exit, s.resume),
      _autoYielded: S.boolean,
      // The run loop only saves and restores it.
      _running: S.payload,
      _exit: S.oneOf(S.constant(undefined), s.exit),
      _observers: S.oneOf(S.constant(undefined), S.array(S.fn(S.event(S.payload)))),
      _asyncContext: S.constant(undefined),
      _parent: S.constant(undefined),
      _children: S.constant(undefined),
      // Created by the first yield and kept.
      _dispatcher: S.oneOf(S.constant(undefined), dispatcher),
      supervisor: S.constant(undefined),
      currentOpCount: S.integer(),
      cache
    }
    const stack = run.array("stack", s.frame)
    const install = () => {
      for (const [key, schema] of Object.entries(fields)) run.cell(fiber, key, schema, key)
    }
    install()
    fiber._stack = stack
    return {
      roots: [fiber],
      generalize() {
        run.refresh(fiber)
        run.refreshArray(stack)
      },
      view() {
        return T.rec([
          ["stack", run.print(stack)],
          ...Object.keys(fields).map((key) => [key, run.peek(fiber, key)] as const)
        ])
      }
    }
  }

  return world
}

// Functions that compute causes, and the operators in Effect.tla that stand for
// what they return.
const causes: Record<string, string> = {
  "effect/internal/core#causeAddInterrupts": "AddInterrupts",
  "effect/internal/core#causeFromReasons": "CauseOf",
  "effect/internal/core#causeCombine": "BothCauses",
  "effect/internal/effect#causeElectDefects": "DefectsFirst",
  "effect/internal/effect#causeInterrupt": "InterruptBy",
  "effect/internal/effect#causeAnnotateMap": "Annotated",
  "effect/internal/core#causeInterrupt": "InterruptBy",
  "effect/internal/core#causeAnnotateMap": "Annotated"
}
// Functions whose result is read, by the operators that stand for them.
const asked: Record<string, (args: ReadonlyArray<T.Tla>) => T.Tla> = {
  "effect/internal/effect#hasInterrupts": ([cause]) => T.app("HasInterrupts", cause!),
  "effect/internal/effect#findRecoverableError": ([cause]) => T.app("Recoverable", cause!),
  // What the fiber's context has for a key.
  "effect/Context#getUnsafe": ([, key]) => T.app("ServiceOf", key!),
  "effect/internal/effect#FiberImpl.getRef": ([key]) => T.app("ServiceOf", key!)
}
// Other functions that are not looked at, and what they give.
const computed = (s: ReturnType<typeof schemas>): Record<string, Schema> => ({
  "effect/internal/effect#hasInterrupts": S.boolean,
  "effect/internal/effect#findRecoverableError": S.object({
    _tag: S.oneOf(S.constant("Success"), S.constant("Failure")),
    success: S.payload,
    failure: S.payload
  }),
  "effect/Queue#takeUnsafe": S.oneOf(S.constant(undefined), s.exit),
  "effect/Queue#awaitTake": s.effect,
  "effect/Context#add": S.payload,
  // Only the spawner of child processes is looked into.
  "effect/Context#getUnsafe": S.object({ spawn: S.fn(S.event(s.effect)) }),
  // Only the one that names the span of a sql statement is called.
  "effect/internal/effect#FiberImpl.getRef": S.fn(S.event(S.payload)),
  "effect/Scope#makeUnsafe": S.payload,
  "effect/http/HttpMiddleware#isTracerDisabledUnsafe": S.boolean
})

// Failures, printed by name: with a cause, and with a defect that was thrown.
const names: ReadonlyArray<T.Named> = [
  {
    name: "FailCause",
    arity: 1,
    value: (cause) =>
      T.rec([
        [keys.args, cause],
        [keys.identifier, T.str("Failure")],
        [keys.evaluate, T.app("Fn", T.str("effect/internal/core#exitFailCause.[evaluate]"))],
        [keys.contA, T.UNDEFINED],
        [keys.contE, T.UNDEFINED],
        [keys.contAll, T.UNDEFINED],
        [keys.ExitTypeId, T.str(keys.ExitTypeId)],
        ["_tag", T.str("Failure")]
      ])
  },
  {
    name: "Die",
    arity: 1,
    value: (defect) => {
      const reason = T.rec([
        ["~effect/Cause/Reason", T.str("~effect/Cause/Reason")],
        ["annotations", T.rec([])],
        ["_tag", T.str("Die")],
        ["defect", defect]
      ])
      return T.app("FailCause", T.rec([["~effect/Cause", T.str("~effect/Cause")], ["reasons", T.seq([reason])]]))
    }
  }
]
