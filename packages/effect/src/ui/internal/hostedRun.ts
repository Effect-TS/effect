/**
 * The providers a component hosts with `Component.withProviders`, its stores: each starts with the host, before the host binds its own reads, runs the
 * ordinary update loop at a path beside the host's children, and is drawn nowhere. Reached only from
 * `Component.withProviders`, so an app that hosts no store doesn't bundle it.
 *
 * @internal
 */
import * as childView from "./child.ts"
import * as Kernel from "./kernel.ts"
import { hostedSegment } from "./paths.ts"

type Inst = Kernel.Instance

// Marks a store's record as a bound child no view places: it follows its reads without a view, and
// starting again in one flush is its host's doing.
const hosting = {}

// A store's failure is its host's, reported once, as the host's.
const handled = { fallback: () => "" }

const start = (host: Inst, stores: ReadonlyArray<Kernel.Runnable>): void => {
  const hosted: Array<Inst> = host.hosted = []
  for (const store of stores) {
    const child = Kernel.bindChild(
      host,
      new Kernel.Rec(childView.make(store as never, handled as never, hosting), undefined, undefined, host),
      store,
      host.env,
      host.path + "/" + hostedSegment(store.definition.name)
    )
    // Its readers are the host's to replace, so a store that fails takes the host with it.
    if (child.closed) return fail(host, child)
    hosted.push(child)
    ;(child.closers ??= []).push(() => fail(host, child))
    if (host.closed) return
  }
}

const fail = (host: Inst, store: Inst): void => {
  if (store.failure !== undefined) Kernel.fail(host, "shares", store.failure)
}

const end = (host: Inst): void => {
  const hosted = host.hosted
  host.hosted = undefined
  if (hosted !== undefined) { for (let index = hosted.length - 1; index >= 0; index--) Kernel.close(hosted[index]!) }
}

/** @internal */
export const first = (host: Inst, stores: ReadonlyArray<Kernel.Runnable>): void => {
  start(host, stores)
  if (host.closed) return end(host)
  ;(host.closers ??= []).push(() => end(host)) // A keyed provide swapped the host's services: its stores start again on the new ones, as its children do.
  ;(host.swaps ??= []).push(() => {
    end(host)
    start(host, stores)
  })
}
