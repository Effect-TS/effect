/**
 * The client's side of streamed query results: reads the chunks
 * `HtmlServer.renderToStream` appends to the page, and answers the first
 * fetch of each query the server was still fetching. Only hydration imports it.
 */
import * as Cause from "../../../Cause.ts"
import * as Deferred from "../../../Deferred.ts"
import * as Effect from "../../../Effect.ts"
import * as Exit from "../../../Exit.ts"
import type * as hydrateRun from "../../internal/hydrateRun.ts"
import * as queryCore from "../../internal/queryCore.ts"
import * as markers from "./markers.ts"

type Tuple = readonly [argsKey: string, tag?: 0 | 1 | 2, encoded?: any, timestamp?: number]
type Chunk = readonly [query: string, tuple: Tuple]

/** An entry the server was still fetching at the page's first state. */
interface Gate {
  readonly query: string
  readonly argsKey: string
  /** Its result, once the page has it, until a fetch takes it. */
  tuple: Tuple | undefined
  /** The fetch that waits for it. Set once: a fetch that replaces that one runs. */
  wait: Deferred.Deferred<Tuple | undefined> | undefined
}

const idOf = (query: string, argsKey: string): string => JSON.stringify(query) + argsKey

const decode = (
  def: any,
  tuple: Tuple
): Effect.Effect<Exit.Exit<any, any> | "Malformed"> =>
  Effect.suspend((): Effect.Effect<Exit.Exit<any, any>, unknown> => {
    const codec = def.codec()
    return tuple[1] === 0
      ? Effect.map(codec.decodeSuccessEffect(tuple[2]), Exit.succeed)
      : Effect.as(
        // Run by the waiting fetch, so it clears that entry.
        tuple[1] === 2 ? queryCore.loaded!.clearSuccess : Effect.void,
        Exit.failCause(Cause.fromReasons(
          tuple[2].map((error: unknown) => Cause.makeFailReason(codec.decodeError(error)))
        ))
      )
  }).pipe(Effect.catchCause(() => Effect.succeed("Malformed" as const)))

/**
 * A chunk's script once the parser has all of it. It holds a JSON array, and no
 * part of one parses, so a chunk split across packets waits for its rest.
 */
const parse = (script: Element): Chunk | undefined => {
  const text = script.textContent!
  if (!text.endsWith("]")) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** @internal */
export const open: hydrateRun.OpenLate = (pending, path, container: Element) => {
  const document = container.ownerDocument
  const gates = new Map<string, Gate>()
  for (const [query, argsKey] of pending.queries) {
    gates.set(idOf(query, argsKey), { query, argsKey, tuple: undefined, wait: undefined })
  }
  const seen = new WeakSet<Element>()
  let cache: queryCore.Cache | undefined
  let observer: MutationObserver | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let adopted = false

  const deliver = ([query, tuple]: Chunk): void => {
    const id = idOf(query, tuple[0])
    const gate = gates.get(id)
    if (gate === undefined) return
    const settled = tuple.length > 1
    if (gate.wait === undefined && settled && !adopted) {
      // An instance yet to adopt shows what the server did until it has, so the result waits for its fetch.
      gate.tuple = tuple
      return
    }
    gates.delete(id)
    if (gate.wait !== undefined) Deferred.doneUnsafe(gate.wait, Exit.succeed(settled ? tuple : undefined))
    else if (settled) cache!.hydrateLate(query, tuple)
  }
  const stop = (): void => {
    observer?.disconnect()
    clearTimeout(timer)
    document.removeEventListener("readystatechange", scan)
  }
  const scan = (): void => read(document.readyState !== "loading")
  /** Takes the chunks the page has. Once it has `ended`, what never came is for the client to fetch. */
  const read = (ended: boolean): void => {
    for (const script of document.querySelectorAll(`script[${markers.late}]`)) {
      if (seen.has(script) || script.getAttribute(markers.late) !== path) continue
      const chunk = parse(script)
      if (chunk === undefined) continue
      seen.add(script)
      deliver(chunk)
    }
    if (!ended && gates.size > 0) return
    stop()
    for (const [id, gate] of gates) {
      if (gate.tuple !== undefined) continue
      gates.delete(id)
      if (gate.wait !== undefined) Deferred.doneUnsafe(gate.wait, Exit.succeed(undefined))
    }
  }
  return {
    claim: (def, argsKey) => {
      const id = idOf(def.name, argsKey)
      const gate = gates.get(id)
      if (gate === undefined || gate.wait !== undefined) return undefined
      if (gate.tuple !== undefined) {
        gates.delete(id)
        return decode(def, gate.tuple)
      }
      return Effect.flatMap(
        Deferred.await(gate.wait = Deferred.makeUnsafe()),
        (tuple) => tuple === undefined ? Effect.undefined : decode(def, tuple)
      )
    },
    drop: (hit) => {
      for (const [id, gate] of gates) {
        if (gate.wait === undefined && hit(gate.query, gate.argsKey)) gates.delete(id)
      }
    },
    start: (made) => {
      cache = made
      scan()
      if (document.readyState !== "loading" || gates.size === 0) return
      observer = new MutationObserver(scan)
      observer.observe(document, { childList: true, characterData: true, subtree: true })
      document.addEventListener("readystatechange", scan)
      // A browser can leave a document whose connection was cut loading for good, without an event.
      if (pending.deadline !== null) {
        timer = setTimeout(() => read(true), Math.min(pending.deadline, 0x7fffffff))
      }
    },
    adopted: () => {
      adopted = true
      for (const [id, gate] of gates) {
        if (gate.tuple === undefined || cache === undefined) continue
        gates.delete(id)
        cache.hydrateLate(gate.query, gate.tuple)
      }
    },
    close: stop
  }
}
