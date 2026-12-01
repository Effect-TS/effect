/**
 * Values recorded on a test, such as its tags or how many times it was retried,
 * keyed by the annotation that records them.
 *
 * **Details**
 *
 * - A {@link TestAnnotation} is the key: it has an `id` that names it across
 *   processes, the `Schema` of its value, an initial value, and how two values
 *   combine. Values are recorded and read through it ({@link add},
 *   {@link get}).
 * - An {@link AnnotationMap} holds the values of one test. They cross process
 *   boundaries as cluster request payloads do: each value is serialized with
 *   the codec of the transport ({@link serialize}), carried as it is, and read
 *   with that codec on the other side ({@link deserialize}).
 * - While a test runs, it and its services record values with {@link record},
 *   into the {@link Recorder} the runner gives it, and the runner adds them to
 *   its result.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import { dual } from "../Function.ts"
import * as Inspectable from "../Inspectable.ts"
import * as Predicate from "../Predicate.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import * as Schema from "../Schema.ts"
import * as SchemaIssue from "../SchemaIssue.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"

/**
 * A value recorded on a test. The annotation itself is the key: values are
 * recorded and read through it ({@link add}, {@link get}).
 *
 * **Details**
 *
 * - `id` names the annotation when its values cross a process boundary. It must
 *   be unique, so namespace it, as `Context.Service` keys are.
 * - `schema` serializes the value ({@link serialize}), and decodes
 *   it again when it is read on the other side.
 * - `initial` is the value before anything is recorded, and `combine` merges
 *   a recorded value with the one already there.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export interface TestAnnotation<in out V> {
  readonly id: string
  readonly schema: Schema.Codec<V, unknown>
  readonly initial: V
  readonly combine: (self: V, that: V) => V
}

/**
 * Creates an {@link TestAnnotation}.
 *
 * **Example** (A custom annotation)
 *
 * ```ts
 * import { Schema } from "effect"
 * import { TestAnnotation } from "effect/testing"
 *
 * const queries = TestAnnotation.make("my-app/Queries", {
 *   schema: Schema.Number,
 *   initial: 0,
 *   combine: (a, b) => a + b
 * })
 * ```
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const make = <V>(id: string, options: {
  readonly schema: Schema.Codec<V, unknown>
  readonly initial: V
  readonly combine: (self: V, that: V) => V
}): TestAnnotation<V> => ({ id, ...options })

const TypeId = "~effect/testing/TestAnnotation/AnnotationMap"

/**
 * The values recorded on a test, by {@link TestAnnotation}.
 *
 * **Details**
 *
 * - A map is either decoded or serialized, as a whole. A decoded map holds
 *   values recorded on this side: {@link add}, {@link merge} and {@link get}
 *   work with it.
 * - {@link serialize} encodes every value with the codec of the transport the
 *   map will cross, as cluster serializes a request payload, and the
 *   {@link AnnotationMap} schema carries the values as they were encoded.
 * - A serialized map is only read: once {@link deserialize} gives it the codec
 *   it was serialized with, {@link get} decodes the value of an annotation
 *   each time it is read. Values whose annotation is unknown on a side stay in
 *   it as they are.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export interface AnnotationMap extends Inspectable.Inspectable {
  readonly [TypeId]: typeof TypeId
  /** @internal */
  readonly state: State
}

/**
 * The values of an {@link AnnotationMap}: decoded, each with its annotation,
 * or serialized, with the codec they were serialized with once that is known
 * ({@link deserialize}).
 *
 * @internal
 */
export type State =
  | {
    readonly _tag: "Decoded"
    readonly values: ReadonlyMap<string, { readonly annotation: TestAnnotation<any>; readonly value: unknown }>
  }
  | {
    readonly _tag: "Serialized"
    readonly encoded: Readonly<Record<string, unknown>>
    readonly codec: RpcSerialization.CodecFor | undefined
  }

// An annotation value as a codec serialized it, carried as it is: unchanged by
// JSON and string tree codecs, and as bytes by binary ones, as cluster's
// `Envelope.OpaqueHole`
const OpaqueHole: Schema.declare<any> = Schema.declare((_: unknown): _ is any => true, {
  expected: "an already-encoded value",
  toCodecJson: () => undefined,
  toCodecStringTree: () => undefined,
  toCodec: () => Schema.link<any>()(Schema.Uint8Array, SchemaTransformation.passthrough())
})

const Proto = {
  ...Inspectable.BaseProto,
  [TypeId]: TypeId,
  toJSON(this: AnnotationMap): unknown {
    return this.state._tag === "Serialized"
      ? this.state.encoded
      : Object.fromEntries(Array.from(this.state.values, ([id, { value }]) => [id, value]))
  }
}

const makeMap = (state: State): AnnotationMap => Object.assign(Object.create(Proto), { state })

const isAnnotationMap = (u: unknown): u is AnnotationMap => Predicate.hasProperty(u, TypeId)

// The values of a decoded map, which only a decoded map has
const decodedValues = (self: AnnotationMap, operation: string) => {
  if (self.state._tag === "Serialized") {
    throw new Error(`Annotations can't be ${operation} a serialized map: it is only read (get)`)
  }
  return self.state.values
}

/**
 * No annotations.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const empty: AnnotationMap = makeMap({ _tag: "Decoded", values: new Map() })

/**
 * Serializes a map with `codecFor`, the codec of the transport it will cross:
 * every value, with the schema of its annotation, as cluster serializes a
 * request payload (`Message.serializeRequest`).
 *
 * **Details**
 *
 * A map that is serialized already is kept as it is when it was serialized
 * with the same codec, or received and not deserialized; with another codec it
 * fails, since the schemas of its values are unknown on this side.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const serialize = (
  self: AnnotationMap,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<AnnotationMap, Schema.SchemaError> => {
  const state = self.state
  if (state._tag === "Serialized") {
    return state.codec === undefined || state.codec === codecFor
      ? Effect.succeed(self)
      : Effect.fail(
        new Schema.SchemaError(
          new SchemaIssue.InvalidValue({
            message: "The annotations were serialized with another codec, and their schemas are unknown here"
          })
        )
      )
  }
  return Effect.map(
    Effect.forEach(
      state.values,
      ([id, { annotation, value }]) =>
        Effect.map(Schema.encodeEffect(codecFor(annotation.schema))(value), (encoded) => [id, encoded] as const)
    ),
    (entries) => makeMap({ _tag: "Serialized", encoded: Object.fromEntries(entries), codec: codecFor })
  )
}

/**
 * Gives a serialized map the codec it was serialized with, `codecFor`, so its
 * values can be read, as cluster keeps the codec of an incoming request
 * (`IncomingRequest.codecFor`). A map whose codec is known already, and a
 * decoded map, are kept as they are.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const deserialize = (self: AnnotationMap, codecFor: RpcSerialization.CodecFor): AnnotationMap =>
  self.state._tag === "Serialized" && self.state.codec === undefined
    ? makeMap({ ...self.state, codec: codecFor })
    : self

/**
 * The schema of {@link AnnotationMap}: each annotation value under the
 * annotation's `id`, carried as it was serialized ({@link serialize}).
 *
 * **Details**
 *
 * Encoding a map that is not serialized fails. A decoded map is serialized,
 * to be read after {@link deserialize}.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const AnnotationMap: Schema.declare<AnnotationMap> = Schema.declare(isAnnotationMap, {
  expected: "AnnotationMap",
  toCodecJson: () =>
    Schema.link<AnnotationMap>()(
      Schema.Record(Schema.String, OpaqueHole),
      SchemaTransformation.transformEffect({
        decode: (encoded) => Effect.succeed(makeMap({ _tag: "Serialized", encoded, codec: undefined })),
        encode: (annotations) =>
          annotations.state._tag === "Serialized"
            ? Effect.succeed(annotations.state.encoded)
            : Effect.fail(
              new SchemaIssue.InvalidValue({
                message: "The annotations are not serialized: serialize them first (serialize)"
              })
            )
      })
    )
})

/**
 * Reads an annotation, or its initial value when it was never recorded.
 *
 * **Details**
 *
 * The value of a serialized map is decoded with the codec it was serialized
 * with each time it is read, and throws when it can't be decoded, or when the
 * map was not deserialized ({@link deserialize}).
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const get: {
  <V>(annotation: TestAnnotation<V>): (self: AnnotationMap) => V
  <V>(self: AnnotationMap, annotation: TestAnnotation<V>): V
} = dual(2, <V>(self: AnnotationMap, annotation: TestAnnotation<V>): V => {
  const state = self.state
  if (state._tag === "Decoded") {
    const recorded = state.values.get(annotation.id)
    return recorded === undefined ? annotation.initial : recorded.value as V
  }
  if (!Object.hasOwn(state.encoded, annotation.id)) return annotation.initial
  if (state.codec === undefined) {
    throw new Error(`Annotation "${annotation.id}" can't be read: deserialize the annotations first (deserialize)`)
  }
  return Schema.decodeUnknownSync(state.codec(annotation.schema))(state.encoded[annotation.id]) as V
})

/**
 * Records `value` for an annotation, combining it with any value already
 * recorded. A serialized map is only read, so recording on it throws.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const add: {
  <V>(annotation: TestAnnotation<V>, value: V): (self: AnnotationMap) => AnnotationMap
  <V>(self: AnnotationMap, annotation: TestAnnotation<V>, value: V): AnnotationMap
} = dual(3, <V>(self: AnnotationMap, annotation: TestAnnotation<V>, value: V): AnnotationMap => {
  const values = new Map(decodedValues(self, "recorded on"))
  values.set(annotation.id, { annotation, value: annotation.combine(get(self, annotation), value) })
  return makeMap({ _tag: "Decoded", values })
})

/**
 * Combines two maps: the values recorded in `that` replace the values of the
 * same annotations in `self`. A serialized map is only read, so merging one
 * throws.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const merge = (self: AnnotationMap, that: AnnotationMap): AnnotationMap => {
  const values = decodedValues(self, "merged into")
  const other = decodedValues(that, "merged from")
  return other.size === 0 ? self : makeMap({ _tag: "Decoded", values: new Map([...values, ...other]) })
}

/**
 * Records the annotations of one test, or of setup, while it runs: the runner
 * makes one for each ({@link makeRecorder}) and gives it to them as the
 * {@link CurrentRecorder}.
 *
 * **Details**
 *
 * `record` adds a value as {@link add} does. It is synchronous, so loggers
 * and consoles can record as they are called. `annotations` are the values
 * recorded so far.
 *
 * @stability unstable
 * @category recording
 * @since 4.1.8
 */
export interface Recorder {
  readonly record: <V>(annotation: TestAnnotation<V>, value: V) => void
  readonly annotations: () => AnnotationMap
}

/**
 * Makes a {@link Recorder} with nothing recorded.
 *
 * @stability unstable
 * @category recording
 * @since 4.1.8
 */
export const makeRecorder = (): Recorder => {
  let annotations = empty
  return {
    record: (annotation, value) => {
      annotations = add(annotations, annotation, value)
    },
    annotations: () => annotations
  }
}

const discarding: Recorder = { record: () => {}, annotations: () => empty }

/**
 * The {@link Recorder} of the test or setup running. Outside the runner it
 * keeps nothing.
 *
 * @stability unstable
 * @category recording
 * @since 4.1.8
 */
export const CurrentRecorder: Context.Reference<Recorder> = Context.Reference(
  "effect/testing/TestAnnotation/CurrentRecorder",
  { defaultValue: () => discarding }
)

/**
 * Records a value on the test running, which the runner adds to its result.
 *
 * **Example** (Recording how many queries a test ran)
 *
 * ```ts
 * import { Effect, Schema } from "effect"
 * import { TestAnnotation } from "effect/testing"
 *
 * const queries = TestAnnotation.make("my-app/Queries", {
 *   schema: Schema.Number,
 *   initial: 0,
 *   combine: (a, b) => a + b
 * })
 *
 * const query = Effect.andThen(TestAnnotation.record(queries, 1), Effect.succeed([]))
 * ```
 *
 * @stability unstable
 * @category recording
 * @since 4.1.8
 */
export const record = <V>(annotation: TestAnnotation<V>, value: V): Effect.Effect<void> =>
  Effect.contextWith((context: Context.Context<never>) => {
    Context.get(context, CurrentRecorder).record(annotation, value)
    return Effect.void
  })

/**
 * How many times a test was run again after failing (`Test.retries`).
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const retried: TestAnnotation<number> = make("effect/testing/Retried", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b
})

/**
 * How many times a test was run again after passing (`Test.repeats`).
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const repeated: TestAnnotation<number> = make("effect/testing/Repeated", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b
})

/**
 * The tags of a test (`Test.tag`), without duplicates.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const tagged: TestAnnotation<ReadonlyArray<string>> = make("effect/testing/Tagged", {
  schema: Schema.Array(Schema.String),
  initial: [],
  combine: (a, b) => b.length === 0 ? a : Array.from(new Set([...a, ...b]))
})

/**
 * A log captured while a test ran (`Effect.log` and the like), with its level
 * and log annotations.
 *
 * @stability unstable
 * @category output
 * @since 4.1.8
 */
export const OutputEntry = Schema.Struct({
  level: Schema.String,
  message: Schema.String,
  annotations: Schema.optional(Schema.Record(Schema.String, Schema.String))
})

/**
 * A log captured while a test ran.
 *
 * @stability unstable
 * @category output
 * @since 4.1.8
 */
export type OutputEntry = typeof OutputEntry.Type

/**
 * The output captured while a test ran: every log, in order.
 *
 * **Details**
 *
 * The `TestLogger` of the test environment records it
 * (`TestEnvironment.layer`). Setup records its logs too, which go with the
 * tests it fails when it fails. Logs are captured even with `Test.live`,
 * unless the test replaces the loggers itself. What a test writes to the
 * `Console` is not output: its `TestConsole` keeps it, for the test to check.
 *
 * @stability unstable
 * @category built-ins
 * @since 4.1.8
 */
export const output: TestAnnotation<ReadonlyArray<OutputEntry>> = make("effect/testing/Output", {
  schema: Schema.Array(OutputEntry),
  initial: [],
  combine: (a, b) => [...a, ...b]
})
