import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import { constVoid } from "../../Function.ts"
import * as Scope from "../../Scope.ts"
import * as Stream from "../../Stream.ts"
import type * as MessageLog from "../MessageLog.ts"
import type * as Subscription from "../Subscription.ts"
import { going, hold } from "./closing.ts"
import { follow, fork, servicesOf } from "./fork.ts"
import * as Kernel from "./kernel.ts"
import * as services from "./services.ts"
import { duplicateKey } from "./subscriptions.ts"

interface Running {
  readonly name: string
  readonly deps: ReadonlyArray<Subscription.Dep> | undefined
  latest: Subscription.Subscription<any, any>
  fiber: Fiber.Fiber<unknown, unknown> | undefined
  attached: ReturnType<NonNullable<services.Direct[typeof services.direct]>>
}

// Placed up to the root, and the host shows its first node.
const drawn = (inst: Kernel.Instance): boolean => {
  for (let at: Kernel.Instance | undefined = inst; at !== undefined; at = at.parent) {
    if (at.rendered === undefined) return false
  }
  return inst.tree.host.visible?.(Kernel.nodeOf(inst.rendered!)) ?? true
}

interface State {
  readonly running: Map<string, Running>
  // Preserve declaration order when restarting subscriptions after a Layer swap.
  declared: Map<string, Subscription.Subscription<any, any>>
}

const stateOf = new WeakMap<Kernel.Instance, State>()

const stop = (running: Running): void => {
  try {
    running.attached?.close()
  } catch {
    // A throwing direct teardown mustn't leak this Subscription's fiber or skip sibling Subscriptions.
  } finally {
    running.fiber?.interruptUnsafe(Fiber.getCurrent()?.id)
  }
}

/** @internal */
export const sync = (inst: Kernel.Instance, swapped?: boolean): void => {
  if (inst.closed || inst.tree.host.inert) return
  let state = stateOf.get(inst)
  // The update that changed the provided key already evaluated the declaration.
  if (swapped) {
    if (state !== undefined) reconcile(inst, state.running, state.declared)
    return
  }
  const server = inst.tree.host.server
  if (
    server !== undefined &&
    (inst.parent !== undefined || checked.has(inst.tree))
  ) return
  let wanted: ReadonlyArray<Subscription.Subscription<any, any>>
  try {
    wanted = (inst.component as unknown as {
      readonly subscriptions: (
        model: unknown,
        props: unknown,
        results: unknown,
        shared: unknown
      ) => ReadonlyArray<Subscription.Subscription<any, any>>
    }).subscriptions(inst.model, inst.props, inst.results, inst.look)
  } catch (error) {
    if (server !== undefined) throw error
    return Kernel.fail(inst, "subscription", Cause.die(error))
  }
  const byKey = new Map<string, Subscription.Subscription<any, any>>()
  let declaration: services.Prefetch | undefined
  for (const subscription of wanted) {
    const declared = (subscription as { readonly [services.prefetch]?: services.Prefetch })[
      services.prefetch
    ]
    if (declared !== undefined) {
      if (declaration !== undefined) {
        return Kernel.fail(
          inst,
          "subscription",
          Cause.die(
            new Error(
              `${inst.path}: subscriptions returned Router.prefetch twice. An instance declares its routes' reads in one map.`
            )
          ),
          undefined,
          undefined,
          "effect/ui/Router/prefetch"
        )
      }
      declaration = declared
      continue
    }
    if (byKey.has(subscription.key)) {
      return Kernel.fail(
        inst,
        "subscription",
        Cause.die(duplicateKey(inst.path, subscription.key)),
        undefined,
        undefined,
        subscription.key
      )
    }
    byKey.set(subscription.key, subscription)
  }
  if (server !== undefined) return checkOnServer(inst, server, byKey)
  Context.get(servicesOf(inst.env), services.CurrentRoot)()?.declare?.(
    inst as never,
    declaration
  )
  if (state === undefined) {
    if (byKey.size === 0) return
    const made = new Map<string, Running>()
    stateOf.set(inst, state = { running: made, declared: byKey })
    ;(inst.closers ??= []).push(() => {
      const waits: Array<Fiber.Fiber<unknown, unknown>> = []
      stopAll(made, waits)
      hold(inst, waits)
    })
    ;(inst.swaps ??= []).push((waits) => {
      for (const [key, running] of made) {
        inst.tree.log?.(inst, {
          _tag: "SubscriptionStopped",
          key,
          name: running.name,
          deps: running.deps
        })
      }
      stopAll(made, waits)
    })
  }
  state.declared = byKey
  reconcile(inst, state.running, byKey)
}

// Register all entries before starting any. If a start dispatches a message that
// removes a later entry, that entry's identity check prevents it from starting.
const reconcile = (
  inst: Kernel.Instance,
  subscriptions: Map<string, Running>,
  byKey: Map<string, Subscription.Subscription<any, any>>
): void => {
  const log = inst.tree.log
  let began: Array<Running> | undefined
  for (const [key, running] of subscriptions) {
    if (byKey.has(key)) continue
    subscriptions.delete(key)
    log?.(inst, {
      _tag: "SubscriptionStopped",
      key,
      name: running.name,
      deps: running.deps
    })
    stop(running)
    if (running.fiber !== undefined && going(running.fiber)) {
      hold(inst, [running.fiber])
    }
  }
  for (const [key, subscription] of byKey) {
    const existing = subscriptions.get(key)
    if (existing !== undefined) {
      existing.latest = subscription
      existing.attached?.update?.(subscription)
      continue
    }
    const { deps, name } = subscription
    const running: Running = {
      name,
      deps,
      latest: subscription,
      fiber: undefined,
      attached: undefined
    }
    subscriptions.set(key, running)
    log?.(inst, { _tag: "SubscriptionStarted", key, name, deps })
    ;(began ??= []).push(running)
  }
  if (began === undefined) return
  for (const running of began) start(inst, subscriptions, running.latest.key, running)
}

const checked = new WeakSet<Kernel.Tree>()

const checkOnServer = (
  inst: Kernel.Instance,
  server: Kernel.Server,
  byKey: Map<string, Subscription.Subscription<any, any>>
): void => {
  checked.add(inst.tree)
  for (const subscription of byKey.values()) {
    const hook = (subscription as services.OnServer)[services.onServer]
    if (hook === undefined) continue
    const env = inst.env
    const run = () => env.ctx !== undefined && hook(env.ctx, server.report)
    if (env.cause === undefined && env.ctx === undefined) env.waiting.push(run)
    else run()
  }
}

const stopAll = (
  made: Map<string, Running>,
  waits: Array<Fiber.Fiber<unknown, unknown>>
): void => {
  // Remove entries before cleanup so their identity checks reject cleanup messages.
  const stopping = [...made.values()]
  made.clear()
  for (const running of stopping) {
    stop(running)
    if (running.fiber !== undefined && going(running.fiber)) {
      waits.push(running.fiber)
    }
  }
}

const start = (
  inst: Kernel.Instance,
  subscriptions: Map<string, Running>,
  key: string,
  running: Running
): void => {
  const current = () => !inst.closed && subscriptions.get(key) === running
  const again = () => start(inst, subscriptions, key, running)
  if (!current() || inst.hold?.(again)) return
  const env = inst.env
  let ctx = env.ctx
  if (ctx === undefined) {
    if (env.cause === undefined) {
      env.waiting.push(() => env.ctx !== undefined && again())
      return
    }
    ctx = inst.hold === undefined ? servicesOf(env) : undefined
    if (ctx === undefined) return
  }
  const tree = inst.tree
  const subscription = running.latest
  const source: MessageLog.Source = {
    _tag: "Subscription",
    key,
    name: running.name,
    deps: running.deps
  }
  const scope = Scope.makeUnsafe("sequential")
  const context = Context.add(ctx, Scope.Scope, scope)
  const enter = (f: (latest: Subscription.Subscription<any, any>) => void) =>
    follow(tree)(() => {
      Kernel.renderAbove(inst)
      if (current()) f(running.latest)
    })
  const deliver = (message: unknown, accepted?: () => void) =>
    enter(() => {
      accepted?.()
      Kernel.send(inst, message, source)
    })
  const failed = (cause: Cause.Cause<unknown>) =>
    follow(tree)(() => Kernel.fail(inst, "subscription", cause, undefined, undefined, key))
  let attached: ReturnType<NonNullable<services.Direct[typeof services.direct]>>
  try {
    attached = (subscription as services.Direct)[services.direct]?.(
      context,
      (message, accepted) => {
        if (current()) deliver(message, accepted)
      },
      (cause) => {
        if (current()) failed(cause)
      },
      enter,
      () => drawn(inst)
    )
  } catch (error) {
    attached = { initial: Effect.die(error), close: constVoid }
  }
  // Emitting during `attach` can stop this subscription.
  if (!current()) {
    try {
      attached?.close()
    } finally {
      // `close()` may still need the scope's resources.
      hold(inst, [fork(tree, context, Scope.close(scope, Exit.void))])
    }
    return
  }
  running.attached = attached
  const fiber = fork(
    tree,
    context,
    Effect.onExit(
      attached !== undefined
        ? attached.initial
        : Stream.runForEach(
          subscription.stream,
          (message) => Effect.sync(() => deliver(message))
        ),
      (exit) => Scope.close(scope, exit)
    )
  )
  running.fiber = fiber
  fiber.addObserver((exit) => {
    if (
      Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause) && current()
    ) failed(exit.cause)
  })
}
