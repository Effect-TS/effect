import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Option from "../../Option.ts"
import type * as Renderer from "../Renderer.ts"
import { inlined } from "./fork.ts"
import * as Kernel from "./kernel.ts"

/** @internal */
export const afterCommit = (tree: Kernel.Tree, f: () => void): void => {
  if (tree.scheduled) (tree.committed ??= []).push(f)
  else f()
}

/** @internal */
export const awaitCommit = (tree: Kernel.Tree): Effect.Effect<void> =>
  // Inlined, so the work that waited runs with the commit, before the next paint.
  Effect.callback((resume) => afterCommit(tree, () => inlined(() => resume(Effect.void))))

/**
 * Waits for the host commit of the current fiber's tree, if one is pending.
 *
 * @internal
 */
export const afterHostCommit: Effect.Effect<void> = Effect.contextWith((context) => {
  const tree = Context.get(context, Kernel.CurrentTree)
  return tree === undefined ? Effect.void : awaitCommit(tree)
})

const find = (rec: Kernel.Rec, key: string, inst: Kernel.Instance): unknown => {
  const view = rec.v
  if (view._tag === "Element") {
    if (rec.inst === inst && view.refKey === key) return rec.node
    const owned = view.owned
    if (owned !== undefined) {
      for (let index = 0; index < owned.length; index++) {
        const layer = owned[index]!
        if (layer.owner === inst && layer.refKey === key) return rec.node
      }
    }
  } else if (view._tag === "Child" && rec.kids === undefined) {
    if (view.view !== undefined) {
      const rendered = rec.inst.rendered
      return rendered === undefined ? undefined : find(rendered, key, inst)
    }
    const placed = rec.inst.placed
    if (placed === undefined) return undefined
    for (const entry of placed.values()) {
      const found = findIn(entry.rec.kids, key, inst)
      if (found !== undefined) return found
    }
    return undefined
  }
  return findIn(rec.kids, key, inst)
}

const findIn = (
  kids: ReadonlyArray<Kernel.Rec> | undefined,
  key: string,
  inst: Kernel.Instance
): unknown => {
  if (kids === undefined) return undefined
  for (let index = 0; index < kids.length; index++) {
    const found = find(kids[index]!, key, inst)
    if (found !== undefined) return found
  }
  return undefined
}

/** @internal */
export const refsOf = (inst: Kernel.Instance): Renderer.Refs => ({
  lookup: <Node>(ref: Renderer.Ref<Node>) =>
    Effect.callback<Option.Option<Node>>((resume) =>
      afterCommit(inst.tree, () => {
        const rendered = inst.closed ? undefined : inst.rendered
        resume(Effect.succeed(Option.fromUndefinedOr(
          (rendered === undefined
            ? undefined
            : find(rendered, ref.key, inst)) as Node | undefined
        )))
      })
    )
})
