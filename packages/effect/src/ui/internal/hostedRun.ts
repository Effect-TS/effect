/**
 * The providers a component hosts with `Component.withProviders`: each starts with the host, before the host binds its
 * own reads, runs the ordinary update loop at a path beside the host's children, and is drawn nowhere. Reached only
 * from `Component.withProviders`, so an app that hosts no provider doesn't bundle it.
 *
 * @internal
 */
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as childView from "./child.ts"
import * as Kernel from "./kernel.ts"
import { hostedSegment } from "./paths.ts"
import * as sharedRun from "./sharedRun.ts"
import type { Decoded } from "./stateCodec.ts"

type Inst = Kernel.Instance

// Marks a provider's record as a bound child no view places.
const hosting = {}

// A provider's failure is its host's, reported once, as the host's.
const handled = { fallback: () => "" }

const start = (host: Inst, providers: ReadonlyArray<Kernel.Runnable>): void => {
  const hosted: Array<Inst> = host.hosted = []
  for (const provider of providers) {
    const child = Kernel.bindChild(
      host,
      new Kernel.Rec(childView.make(provider as never, handled as never, hosting), undefined, undefined, host),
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
  start(host, providers)
  if (host.closed) return end(host)
  ;(host.closers ??= []).push(() => end(host)) // A keyed provide swapped the host's services: its providers start again on the new ones, as its children do.
  ;(host.swaps ??= []).push(() => {
    end(host)
    start(host, providers)
    if (host.reading !== undefined) sharedRun.rebind(host)
  })
  this["~unhosted"]?.(host)
}

interface Host extends Kernel.Runnable {
  readonly "~unhosted"?: ((inst: Inst) => void) | undefined
}

/**
 * Decodes the server state of a host's providers with its own, `own`, so none of them starts from `init` while it
 * waits. A provider whose state didn't decode is `undefined`, and starts from `init`.
 *
 * @internal
 */
export const decode = function(
  this: Kernel.Runnable,
  path: string,
  own: Effect.Effect<Decoded, unknown>,
  from: object,
  page: (provider: Kernel.Runnable, path: string) => Effect.Effect<Decoded, unknown>
): Effect.Effect<Decoded, unknown> {
  const hosted: Array<readonly [string, Decoded | undefined]> = []
  return Effect.andThen(
    Effect.forEach(this.hosts!, (provider) => {
      const at = path + "/" + hostedSegment(provider.definition.name)
      return Object.hasOwn(from, at)
        ? Effect.map(Effect.exit(page(provider, at)), (exit) => {
          hosted.push([at, Exit.isSuccess(exit) ? exit.value : undefined])
        })
        : Effect.void
    }, { discard: true }),
    Effect.map(own, (decoded) => ({ ...decoded, hosted }))
  )
}
