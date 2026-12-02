/**
 * Children a component binds with `children`: each starts with its parent,
 * follows the parent's Model, and is drawn only where the parent's view
 * places it. Reached only from `Component.child` and `Component.childMany`,
 * so an app that binds no child doesn't bundle it.
 *
 * @internal
 */
import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import { TypeId as FeatureId } from "../Feature.ts"
import * as View from "../View.ts"
import * as childView from "./child.ts"
import * as Kernel from "./kernel.ts"
import * as lazy from "./lazy.ts"
import { segmentOf } from "./paths.ts"

type Inst = Kernel.Instance
type Rec = Kernel.Rec

interface Entry extends Kernel.BoundEntry {
  inst: Inst | undefined
  placed: Rec | undefined
  /** Whether it waits for its module or its Layer. */
  waiting: boolean
  /** Whether it waits for its module or its state, so a placement can keep the server's nodes. */
  holds: boolean
  /** Whether it loaded its module once: a failed load is shown until the child is bound again. */
  loaded: boolean
  /** Stops following its lazy module, which can load in another placement after it failed here. */
  unwatch: (() => void) | undefined
}

interface State extends Kernel.Bound {
  readonly entries: Map<string, Entry>
  syncing: boolean
  again: boolean
  /** Unplaced in this flush, so their nodes go when it ends, unless placed again. */
  readonly leaving: Array<Entry>
  /** Left by a placement that moved, which must be gone when the flush ends. */
  readonly vacated: Array<Rec>
  due: boolean
}

interface Options extends childView.Options {
  readonly keys?: Iterable<string>
}

const blankView = View.text("")

const named = (view: View.Child<any, any>): string => segmentOf(view.component, view.key)

const placed = (view: View.Child<any, any>, options: childView.Options | undefined): View.Child<any, any> =>
  options === undefined ? view : { ...view, fallback: options.fallback, slots: options.slots }

class One {
  readonly component: any
  readonly options: Options
  made: View.Child<any, any> | undefined
  constructor(component: unknown, options: Options) {
    this.component = component
    this.options = options
  }
  view(): View.Child<any, any> {
    return this.made ??= childView.make(this.component, this.options, placing)
  }
  "~place"(args: ReadonlyArray<any>): View.Child<any, any> {
    return placed(this.view(), args[0])
  }
  "~run"(inst: Inst, record: Kernel.Bindings): void {
    run(inst, record)
  }
}

class Many {
  readonly component: any
  readonly options: Options
  readonly made = new Map<string, View.Child<any, any>>()
  bound: ReadonlySet<string> | undefined
  /** The keys it binds, read once, as `keys` can be an iterator. */
  keys(): ReadonlySet<string> {
    return this.bound ??= new Set(this.options.keys)
  }
  constructor(component: unknown, options: Options) {
    this.component = component
    this.options = options
  }
  view(key: string): View.Child<any, any> {
    let view = this.made.get(key)
    if (view === undefined) {
      const { onEmit, onFailure, props } = this.options as any
      view = childView.make(this.component, {
        key,
        props: props?.(key),
        onEmit: onEmit === undefined
          ? undefined
          : typeof onEmit === "function"
          ? (event: any) => onEmit(event, key)
          : (event: any) => onEmit[event._tag](event, key),
        onFailure: onFailure && ((failure) => onFailure(failure, key))
      }, placing)
      this.made.set(key, view)
    }
    return view
  }
  "~place"(args: ReadonlyArray<any>): View.Child<any, any> | null {
    return this.keys().has(args[0]) ? placed(this.view(args[0]), args[1]) : null
  }
  "~run"(inst: Inst, record: Kernel.Bindings): void {
    run(inst, record)
  }
}

/** @internal */
export const child = (component: unknown, options: object): unknown => new One(component, options)

/** @internal */
export const childMany = (component: unknown, options: object): unknown => new Many(component, options)

const stateOf = (inst: Inst): State => {
  let state = inst.bound as State | undefined
  if (state === undefined) {
    const made: State = state = {
      run,
      record: {},
      entries: new Map(),
      syncing: false,
      again: false,
      leaving: [],
      vacated: [],
      due: false
    }
    inst.bound = made
    ;(inst.closers ??= []).push(() => {
      for (const entry of made.entries.values()) {
        end(entry)
      }
    })
  }
  return state
}

const run = (inst: Inst, record: Kernel.Bindings): void => {
  const state = stateOf(inst)
  state.record = record
  // A child that emits while it starts syncs the parent again.
  if (state.syncing) {
    state.again = true
    return
  }
  state.syncing = true
  try {
    do {
      state.again = false
      diff(inst, state)
    } while (state.again && !inst.closed)
  } catch (error) {
    Kernel.fail(inst, "update", Cause.die(error))
  } finally {
    state.syncing = false
  }
}

/**
 * Calls `f` with each child `record` binds.
 *
 * @internal
 */
export const each = (record: Kernel.Bindings, f: (view: View.Child<any, any>) => void): void => {
  for (const name in record) {
    const binding = record[name]
    if (binding instanceof Many) {
      for (const key of binding.keys()) f(binding.view(key))
    } else if (binding instanceof One) f(binding.view())
  }
}

const diff = (inst: Inst, state: State): void => {
  const seen = new Set<string>()
  each(state.record, (view) => {
    if (!inst.closed) visit(inst, state, seen, view)
  })
  if (inst.closed) return
  for (const [segment, entry] of state.entries) {
    if (seen.has(segment)) continue
    state.entries.delete(segment)
    end(entry)
  }
}

const visit = (inst: Inst, state: State, seen: Set<string>, view: View.Child<any, any>): void => {
  const segment = named(view)
  if (seen.has(segment)) throw new Error(inst.path + " binds " + segment + " twice")
  seen.add(segment)
  let entry = state.entries.get(segment)
  if (entry !== undefined && (entry.home.v as View.Child<any, any>).component !== view.component) {
    state.entries.delete(segment)
    end(entry)
    entry = undefined
  }
  if (entry === undefined) {
    entry = {
      inst: undefined,
      placed: undefined,
      home: new Kernel.Rec(view, undefined, undefined, inst),
      waiting: false,
      holds: false,
      loaded: false,
      unwatch: undefined
    }
    state.entries.set(segment, entry)
    return start(inst, state, entry)
  }
  const home = entry.home
  home.v = view
  const child = entry.inst
  if (child === undefined) return start(inst, state, entry)
  const at = child.at!
  if (at !== home) {
    at.v = { ...at.v as View.Child<any, any>, props: view.props, onEmit: view.onEmit, onFailure: view.onFailure }
  }
  if (Kernel.applyProps(child, view.props) && child.rendered !== undefined) Kernel.markDirty(child)
}

const start = (owner: Inst, state: State, entry: Entry): void => {
  if (entry.waiting) return
  const view = entry.home.v as View.Child<any, any>
  let component = view.component as any
  let env = owner.env
  const tree = owner.tree
  const again = () => {
    entry.waiting = false
    if (owner.closed || state.entries.get(named(view)) !== entry) return
    run(owner, state.record)
    const placed = entry.placed
    // One that waits again, as for its state to decode, keeps its placement as it is.
    if (entry.inst !== undefined || entry.waiting || placed === undefined) return
    // A placement that can't start shows the failure, in place of any server nodes it holds.
    entry.holds = false
    show(owner, placed)
  }
  if (lazy.isLazy(component)) {
    component = lazy.componentOf(component)
    if (component === undefined) {
      if (entry.loaded) return
      entry.waiting = entry.holds = entry.loaded = true
      // Each settle, so a load another placement retries reaches this one too.
      entry.unwatch = lazy.watch(view.component as any, again)
      ;(view.component as any).preload()
      return
    }
  }
  if (FeatureId in component) {
    const ctx = env.ctx
    if (ctx === undefined) {
      if (env.cause !== undefined) return
      entry.waiting = true
      env.waiting.push(again)
      return
    }
    const found = Context.getOrUndefined(ctx, component) as any
    if (found === undefined) {
      throw new Error(owner.path + ": nothing provides " + component.key)
    }
    component = found.component
    env = { ctx: Context.merge(ctx, found.context), cause: undefined, waiting: [] }
  }
  if (tree.defer?.(owner, entry.home, owner.path + "/" + named(view), component, again)) {
    entry.waiting = entry.holds = true
    return
  }
  entry.holds = false
  entry.unwatch?.()
  entry.unwatch = undefined
  entry.inst = Kernel.bindChild(owner, entry.home, component, env)
  if (entry.placed !== undefined) show(owner, entry.placed)
}

// Draws `placed` again, with what its child shows now, and the server's nodes it holds.
const show = (owner: Inst, placed: Rec): void => {
  const tree = owner.tree
  const go = () => Kernel.settle(owner, placed, undefined)
  if (tree.resumePlace === undefined) go()
  else tree.resumePlace(placed, go)
  Kernel.wake(tree)
}

const end = (entry: Entry): void => {
  entry.unwatch?.()
  if (entry.inst !== undefined) Kernel.close(entry.inst)
}

const causeOf = (owner: Inst, view: View.Child<any, any>): Cause.Cause<unknown> | undefined =>
  (view.component as Partial<Kernel.Runnable>)["~cause"]?.() ?? owner.env.cause

// Checked when the flush ends: nodes of a child unplaced in it go, and a placement left behind is a second one.
const due = (owner: Inst, state: State): void => {
  if (state.due) return
  state.due = true
  const tree = owner.tree
  ;(tree.committing ??= []).push(() => {
    state.due = false
    for (const entry of state.leaving.splice(0)) {
      if (entry.placed === undefined && entry.inst!.rendered !== undefined) drop(entry.inst!)
    }
    for (const rec of state.vacated.splice(0)) {
      if (rec.inst === owner && !owner.closed) {
        Kernel.fail(
          owner,
          "view",
          Cause.die(new Error(owner.path + " places " + named(rec.v as View.Child<any, any>) + " twice"))
        )
      }
    }
  })
  Kernel.wake(tree)
}

// Releases a child's nodes and takes them out of the host.
const drop = (child: Inst): void => {
  const rendered = child.rendered!
  const tree = child.tree
  child.rendered = undefined
  if (!child.closed) Kernel.release(child, rendered)
  for (const node of Kernel.nodesOf(rendered, [])) {
    const parent = tree.host.parentOf(node)
    if (parent != null) tree.host.remove(parent, node)
  }
  if (child.closed) return
  tree.log?.(child, { _tag: "Unplaced" })
  tree.drawn?.(child, false)
}

// Leaves a blank where `old` was, as its child is placed elsewhere.
const vacate = (owner: Inst, state: State, old: Rec): void => {
  const host = owner.tree.host
  const blank = Kernel.create(owner, blankView)
  const first = Kernel.nodeOf(old)
  const parent = host.parentOf(first)
  if (parent != null) host.insert(parent, blank.node, first)
  const kids = old.kids
  if (kids !== undefined) {
    if (parent != null) Kernel.unplace(host, parent, old)
    for (let index = kids.length - 1; index >= 0; index--) Kernel.release(owner, kids[index]!)
  }
  if (old.inst !== owner) owner.live++
  old.kids = [blank]
  old.inst = owner
  state.vacated.push(old)
  due(owner, state)
}

const placing: Kernel.Placing = {
  mount(owner, rec, parent) {
    const view = rec.v as View.Child<any, any>
    const state = owner.bound as State | undefined
    const entry = state?.entries.get(named(view))
    if (entry === undefined) {
      rec.inst = owner
      owner.live++
      rec.kids = [Kernel.create(owner, blankView)]
      return Kernel.failLater(owner, new Error(owner.path + " places " + named(view) + ", which it doesn't bind"))
    }
    if (entry.placed !== undefined && entry.placed !== rec) vacate(owner, state!, entry.placed)
    entry.placed = rec
    const child = entry.inst
    if (child === undefined) {
      rec.inst = owner
      owner.live++
      rec.kids = [
        entry.holds && owner.tree.holdPlace?.(owner, rec, owner.path + "/" + named(view))
          ? Kernel.placeholder(owner)
          : Kernel.showFallback(owner, view, causeOf(owner, view), parent)
      ]
      return
    }
    rec.inst = child
    ;(child as { at: Rec }).at = rec
    if (child.closed) {
      rec.kids = [Kernel.stand(child, child.failure!, parent)]
      return
    }
    if (child.rendered !== undefined) {
      // Still drawn: unplaced earlier in this flush, its nodes move here if the host can take them as they are.
      const fits = owner.tree.host.fits
      if (
        fits === undefined || parent === undefined ||
        Kernel.nodesOf(child.rendered, []).every((node) => fits(parent, node))
      ) {
        Kernel.patchChild(owner, rec, view)
        return
      }
      drop(child)
    }
    if (Kernel.paint(child, parent) === undefined) {
      rec.kids = [Kernel.stand(child, child.failure!, parent)]
      return
    }
    const tree = owner.tree
    tree.log?.(child, { _tag: "Placed" })
    tree.drawn?.(child, true)
  },
  patch(inst, old, view) {
    const entry = (inst.bound as State | undefined)?.entries.get(named(view))
    if (entry !== undefined && entry.placed === old) return undefined
    // Left by a placement earlier in this render: placed twice.
    if (old.inst === inst && (inst.bound as State).vacated.includes(old)) {
      old.v = view
      return old
    }
    return Kernel.replace(inst, old, view)
  },
  release(owner, rec) {
    const state = owner.bound as State | undefined
    const entry = state?.entries.get(named(rec.v as View.Child<any, any>))
    if (entry === undefined || entry.placed !== rec) return false
    entry.placed = undefined
    const child = rec.inst
    if (child === owner) return false
    ;(child as { at: Rec }).at = entry.home
    if (rec.kids !== undefined || owner.closed) return false
    // Kept from the caller's removal until the flush ends.
    rec.kids = []
    state!.leaving.push(entry)
    due(owner, state!)
    return true
  }
}
