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
  live: boolean
}

class Flushes implements Kernel.Flushes {
  // Replaced, never mutated, so a pair can keep the hooks it opened with.
  hooks: ReadonlyArray<Hook> = []
  // The hooks of the pair a write opened, until the commit that follows.
  open: ReadonlyArray<Hook> | undefined = undefined
  // The hooks of a committed pair, from `next` on, whose `after` is due.
  due: ReadonlyArray<Hook> | undefined = undefined
  next = 0
  readonly tree: Kernel.Tree
  constructor(tree: Kernel.Tree) {
    this.tree = tree
  }
  writing(): void {
    if (this.open !== undefined) return
    // A write from an `after` or a `committed` callback ends the last pair
    // first, so each hook gets its `after` before its next `before`.
    this.flushed()
    // An `after` that wrote opened the pair already.
    if (this.open !== undefined) return
    const open = this.open = this.hooks
    // A write outside a flush still gets the flush that commits it.
    Kernel.wake(this.tree)
    for (let index = 0; index < open.length; index++) call(open[index]!, "before")
  }
  committing(): void {
    if (this.open === undefined) return
    this.due = this.open
    this.next = 0
    this.open = undefined
  }
  flushed(): void {
    const due = this.due
    if (due === undefined) return
    while (this.due === due && this.next < due.length) call(due[this.next++]!, "after")
    if (this.due === due) this.due = undefined
  }
}

const call = (hook: Hook, phase: "before" | "after"): void => {
  const f = hook[phase]
  if (!hook.live || f === undefined) return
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
      live: true
    }
    flushes.hooks = [...flushes.hooks, hook]
    return Scope.addFinalizer(
      Context.get(context, Scope.Scope),
      Effect.sync(() => {
        hook.live = false
        flushes.hooks = flushes.hooks.filter((each) => each !== hook)
        if (flushes.hooks.length === 0 && tree.flushes === flushes) tree.flushes = undefined
      })
    )
  })
