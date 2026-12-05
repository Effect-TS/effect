/**
 * Kept separate from the kernel so bundlers can omit unused `Renderer.onFlush` support.
 *
 * @internal
 */
import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Scope from "../../Scope.ts"
import * as Kernel from "./kernel.ts"

interface Hook {
  readonly before: (() => void) | undefined
  readonly after: (() => void) | undefined
  readonly context: Context.Context<never>
  // Eligible for the current pair, with `after` still pending.
  due: boolean
}

class Flushes implements Kernel.Flushes {
  readonly hooks = new Set<Hook>()
  phase: "idle" | "open" | "committed" = "idle"
  readonly tree: Kernel.Tree
  constructor(tree: Kernel.Tree) {
    this.tree = tree
  }
  writing(): void {
    // Deliver pending `after` callbacks before another write. A nested write
    // from `after` may open the next pair before this call returns.
    this.flushed()
    if (this.phase === "open") return
    this.phase = "open"
    // Schedule a commit even for writes outside a flush.
    Kernel.wake(this.tree)
    // Freeze eligibility before callbacks can register more hooks.
    for (const hook of this.hooks) hook.due = true
    for (const hook of this.hooks) {
      if (hook.due) call(hook, hook.before, "before")
    }
  }
  committing(): void {
    if (this.phase === "open") this.phase = "committed"
  }
  flushed(): void {
    if (this.phase !== "committed") return
    for (const hook of this.hooks) {
      if (this.phase !== "committed") return
      if (!hook.due) continue
      hook.due = false
      call(hook, hook.after, "after")
    }
    if (this.phase === "committed") this.phase = "idle"
  }
}

const call = (hook: Hook, f: (() => void) | undefined, phase: "before" | "after"): void => {
  if (f === undefined) return
  try {
    f()
  } catch (error) {
    Effect.runForkWith(hook.context)(
      Effect.logError(`Renderer.onFlush: ${phase} failed`, Cause.die(error))
    )
  }
}

/** @internal */
export const onFlush = (options: {
  readonly before?: (() => void) | undefined
  readonly after?: (() => void) | undefined
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.contextWith((context: Context.Context<Scope.Scope>) => {
    const tree = Context.get(context, Kernel.CurrentTree)
    if (tree === undefined || tree.closed) return Effect.void
    const flushes = (tree.flushes ??= new Flushes(tree)) as Flushes
    const hook: Hook = {
      before: options.before,
      after: options.after,
      context: context as Context.Context<never>,
      due: false
    }
    flushes.hooks.add(hook)
    return Scope.addFinalizer(
      Context.get(context, Scope.Scope),
      Effect.sync(() => {
        flushes.hooks.delete(hook)
        if (flushes.hooks.size === 0) tree.flushes = undefined
      })
    )
  })
