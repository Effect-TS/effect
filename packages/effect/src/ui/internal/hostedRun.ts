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
import { hostedSegment } from "./paths.ts"
import * as services from "./services.ts"
import * as sharedRun from "./sharedRun.ts"
import { type Decoded, decodePage, type Hosted } from "./stateCodec.ts"

type Inst = Kernel.Instance

// Marks a provider's record as a bound child no view places.
const hosting = {}

// A provider's failure is its host's, reported once, as the host's.
const handled = { fallback: () => "" }

const start = (
  host: Inst,
  providers: ReadonlyArray<Kernel.Runnable>,
  given: ReadonlyArray<Kernel.HostedProps | undefined> | undefined
): void => {
  const hosted: Array<Inst> = host.hosted = []
  for (let index = 0; index < providers.length; index++) {
    const provider = providers[index]!
    const props = given?.[index]
    let options: unknown = handled
    if (props !== undefined) {
      try {
        options = { fallback: handled.fallback, props: props(host.props, host.model) }
      } catch (error) {
        return Kernel.fail(host, "update", Cause.die(error))
      }
    }
    const child = Kernel.bindChild(
      host,
      new Kernel.Rec(childView.make(provider as never, options as never, hosting), undefined, undefined, host),
      provider,
      host.env,
      host.path + "/" + hostedSegment(provider.definition.name)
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
 * A host's `~first`: starts its providers, then runs the `~first` it had before them, which binds its reads.
 *
 * @internal
 */
export const first = function(this: Host, host: Inst): void {
  const providers = this.hosts!
  const given = this.hostProps
  start(host, providers, given)
  if (host.closed) return end(host)
  ;(host.closers ??= []).push(() => end(host)) // A keyed provide swapped the host's services: its providers start again on the new ones, as its children do.
  ;(host.swaps ??= []).push(() => {
    end(host)
    start(host, providers, given)
    if (host.reading !== undefined) sharedRun.rebind(host)
  })
  this["~unhosted"]?.(host)
}

interface Host extends Kernel.Runnable {
  readonly "~unhosted"?: ((inst: Inst) => void) | undefined
  readonly "~unsynced"?: Kernel.Runnable["~sync"]
}

/**
 * A host's `~sync` when it gives a provider props: after its `init`, each update and each change of its own props,
 * the providers take the props its props and Model give them now, then the `~sync` it had before runs. Behind a
 * keyed `Component.provide` the props wait for its Layer: a new key starts the providers again with them.
 *
 * @internal
 */
export const sync: NonNullable<Kernel.Runnable["~sync"]> = function(this: Host, host, next, seq) {
  const given = this.hostProps!
  const apply = (): void => {
    const hosted = host.hosted
    if (hosted === undefined || host.closed) return
    for (let index = 0; index < hosted.length; index++) {
      const props = given[index]
      if (props === undefined) continue
      let now: unknown
      try {
        now = props(host.props, host.model)
      } catch (error) {
        return Kernel.fail(host, "update", Cause.die(error))
      }
      Kernel.applyProps(hosted[index]!, now)
      if (host.closed) return
    }
  }
  if (!host.hold?.(apply)) apply()
  if (!host.closed) this["~unsynced"]?.(host, next, seq)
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
  for (const provider of this.hosts! as unknown as ReadonlyArray<Component.Any>) {
    const at = path + "/" + hostedSegment(provider.definition.name)
    if (!(history && provider.definition.restore === false) && Object.hasOwn(from, at)) {
      pages.push([at, decodePage(provider, from[at], from["~reported"]?.[at])])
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
