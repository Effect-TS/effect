/**
 * `Router.prefetch` on the runtime: an instance's declaration, the walk of the pages it names and
 * the check after the navigation settles. Only the Router imports it, and gives it to the runtime through
 * its hooks, so an app without a Router doesn't ship it.
 *
 * @internal
 */
import * as Context from "../../Context.ts"
import * as Deferred from "../../Deferred.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Option from "../../Option.ts"
import type * as Component from "../Component.ts"
import * as Feature from "../Feature.ts"
import type * as Router from "../Router.ts"
import * as View from "../View.ts"
import { propsEqual } from "./equal.ts"
import * as lazy from "./lazy.ts"
import type * as componentQueries from "./queries.ts"
import * as queryCore from "./queryCore.ts"
import type * as services from "./services.ts"
import { keyOf, record as sharedRecord } from "./shared.ts"

/**
 * An instance, as a declaration, its walk and its check see it.
 *
 * @internal
 */
export interface Instance {
  readonly path: string
  readonly closed: boolean
  readonly failure: unknown
  /** Its services. `ctx` is `undefined` while its own Layer builds, or once it has failed. */
  readonly env: { readonly ctx: Context.Context<any> | undefined }
  readonly component: Component.Any
  readonly children: Iterable<Instance>
  /** Its number among the instances the runtime has made. */
  readonly born: number
  /** Current value of an owner in the tree at or above this instance. */
  readonly shared: (key: Component.SharedKey.Any) => { readonly value: unknown } | undefined
  /** The entry keys it watched, while the runtime records them. */
  readonly watched: ReadonlySet<string> | undefined
}

/**
 * What the runtime gives a declaration.
 *
 * @internal
 */
export interface Runtime {
  readonly handle: services.RootHandle
  readonly now: () => number
  readonly report: (
    problem: { readonly _tag: string; readonly message: string }
  ) => void
  readonly cache: (ctx: Context.Context<any>) => queryCore.Cache
  /** The key `watched` holds for an entry. */
  readonly entryKey: (query: string, argsKey: string) => string
  readonly root: () => Instance | undefined
  /** How many instances have been made and how many Layer builds have begun. */
  readonly since: () => Since
  /** The count of the last Layer build that failed. */
  readonly lastFailedBuild: () => number
  /** Records the watches of the instances made from now until the returned function is called. */
  readonly record: () => () => void
  /** The instances whose watches are recorded. */
  readonly recorded: Iterable<Instance>
}

interface Since {
  readonly born: number
  readonly build: number
}

/**
 * The Router's problem classes, which it passes in: this module can't import them.
 *
 * @internal
 */
export interface Problems {
  readonly PrefetchThrew: typeof Router.PrefetchThrew
  readonly PrefetchQueryNotProvided: typeof Router.PrefetchQueryNotProvided
  readonly PrefetchPageNotMounted: typeof Router.PrefetchPageNotMounted
  readonly PrefetchEntryNotWatched: typeof Router.PrefetchEntryNotWatched
}

/** An intent is dropped when the declaration ran for the same printed route within this time. */
const intentGuardMillis = 30_000

/**
 * Registers an instance's declaration with the Router. `declared` holds the latest `subscriptions`
 * run's map. The returned function unregisters it.
 *
 * @internal
 */
export const declare = (
  register: (declarer: services.Declarer) => () => void,
  problems: Problems,
  runtime: Runtime,
  inst: Instance,
  declared: { readonly declaration: services.Prefetch }
): () => void => {
  // The printed routes the declaration ran for, and when.
  const ran = new Map<string, number>()
  // Removing the declarer releases waiters without cancelling fetches or module loads.
  const released = Deferred.makeUnsafe<void>()
  const live = () => !Deferred.isDoneUnsafe(released) && !inst.closed && inst.failure === undefined
  // Pending module loads and the query waits their walks collect.
  const pending: Array<{
    readonly target: Target
    readonly walk: Walk
    readonly walked: Promise<Effect.Effect<void>>
  }> = []
  const later: Later = (target, navigation) => {
    const same = pending.find(({ target: at }) =>
      at.component === target.component && at.page === target.page && at.provided === target.provided &&
      propsEqual(at.props, target.props)
    )
    if (same !== undefined) {
      // A late parent from a dropped navigation must not take over the current child's walk.
      if (navigation?.releases !== undefined) same.walk.navigation = navigation
      return same.walked
    }
    const component = target.component as Component.Lazy.Any
    const walk: Walk = { waits: [], navigation }
    const at = {
      target,
      walk,
      walked: component.preload().then(() => {
        pending.splice(pending.indexOf(at), 1)
        // The declarer's context may have changed while the module loaded.
        const envCtx = inst.env.ctx
        if (lazy.componentOf(component) === undefined || envCtx === undefined || !live()) return Effect.void
        walkPage(problems, runtime, inst, envCtx, later, target, walk)
        return Effect.all(walk.waits, { discard: true })
      })
    }
    pending.push(at)
    return at.walked
  }
  /** Runs the declaration and returns a wait for completion or removal. */
  const walk = (
    route: { readonly _tag: string },
    navigation: services.PrefetchNavigation | undefined,
    checkPages: boolean
  ) => {
    const waits: Array<Effect.Effect<void>> = []
    const check = runDeclaration(problems, runtime, inst, declared.declaration, route, checkPages, later, {
      waits,
      navigation
    })
    const wait = waits.length === 0
      ? Effect.void
      : Effect.raceFirst(Effect.all(waits, { discard: true }), Deferred.await(released))
    return { check, wait }
  }
  const unregister = register({
    root: runtime.handle,
    routes: () => declared.declaration.routes,
    run: (route, navigation) => {
      if (!live()) return undefined
      const now = runtime.now()
      for (const [key, at] of ran) {
        if (now - at >= intentGuardMillis) ran.delete(key)
      }
      const printed = declared.declaration.routes.print(route)
      if (navigation === undefined && ran.has(printed)) return undefined
      ran.set(printed, now)
      if (navigation === undefined) {
        runDeclaration(problems, runtime, inst, declared.declaration, route, false, later, undefined)
        return undefined
      }
      const { check, wait } = walk(route, navigation, true)
      return check && { ...check, wait }
    },
    await: (route, navigation) => live() ? walk(route, navigation, false).wait : Effect.void
  })
  return () => {
    Deferred.doneUnsafe(released, Exit.void)
    unregister()
  }
}

/**
 * A page or lazy child. `page` and `provided` preserve the child's enclosing page name
 * and whether it is below a `Component.provide`.
 */
interface Target {
  readonly component: unknown
  readonly props: unknown
  readonly page?: string | undefined
  readonly provided?: boolean | undefined
}

interface Walk {
  readonly waits: Array<Effect.Effect<void>>
  navigation: services.PrefetchNavigation | undefined
}

/** Loads a target's module, walks it, and returns an Effect that waits for its queries. */
type Later = (target: Target, navigation: services.PrefetchNavigation | undefined) => Promise<Effect.Effect<void>>

interface WalkedPage {
  readonly name: string
  /** The entries the walk prefetched, by entry key. */
  readonly entries: Map<
    string,
    { readonly query: string; readonly logKey: string }
  >
}

/**
 * Runs a declaration for a route in the declarer's context: every page is walked and its queries
 * prefetched. Returns a navigation check and collects query and lazy walk completion in `walk`.
 */
const runDeclaration = (
  problems: Problems,
  runtime: Runtime,
  inst: Instance,
  declaration: services.Prefetch,
  route: { readonly _tag: string },
  checkPages: boolean,
  later: Later,
  walk: Walk | undefined
): Omit<services.PrefetchCheck, "wait"> | undefined => {
  // A declarer whose own Layer is still building, or failed, sees none of its queries yet.
  const envCtx = inst.env.ctx
  if (envCtx === undefined) return undefined
  const handler = declaration.map[route._tag]
  if (handler === undefined) return undefined
  let pages: ReadonlyArray<services.Page>
  try {
    pages = handler(route)
  } catch (error) {
    runtime.report(
      prefetchThrew(problems, inst, `Router.prefetch ${route._tag}`, error)
    )
    return undefined
  }
  if (!checkPages) {
    for (const page of pages) walkPage(problems, runtime, inst, envCtx, later, page, walk)
    return undefined
  }
  const since = runtime.since()
  // A lazy page that hasn't loaded has no name to check it by: it is left out.
  const walked: Array<WalkedPage> = []
  for (const page of pages) {
    const done = walkPage(problems, runtime, inst, envCtx, later, page, walk)
    if (done !== undefined) walked.push(done)
  }
  // Records the watches of the instances created from here until the check ends.
  const end = runtime.record()
  return {
    settled: () => {
      try {
        checkPrefetch(problems, runtime, inst, walked, since)
      } finally {
        end()
      }
    },
    dropped: end
  }
}

const prefetchThrew = (
  problems: Problems,
  inst: Instance,
  page: string,
  error: unknown
) =>
  new problems.PrefetchThrew({
    message: `${inst.path}: ${page} threw while Router.prefetch walked it, so the rest of its walk was skipped`,
    path: inst.path,
    page,
    error
  })

/**
 * Walks one page with no instance: `init` with its props, its Commands discarded, then what its
 * queries would watch first, then its initial view, recursing into component children. A throw stops
 * the page's walk without affecting the declarer. Returns `undefined` when the walk is deferred
 * until a lazy component loads.
 */
const walkPage = (
  problems: Problems,
  runtime: Runtime,
  inst: Instance,
  envCtx: Context.Context<any>,
  later: Later,
  target: Target,
  walk: Walk | undefined
): WalkedPage | undefined => {
  const defer = (target: Target) => {
    const walked = later(target, walk?.navigation)
    walk?.waits.push(Effect.flatten(Effect.promise(() => walked)))
  }
  const component = lazy.componentOf(target.component)
  if (component === undefined) {
    defer(target)
    return undefined
  }
  const name = target.page ?? component.definition.name
  const walked: WalkedPage = { name, entries: new Map() }
  const visit = (
    component: Component.Any,
    props: unknown,
    provided: boolean
  ) => {
    // Behind a `provide`, a query the declarer can't see may be given below it: the skip is silent.
    const behind = provided || component.layer !== undefined
    const model = component.init(props).model
    let skipped = false
    const found = new Map<Component.SharedKey.Any, { readonly value: unknown } | undefined>()
    // The walk doesn't run headless component closures, so it can't create shared owners in the page.
    const shared: Component.SharedLookup = (owner, optional) => {
      if (skipped) return undefined
      const key = keyOf(owner)
      const peek = key["~peek"]
      if (!found.has(key)) {
        found.set(key, peek === undefined ? inst.shared(key) : peek(envCtx, component.definition, model, props))
      }
      const at = found.get(key)
      if (at !== undefined) return at.value
      if (optional === true) return undefined
      if (peek === undefined) {
        throw new Error(`${key.name} isn't above ${inst.path}, so its shared state can't be read`)
      }
      if (!behind) {
        throw new Error(`${inst.path} reads ${key.name}, and no AtomRegistry is provided above it`)
      }
      skipped = true
      return undefined
    }
    const reads = sharedRecord(component, shared)
    if (skipped) return
    const bound = queryCore.boundOf(component)
    if (bound !== undefined) {
      const context = bound.context(model, props, undefined, reads)
      for (const field of bound.entries) {
        const current = context.argsOf(field.name)
        const entries: ReadonlyArray<componentQueries.Keyed> = current.entries ??
          (current.argsKey === undefined
            ? []
            : [{ args: current.args, argsKey: current.argsKey }])
        if (entries.length === 0) continue
        const def = queryCore.loaded!.defOf(field.query)
        const fetcher = Context.getOption(envCtx, field.query as any)
        if (Option.isNone(fetcher)) {
          if (!behind) {
            runtime.report(
              new problems.PrefetchQueryNotProvided({
                message: `${inst.path}: Router.prefetch skipped the query ${
                  JSON.stringify(def.name)
                } of ${component.definition.name}, because the declaring component can't see it. Provide it at the declarer.`,
                path: inst.path,
                page: walked.name,
                query: def.name
              })
            )
          }
          continue
        }
        const cache = runtime.cache(envCtx)
        for (const entry of entries) {
          const wait = cache.prefetch(
            def,
            entry.args,
            fetcher.value as (args: any) => Effect.Effect<any, any>,
            walk === undefined ? "intent" : "walk",
            walk?.navigation
          )
          if (wait !== undefined) walk?.waits.push(wait)
          walked.entries.set(runtime.entryKey(def.name, entry.argsKey), {
            query: def.name,
            logKey: def.logKey(entry.args, entry.argsKey)
          })
        }
      }
    }
    const visitNode = (node: View.Node<any, any>): void => {
      switch (node._tag) {
        case "Text":
        case "Outlet":
          return
        case "Element":
          for (const child of node.children) visitNode(child)
          return
        case "Child":
          // What the parent passed for the child's slots is the parent's, whether the child places it.
          for (const child of View.slotNodes(node)) visitNode(child)
          // A feature has no implementation until its Layer is built.
          if (Feature.isService(node.component)) return
          // A headless child's view is a closure over its parts, which this walk doesn't run.
          if (node.view !== undefined) return
          const resolved = lazy.componentOf(node.component)
          if (resolved !== undefined) return visit(resolved, node.props, behind)
          // Keep deferred entries out of the navigation check; the child may not mount before it runs.
          return defer({ component: node.component, props: node.props, page: name, provided: behind })
      }
    }
    visitNode(
      component.view(model, props, undefined, undefined, undefined, shared)
    )
  }
  try {
    visit(component, target.props, target.provided === true)
  } catch (error) {
    runtime.report(prefetchThrew(problems, inst, name, error))
  }
  return walked
}

/**
 * Checks prefetch declarations after navigation settles, matching pages by component name.
 * Reports unmounted pages and checks new instances against their recorded watches; older
 * instances are skipped. Skips the entire check if a Layer build begun since navigation failed.
 *
 * Walks the tree only for pages with no new instance, at most once per check.
 */
const checkPrefetch = (
  problems: Problems,
  runtime: Runtime,
  inst: Instance,
  pages: ReadonlyArray<WalkedPage>,
  since: Since
) => {
  const root = runtime.root()
  if (root === undefined || runtime.lastFailedBuild() > since.build) return
  const fresh = new Map<string, Array<Instance>>()
  for (const at of runtime.recorded) {
    if (at.closed || at.born <= since.born) continue
    const found = fresh.get(at.component.definition.name)
    if (found === undefined) fresh.set(at.component.definition.name, [at])
    else found.push(at)
  }
  let mounted: Set<string> | undefined
  const mountedNames = () => {
    if (mounted !== undefined) return mounted
    const names = new Set<string>()
    const collect = (at: Instance) => {
      if (at.closed) return
      names.add(at.component.definition.name)
      for (const child of at.children) collect(child)
    }
    collect(root)
    return mounted = names
  }
  for (const page of pages) {
    const found = fresh.get(page.name)
    if (found === undefined) {
      // Older than the navigation, it is skipped. None at all is reported.
      if (mountedNames().has(page.name)) continue
      runtime.report(
        new problems.PrefetchPageNotMounted({
          message: `${inst.path}: Router.prefetch declared the page ${page.name}, and none was mounted`,
          path: inst.path,
          page: page.name
        })
      )
      continue
    }
    // Every instance below a fresh one is fresh too, so its watches were recorded.
    const watched = new Set<string>()
    const gather = (at: Instance) => {
      if (at.watched !== undefined) {
        for (const key of at.watched) watched.add(key)
      }
      for (const child of at.children) gather(child)
    }
    for (const at of found) gather(at)
    for (const [key, entry] of page.entries) {
      if (watched.has(key)) continue
      runtime.report(
        new problems.PrefetchEntryNotWatched({
          message:
            `${inst.path}: Router.prefetch fetched ${entry.logKey} for ${page.name}, and the page never watched it`,
          path: inst.path,
          page: page.name,
          query: entry.query,
          logKey: entry.logKey
        })
      )
    }
  }
}
