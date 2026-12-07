/**
 * Starts headless providers before the host binds its reads.
 *
 * @internal
 */
import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as childView from "./child.ts"
import * as Kernel from "./kernel.ts"
import { hostedPath } from "./paths.ts"
import * as services from "./services.ts"
import * as sharedRun from "./sharedRun.ts"
import type { Hosted } from "./stateCodec.ts"

type Inst = Kernel.Instance

// The host's own `~first` and `~sync` hooks handle providers before calling the prototype's hooks.
interface Host extends Kernel.Runnable {
  readonly hosts: NonNullable<Kernel.Runnable["hosts"]>
}

// Marks a provider's record as a bound child no view places.
const hosting = {}

// A provider's failure is its host's, reported once, as the host's.
const handled = { fallback: () => "" }

const failed = {}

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
      hostedPath(host.path, provider.definition.name),
      host.path
    )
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
  ;(host.closers ??= []).push(() => end(host)) // Restart providers when a keyed provide switches the host's services.
  ;(host.swaps ??= []).push(() => {
    end(host)
    start(host, hosts)
    if (host.reading !== undefined) sharedRun.rebind(host)
  })
  Object.getPrototypeOf(this)["~first"].call(this, host)
}

/**
 * Refreshes derived provider props before the host's ordinary sync hook.
 * A keyed `Component.provide` delays this until its Layer is ready.
 *
 * @internal
 */
export const sync: NonNullable<Kernel.Runnable["~sync"]> = function(this: Host, host, next, seq, swapped) {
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
  if (!host.closed) Object.getPrototypeOf(this)["~sync"].call(this, host, next, seq, swapped)
}

/**
 * A root host's `~restore`: decodes what history saved of its providers, then mounts it. The Router decodes, so a
 * host with no Router doesn't bundle the state codec.
 *
 * @internal
 */
export const restore = function<A, E, R>(
  this: Kernel.Runnable,
  path: string,
  go: (decoded: undefined, hosted?: Hosted) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> {
  return Effect.contextWith((ctx: Context.Context<never>) => {
    const hosted = Context.getOrUndefined(ctx, services.RootHooks)?.restoreHosted?.(this, path)
    return hosted === undefined ? go(undefined) : Effect.flatMap(hosted, (hosted) => go(undefined, hosted))
  })
}
