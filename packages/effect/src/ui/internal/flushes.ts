/**
 * The hooks of `Renderer.onFlush`. Only that function imports this module,
 * so a tree without hooks ships none of it.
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
  // Whether this hook ran `before` in the current pair and its `after` is still due.
  due: boolean
}

class Flushes implements Kernel.Flushes {
  // A Set visits what's added while iterating and skips what's deleted.
  readonly hooks = new Set<Hook>()
  // "open" from a write until the commit, then "committed" until each `after` ran.
  phase: "idle" | "open" | "committed" = "idle"
  readonly tree: Kernel.Tree
  constructor(tree: Kernel.Tree) {
    this.tree = tree
  }
  writing(): void {
    // A write from an `after` or a `committed` callback ends the last pair
    // first, so each hook gets its `after` before its next `before`. An
    // `after` that writes opens the next pair itself.
    this.flushed()
    if (this.phase === "open") return
    this.phase = "open"
    // A write outside a flush still gets the flush that commits it.
    Kernel.wake(this.tree)
    // Marked first, so a hook registered from a `before` waits for the next pair.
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
