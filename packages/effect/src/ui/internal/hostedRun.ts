/**
 * The providers a component hosts with `Component.withProviders`: each starts with the host, before the host binds its
 * own reads, runs the ordinary update loop at a path beside the host's children, and is drawn nowhere. Reached only
 * from `Component.withProviders`, so an app that hosts no provider doesn't bundle it.
 *
 * @internal
 */
import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import type * as Component from "../Component.ts"
import * as childView from "./child.ts"
import * as Kernel from "./kernel.ts"
import { hostedPath } from "./paths.ts"
import * as services from "./services.ts"
import * as sharedRun from "./sharedRun.ts"
import { decodeAt, type Decoded, type Hosted } from "./stateCodec.ts"

type Inst = Kernel.Instance

// `withProviders` sets its hooks as the host's own, over the prototype's, which they run after them.
interface Host extends Kernel.Runnable {
  readonly hosts: NonNullable<Kernel.Runnable["hosts"]>
}

// Marks a provider's record as a bound child no view places.
const hosting = {}

// A provider's failure is its host's, reported once, as the host's.
const handled = { fallback: () => "" }

const failed = {}

// The props a provider takes now. A props function that throws fails the host.
const propsOf = (host: Inst, props: Kernel.HostedProps): unknown => {
  try {
    return props(host.props, host.model)
  } catch (error) {
    Kernel.fail(host, "update", Cause.die(error))
    return failed
  }
}

const start = (host: Inst, hosts: Host["hosts"]): void => {
  const hosted: Array<Inst> = host.hosted = []
  for (const [provider, props] of hosts) {
    let options: unknown = handled
    if (props !== undefined) {
      const given = propsOf(host, props)
      if (given === failed) return
      options = { fallback: handled.fallback, props: given }
    }
    const child = Kernel.bindChild(
      host,
      new Kernel.Rec(childView.make(provider as never, options as never, hosting), undefined, undefined, host),
      provider,
      host.env,
      hostedPath(host.path, provider.definition.name)
    )
    child.scope = host.path
    // Its readers are the host's to replace, so a provider that fails takes the host with it.
    if (child.closed) return fail(host, child)
    hosted.push(child)
    ;(child.closers ??= []).push(() => fail(host, child))
    if (host.closed) return
  }
}

const fail = (host: Inst, provider: Inst): void => {
  if (provider.failure !== undefined) Kernel.fail(host, "shares", provider.failure)
}

const end = (host: Inst): void => {
  const hosted = host.hosted
  host.hosted = undefined
  if (hosted !== undefined) { for (let index = hosted.length - 1; index >= 0; index--) Kernel.close(hosted[index]!) }
}

/**
 * A host's `~first`: starts its providers, then runs the prototype's `~first`, which binds its reads.
 *
 * @internal
 */
export const first = function(this: Host, host: Inst): void {
  const hosts = this.hosts
  start(host, hosts)
  if (host.closed) return end(host)
  ;(host.closers ??= []).push(() => end(host)) // A keyed provide swapped the host's services: its providers start again on the new ones, as its children do.
  ;(host.swaps ??= []).push(() => {
    end(host)
    start(host, hosts)
    if (host.reading !== undefined) sharedRun.rebind(host)
  })
  Object.getPrototypeOf(this)["~first"].call(this, host)
}

/**
 * A host's `~sync` when it gives a provider props: after its `init`, each update and each change of its own props,
 * the providers take the props its props and Model give them now, then the prototype's `~sync` runs. Behind a
 * keyed `Component.provide` the props wait for its Layer: a new key starts the providers again with them.
 *
 * @internal
 */
export const sync: NonNullable<Kernel.Runnable["~sync"]> = function(this: Host, host, next, seq) {
  const apply = (): void => {
    const hosted = host.hosted
    if (hosted === undefined || host.closed) return
    for (let index = 0; index < hosted.length; index++) {
      const props = this.hosts[index]![1]
      if (props === undefined) continue
      const now = propsOf(host, props)
      if (now === failed) return
      Kernel.applyProps(hosted[index]!, now)
      if (host.closed) return
    }
  }
  if (!host.hold?.(apply)) apply()
  if (!host.closed) Object.getPrototypeOf(this)["~sync"].call(this, host, next, seq)
}

/**
 * A host's `~decode`: decodes what `from` saved of its providers at `path`, so none of them starts from `init` while
 * its state decodes. Hydration adopts every provider; `history` skips one with `restore: false`.
 *
 * @internal
 */
export const decode = function(
  this: Kernel.Runnable,
  path: string,
  from: Readonly<Record<string, any>>,
  history?: boolean
): Effect.Effect<Hosted> | undefined {
  // Read now: a router forgets what it restored while the host's own state decodes.
  const pages: Array<readonly [string, Effect.Effect<Decoded, unknown>]> = []
  for (const [provider] of this.hosts!) {
    const at = hostedPath(path, provider.definition.name)
    if (!(history && (provider as unknown as Component.Any).definition.restore === false) && Object.hasOwn(from, at)) {
      pages.push([at, decodeAt(provider as unknown as Component.Any, from, at)])
    }
  }
  if (pages.length === 0) return undefined
  return Effect.forEach(pages, ([at, page]) => Effect.map(Effect.exit(page), (exit) => [at, exit] as const))
}

/**
 * A root host's `~restore`: decodes what history saved of its providers, then mounts it.
 *
 * @internal
 */
export const restore = function<A, E, R>(
  this: Kernel.Runnable,
  path: string,
  go: (decoded: undefined, hosted?: Hosted) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> {
  return Effect.contextWith((ctx: Context.Context<never>) => {
    const from = Context.getOrUndefined(ctx, services.RootHooks)?.entry()
    const hosted = from && decode.call(this, path, from, true)
    return hosted === undefined ? go(undefined) : Effect.flatMap(hosted, (hosted) => go(undefined, hosted))
  })
}
