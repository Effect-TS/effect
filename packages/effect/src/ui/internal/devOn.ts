import * as Context from "../../Context.ts"
import type * as View from "../View.ts"
import type { Instance, Rec, Tree } from "./kernel.ts"
import { checkChildPaths, checkContentPaths, checkFallbackPaths, type ChildPaths } from "./paths.ts"
import * as queryCore from "./queryCore.ts"

export const dev: boolean = true

export const checkKeys = (
  path: string,
  views: ReadonlyArray<View.Node<any, any>>
): void => {
  let seen: Set<string> | undefined
  for (let index = 0; index < views.length; index++) {
    const view = views[index]!
    if (view._tag !== "Element" || view.elementKey === undefined) continue
    const key = view.tag + "[" + view.elementKey + "]"
    if ((seen ??= new Set()).has(key)) {
      throw new Error(path + ": two siblings share the key " + key)
    }
    seen.add(key)
  }
}

export const checkPaths = (
  inst: Instance,
  tree: View.Node<any, any>
): Instance | undefined => {
  const placed = checkChildPaths(inst.path, tree).placed
  if (placed === undefined) placedBy.delete(inst)
  else placedBy.set(inst, placed)
  const at = inst.at
  if (at === undefined || (at.v as View.Child<any, any>).view === undefined) {
    return undefined
  }
  const author = inst.parent!
  if (authors.has(author)) return undefined
  authors.add(author)
  return author
}

const placedBy = new WeakMap<Instance, ReadonlySet<string>>()
const authors = new Set<Instance>()

export const checkPlaced = (author: Instance): void => {
  authors.delete(author)
  if (author.closed || author.rendered === undefined) return
  const taken = new Set(placedBy.get(author))
  const visit = (rec: Rec): void => {
    const view = rec.v
    if (view._tag === "Child") {
      if (rec.kids !== undefined || view.view === undefined) return
      const inst = rec.inst
      for (const name of placedBy.get(inst) ?? []) {
        if (taken.has(name)) {
          throw new Error(
            author.path + " places its slot " + name +
              " twice, in the view it gives " + inst.path
          )
        }
        taken.add(name)
      }
      if (inst.rendered !== undefined) visit(inst.rendered)
    } else if (view._tag === "Element" && rec.kids !== undefined) {
      for (const kid of rec.kids) visit(kid)
    }
  }
  visit(author.rendered)
}

export const checkContent = (
  path: string,
  views: ReadonlyArray<View.Node<any, any>>
): void => {
  if (views.length > 1) checkKeys(path, views)
  checkContentPaths(path, views)
}

export const checkShown = (
  path: string,
  recs: ReadonlyArray<Rec>,
  content?: boolean
): void => {
  const paths = checkContentPaths(path, recs.map((rec) => rec.v))
  for (let index = 0; index < recs.length; index++) {
    shownIn(paths, recs[index]!, content === true)
  }
}

const shownIn = (paths: ChildPaths, rec: Rec, content: boolean): void => {
  const view = rec.v
  const kids = rec.kids
  if (kids === undefined || view._tag === "Outlet") return
  if (view._tag === "Child") {
    if (content && view.alive !== undefined) return
    checkFallbackPaths(paths, view, kids[0]!.v)
    shownIn(paths, kids[0]!, content)
  } else {for (let index = 0; index < kids.length; index++) {
      shownIn(paths, kids[index]!, content)
    }}
}

export const checkLayers = (
  inst: Instance,
  layers: ReadonlyArray<
    Pick<View.Element<any, any>, "eventOptions"> & {
      readonly owner?: View.Owner
    }
  >
): void => {
  const set = new Set<string>()
  for (const layer of layers) {
    const owner = layer.owner as Instance | undefined
    if (owner?.closed) {
      throw new Error(
        inst.path + ": a part of " + owner.path +
          " was applied outside its view"
      )
    }
    for (const event in layer.eventOptions) {
      const option = layer.eventOptions[event] as Readonly<
        Record<string, unknown>
      >
      for (const key in option) {
        if (key === "preventDefault" || option[key] === undefined) continue
        if (set.has(event + " " + key)) {
          throw new Error(
            inst.path + ": two owners set the " + key + " option of " + event +
              " on one element"
          )
        }
        set.add(event + " " + key)
      }
    }
  }
}

export const checkFallback = (
  path: string,
  view: View.Child<any, any>
): void => {
  if (view.fallback === undefined) {
    throw new Error(
      path + ": " + (view.component as { readonly key: string }).key +
        " isn't available, because a Layer above it is still building or failed. Pass `fallback`."
    )
  }
}

export const checkDeclarer = (inst: Instance, view: View.Outlet): void => {
  if (inst.parent === undefined) {
    throw new Error(
      inst.path + " places the slot " + view.name + ", and is a root"
    )
  }
}

/** What `Command.InterruptedByRemount` holds. */
export interface Remount {
  readonly message: string
  readonly path: string
  readonly remountedAt: string
  readonly commands: ReadonlyArray<{ readonly path: string; readonly command: string }>
}

// Set by `Command.ts`, which this module can't import. Runs are only made
// there, so it is set before any instance holds one.
let interruptedByRemount: ((remount: Remount) => unknown) | undefined

export const setInterruptedByRemount = (make: (remount: Remount) => unknown): void => {
  interruptedByRemount = make
}

interface Flush {
  /** Instances that closed holding runs, with the runs' Command names. */
  readonly lost: Array<{ readonly inst: Instance; readonly commands: ReadonlyArray<string> }>
  readonly mounted: Array<Instance>
  /** Inside `Kernel.clear`, whose closes are intended. */
  clearing: number
}

const flushes = new WeakMap<Tree, Flush>()

const flushOf = (tree: Tree): Flush => {
  let flush = flushes.get(tree)
  if (flush === undefined) {
    flushes.set(tree, flush = { lost: [], mounted: [], clearing: 0 })
  }
  return flush
}

export const noteClearing = (tree: Tree, by: 1 | -1): void => {
  flushOf(tree).clearing += by
}

export const noteClosing = (inst: Instance): void => {
  const runs = inst.runs?.pending()
  if (runs === undefined) return
  const commands: Array<string> = []
  for (const run of runs) if (run.status !== "stopping") commands.push(run.name)
  const flush = flushOf(inst.tree)
  if (commands.length > 0 && flush.clearing === 0) flush.lost.push({ inst, commands })
}

export const noteMounted = (inst: Instance): void => {
  flushOf(inst.tree).mounted.push(inst)
}

/**
 * Reports each instance that closed in this flush holding runs, when its author
 * mounted the same component and key again in it: the identity `h.keepAlive`
 * keeps. Runs closed with a descendant are reported at the topmost closed one.
 */
export const checkRemounts = (tree: Tree): void => {
  const flush = flushes.get(tree)
  if (flush === undefined) return
  flushes.delete(tree)
  if (flush.lost.length === 0) return
  const byTop = new Map<Instance, Array<Remount["commands"][number]>>()
  for (const { commands, inst } of flush.lost) {
    let top = inst
    while (top.parent !== undefined && top.parent.closed) top = top.parent
    if (top.parent === undefined) continue
    let lost = byTop.get(top)
    if (lost === undefined) byTop.set(top, lost = [])
    for (const command of commands) lost.push({ path: inst.path, command })
  }
  for (const [top, commands] of byTop) {
    const view = top.at!.v as View.Child<any, any>
    if (view.alive !== undefined) continue
    const next = flush.mounted.find((inst) => {
      if (inst.closed || inst.parent !== top.parent) return false
      const other = inst.at!.v as View.Child<any, any>
      return other.component === view.component && other.key === view.key
    })
    if (next === undefined) continue
    const names = commands.map(({ command, path }) => path === top.path ? command : command + " (" + path + ")")
    queryCore.report(
      tree.context ?? Context.empty(),
      interruptedByRemount!({
        path: top.path,
        remountedAt: next.path,
        commands,
        message: "[effect/ui] " + top.path + " unmounted and mounted again in the same flush, as a new instance" +
          (next.path === top.path ? "" : " at " + next.path) +
          ". Its Model was reset, and these Commands were stopped: " + names.join(", ") +
          ". To keep the instance, write it inside h.keepAlive and call it with s, or issue the Commands from a" +
          " component that stays mounted. If these are two different children, give each its own key."
      })
    )
  }
}
