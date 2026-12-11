import * as Effect from "../../Effect.ts"
import type * as Exit from "../../Exit.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import * as SchemaParser from "../../SchemaParser.ts"
import type * as Component from "../Component.ts"
import type * as Kernel from "./kernel.ts"
import { hostedPath } from "./paths.ts"
import type * as componentQueries from "./queries.ts"
import * as queryCore from "./queryCore.ts"
import { holdsRedacted } from "./schemaRedact.ts"
import { noReports, reportsSchemaOf } from "./shared.ts"

interface JsonCodec {
  readonly encode: (value: unknown) => Effect.Effect<unknown, SchemaIssue.Issue>
  readonly decode: (
    encoded: unknown
  ) => Effect.Effect<unknown, SchemaIssue.Issue>
}
const jsonCodecs = new WeakMap<object, JsonCodec>()
// A Schema with no JSON form, such as one with a symbol key, throws when its
// codec is built, which a suspended Schema defers until it parses that value.
const forbid = (defect: unknown) => Effect.fail(new SchemaIssue.Forbidden({ message: String(defect) }))
/** @internal */
export const jsonCodecOf = (schema: Schema.Codec<any, any>): JsonCodec => {
  let found = jsonCodecs.get(schema)
  if (found === undefined) {
    let codec: Schema.Codec<unknown, unknown> | undefined
    const json = () => codec ??= Schema.toCodecJson(schema as Schema.Codec<unknown, unknown>)
    const guarded = (
      make: () => (input: unknown) => Effect.Effect<unknown, SchemaIssue.Issue>
    ) => {
      let parse: ReturnType<typeof make> | undefined
      return (input: unknown) =>
        Effect.catchDefect(
          Effect.suspend(() => (parse ??= make())(input)),
          forbid
        )
    }
    found = {
      encode: guarded(() => SchemaParser.encodeUnknownEffect(json())),
      decode: guarded(() => SchemaParser.decodeUnknownEffect(json()))
    }
    jsonCodecs.set(schema, found)
  }
  return found
}

const stateCodecs = new WeakMap<object, StateCodec>()
interface StateCodec {
  readonly redacted: boolean
  readonly encode: (
    model: unknown,
    results: componentQueries.Results | undefined,
    props?: unknown
  ) => Effect.Effect<unknown, SchemaIssue.Issue>
  readonly decode: (
    encoded: unknown
  ) => Effect.Effect<Decoded, SchemaIssue.Issue>
}
/** @internal */
export type Hosted = ReadonlyArray<readonly [path: string, decoded: Exit.Exit<Decoded, unknown>]>

/** @internal */
export interface Decoded {
  readonly model: unknown
  readonly results: componentQueries.Results | undefined
  /** The props the Model was saved under, for a component with `onPropsChange`. */
  readonly props?: unknown
  /** An owner's reports, for one whose `shares` has `collects`: none when the page shipped none. */
  readonly collected?: ReadonlyArray<unknown> | undefined
  /** A host's providers with saved state, by path, each decoded with it. */
  readonly hosted?: Hosted | undefined
}
/** @internal */
export const redactedIssue = new SchemaIssue.Forbidden({
  message: "the Schema holds a Schema.Redacted"
})
const failRedacted = Effect.fail(redactedIssue)
const redactedState: StateCodec = {
  redacted: true,
  encode: () => failRedacted,
  decode: () => failRedacted
}
/** @internal */
export const stateCodecOf = (component: Component.Mountable.Any): StateCodec => {
  let found = stateCodecs.get(component)
  if (found === undefined) {
    const schema = (component as Component.Component<any, any, any, any, any, any, any>)
      .model
    const bound = queryCore.boundOf(component)
    // A component with `onPropsChange` saves the props its Model was derived from, unless they hold a secret.
    const tracked = (component as unknown as Kernel.Runnable).onPropsChange !== undefined &&
      !holdsRedacted(component.props.ast)
    if (
      holdsRedacted(schema.ast) ||
      (bound !== undefined && holdsRedacted(bound.schema.ast))
    ) {
      found = redactedState
    } else if (bound === undefined && !tracked) {
      const codec = jsonCodecOf(schema)
      found = {
        redacted: false,
        encode: (model) => codec.encode(model),
        decode: (encoded) =>
          Effect.mapEager(
            codec.decode(encoded),
            (model) => ({ model, results: undefined })
          )
      }
    } else {
      const codec = jsonCodecOf(
        bound === undefined ? Schema.Struct({ model: schema }) : Schema.Struct({ model: schema, queries: bound.schema })
      )
      // Props are saved beside the state, not in it, so props that don't round trip cost only the comparison.
      const propsCodec = tracked ? jsonCodecOf(component.props) : undefined
      found = {
        redacted: false,
        encode: (model, results, props) => {
          const state = codec.encode(bound === undefined ? { model } : { model, queries: results ?? bound.empty })
          if (propsCodec === undefined || props === undefined) return state
          return Effect.flatMapEager(state, (state) =>
            Effect.matchEager(propsCodec.encode(props), {
              onFailure: () => state,
              onSuccess: (props) => isJson(props, []) ? { ...(state as object), props } : state
            }))
        },
        decode: (encoded) =>
          Effect.flatMapEager(codec.decode(encoded), (state: any) => {
            const decoded: Decoded = { model: state.model, results: state.queries }
            const saved = (encoded as { readonly props?: unknown }).props
            return propsCodec === undefined || saved === undefined
              ? Effect.succeed(decoded)
              : Effect.matchEager(propsCodec.decode(saved), {
                onFailure: () => decoded,
                onSuccess: (props) => ({ ...decoded, props })
              })
          })
      }
    }
    stateCodecs.set(component, found)
  }
  return found
}

// Whether `value` is what `JSON.parse` returns, as a Schema.Any field may encode to anything.
const isJson = (value: unknown, above: Array<unknown>): boolean => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "object" || above.includes(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return false
  above.push(value)
  for (const key in value) {
    if (!isJson((value as Record<string, unknown>)[key], above)) return false
  }
  above.pop()
  return true
}

/** @internal */
export const forgetStateCodec = (component: Component.Any): void => {
  stateCodecs.delete(component)
}

/** @internal */
export const encodeJson = (
  schema: Schema.Codec<any, any>,
  value: unknown
): Effect.Effect<unknown, SchemaIssue.Issue> =>
  holdsRedacted(schema.ast) ? failRedacted : jsonCodecOf(schema).encode(value)

/** @internal */
export const encodePage = (
  component: Component.Any,
  model: unknown,
  results: unknown,
  collected: ReadonlyArray<unknown> | undefined,
  props?: unknown
): Effect.Effect<
  { readonly state: unknown; readonly reported: unknown },
  SchemaIssue.Issue
> => {
  const state = stateCodecOf(component).encode(model, results as never, props)
  // No reports is where an owner starts on the client anyway.
  if (
    collected === undefined || collected.length === 0 ||
    component.definition.collects === undefined
  ) return Effect.mapEager(state, (state) => ({ state, reported: undefined }))
  const reported = encodeJson(reportsSchemaOf(component.definition), collected)
  return Effect.flatMapEager(
    state,
    (state) => Effect.mapEager(reported, (reported) => ({ state, reported }))
  )
}

/** @internal */
export const decodePage = (
  component: Component.Any,
  state: unknown,
  reported: unknown
): Effect.Effect<Decoded, SchemaIssue.Issue> => {
  const decoded = stateCodecOf(component).decode(state)
  if (component.definition.collects === undefined) return decoded
  const collected = reported === undefined
    ? Effect.succeed(noReports)
    : jsonCodecOf(reportsSchemaOf(component.definition)).decode(reported)
  return Effect.flatMapEager(
    decoded,
    (decoded) =>
      Effect.mapEager(collected, (collected) => ({
        ...decoded,
        collected: collected as ReadonlyArray<unknown>
      }))
  )
}

/** @internal */
export const decodeAt = (
  component: Component.Any,
  from: Readonly<Record<string, any>>,
  path: string
): Effect.Effect<Decoded, SchemaIssue.Issue> => decodePage(component, from[path], from["~reported"]?.[path])

/**
 * Decodes what `from` saved of the providers of the host at `path`, or `undefined` when it saved none. `history`
 * skips providers with `restore: false`.
 *
 * @internal
 */
export const decodeHosted = (
  host: Kernel.Runnable,
  path: string,
  from: Readonly<Record<string, any>>,
  history?: boolean
): Effect.Effect<Hosted> | undefined => {
  if (host.hosts === undefined) return undefined
  // Read now: a router forgets what it restored while the host's own state decodes.
  const pages: Array<readonly [string, Effect.Effect<Decoded, unknown>]> = []
  for (const [provider] of host.hosts) {
    const at = hostedPath(path, provider.definition.name)
    if (!(history && (provider as unknown as Component.Any).definition.restore === false) && Object.hasOwn(from, at)) {
      pages.push([at, decodeAt(provider as unknown as Component.Any, from, at)])
    }
  }
  if (pages.length === 0) return undefined
  return Effect.forEach(pages, ([at, page]) => Effect.map(Effect.exit(page), (exit) => [at, exit] as const))
}
