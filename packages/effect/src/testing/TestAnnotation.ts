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
 * The values cross process boundaries as cluster envelopes do: each value is
 * serialized with the codec of the transport before the map is encoded
 * ({@link serialize}), carried as it is by the {@link AnnotationMap} schema,
 * and read with the codec it was serialized with
 * on the other side ({@link deserialize}). A value is decoded when
 * it is read through its annotation, so values whose annotation is unknown on
 * a side are kept, and serialized again as they arrived.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export interface AnnotationMap extends Inspectable.Inspectable {
  readonly [TypeId]: typeof TypeId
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

// A recorded value: as recorded on this side (`decoded`), as serialized
// (`serialized`, with the codec it was serialized with, once known), or both.
// A value that was received serialized is decoded the first time it is read.
interface Entry {
  readonly serialized: { readonly value: unknown; readonly codecFor: RpcSerialization.CodecFor | undefined } | undefined
  decoded: { readonly annotation: TestAnnotation<any>; readonly value: unknown } | undefined
}

// The entries of a map, which its public type keeps out of sight
interface Entries {
  readonly entries: ReadonlyMap<string, Entry>
}

const Proto = {
  ...Inspectable.BaseProto,
  [TypeId]: TypeId,
  toJSON(this: Entries): unknown {
    return Object.fromEntries(
      Array.from(
        this.entries,
        ([id, entry]) => [id, entry.decoded === undefined ? entry.serialized!.value : entry.decoded.value]
      )
    )
  }
}

const makeMap = (entries: ReadonlyMap<string, Entry>): AnnotationMap => Object.assign(Object.create(Proto), { entries })

const entriesOf = (self: AnnotationMap): ReadonlyMap<string, Entry> => (self as unknown as Entries).entries

const isAnnotationMap = (u: unknown): u is AnnotationMap => Predicate.hasProperty(u, TypeId)

/**
 * No annotations.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const empty: AnnotationMap = makeMap(new Map())

/**
 * Serializes every annotation value with `codecFor`, the codec of the
 * transport the annotations will cross, as cluster serializes a request
 * payload (`Message.serializeRequest`).
 *
 * **Details**
 *
 * A value that was received serialized is kept as it was received when it was
 * deserialized with the same codec, or not deserialized at all. With another
 * codec it is serialized again if it was read, and fails otherwise, since its
 * schema is unknown on this side.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const serialize = (
  self: AnnotationMap,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<AnnotationMap, Schema.SchemaError> =>
  Effect.map(
    Effect.forEach(entriesOf(self), ([id, entry]): Effect.Effect<readonly [string, Entry], Schema.SchemaError> => {
      const serialized = entry.serialized
      if (serialized !== undefined && (serialized.codecFor === undefined || serialized.codecFor === codecFor)) {
        return Effect.succeed([id, entry])
      }
      if (entry.decoded === undefined) {
        return Effect.fail(
          new Schema.SchemaError(
            new SchemaIssue.InvalidValue({
              message:
                `Annotation "${id}" was serialized with another codec, and can't be serialized again before it is read`
            })
          )
        )
      }
      const decoded = entry.decoded
      return Effect.map(
        Schema.encodeEffect(codecFor(decoded.annotation.schema))(decoded.value),
        (value) => [id, { serialized: { value, codecFor }, decoded }]
      )
    }),
    (entries) => makeMap(new Map(entries))
  )

/**
 * Records `codecFor` as the codec the serialized annotation values were
 * serialized with, so they can be read, as cluster keeps the codec of an
 * incoming request (`IncomingRequest.codecFor`). Values whose codec is known
 * already keep it.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const deserialize = (self: AnnotationMap, codecFor: RpcSerialization.CodecFor): AnnotationMap =>
  makeMap(
    new Map(
      Array.from(entriesOf(self), ([id, entry]) => [
        id,
        entry.serialized === undefined || entry.serialized.codecFor !== undefined
          ? entry
          : { serialized: { value: entry.serialized.value, codecFor }, decoded: entry.decoded }
      ])
    )
  )

/**
 * The schema of {@link AnnotationMap}: each annotation value under the
 * annotation's `id`, carried as it was serialized ({@link serialize}).
 *
 * **Details**
 *
 * Encoding fails when a value is not serialized. Decoded annotations hold the
 * values as they were received, to be read after {@link deserialize}.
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
        decode: (record) =>
          Effect.succeed<AnnotationMap>(
            makeMap(
              new Map(
                Object.entries(record).map((
                  [id, value]
                ) => [id, { serialized: { value, codecFor: undefined }, decoded: undefined }])
              )
            )
          ),
        encode: (annotations) => {
          const record: Record<string, unknown> = {}
          for (const [id, entry] of entriesOf(annotations)) {
            if (entry.serialized === undefined) {
              return Effect.fail(
                new SchemaIssue.InvalidValue({
                  message: `Annotation "${id}" is not serialized: serialize the annotations first (serialize)`
                })
              )
            }
            record[id] = entry.serialized.value
          }
          return Effect.succeed(record)
        }
      })
    )
})

/**
 * Reads an annotation, or its initial value when it was never recorded.
 *
 * **Details**
 *
 * A value that was received serialized is decoded with the codec it was
 * serialized with the first time it is read, and throws when it can't be
 * decoded, or when the annotations were not deserialized
 * ({@link deserialize}).
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const get: {
  <V>(annotation: TestAnnotation<V>): (self: AnnotationMap) => V
  <V>(self: AnnotationMap, annotation: TestAnnotation<V>): V
} = dual(2, <V>(self: AnnotationMap, annotation: TestAnnotation<V>): V => {
  const entry = entriesOf(self).get(annotation.id)
  if (entry === undefined) return annotation.initial
  if (entry.decoded !== undefined && (entry.decoded.annotation === annotation || entry.serialized === undefined)) {
    return entry.decoded.value as V
  }
  const { codecFor, value } = entry.serialized!
  if (codecFor === undefined) {
    throw new Error(
      `Annotation "${annotation.id}" can't be read: deserialize the annotations first (deserialize)`
    )
  }
  entry.decoded = { annotation, value: Schema.decodeUnknownSync(codecFor(annotation.schema))(value) }
  return entry.decoded.value as V
})

/**
 * Records `value` for an annotation, combining it with any value already
 * recorded.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const add: {
  <V>(annotation: TestAnnotation<V>, value: V): (self: AnnotationMap) => AnnotationMap
  <V>(self: AnnotationMap, annotation: TestAnnotation<V>, value: V): AnnotationMap
} = dual(3, <V>(self: AnnotationMap, annotation: TestAnnotation<V>, value: V): AnnotationMap => {
  const entries = new Map(entriesOf(self))
  entries.set(annotation.id, {
    serialized: undefined,
    decoded: { annotation, value: annotation.combine(get(self, annotation), value) }
  })
  return makeMap(entries)
})

/**
 * Combines two sets of annotations: the values recorded in `that` replace
 * the values of the same annotations in `self`.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const merge = (self: AnnotationMap, that: AnnotationMap): AnnotationMap =>
  entriesOf(that).size === 0
    ? self
    : makeMap(new Map([...entriesOf(self), ...entriesOf(that)]))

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
 * A line of output captured while a test ran: a log (`Effect.log` and the
 * like), with its level and log annotations, or a call to the `Console`, with
 * its method as the level.
 *
 * @stability unstable
 * @category output
 * @since 4.1.8
 */
export const OutputEntry = Schema.Struct({
  source: Schema.Literals(["log", "console"]),
  level: Schema.String,
  message: Schema.String,
  annotations: Schema.optional(Schema.Record(Schema.String, Schema.String))
})

/**
 * A line of output captured while a test ran.
 *
 * @stability unstable
 * @category output
 * @since 4.1.8
 */
export type OutputEntry = typeof OutputEntry.Type

/**
 * The output captured while a test ran, in order: every log, and every call
 * to its `TestConsole`.
 *
 * **Details**
 *
 * The test environment records it (`TestEnvironment.layer`): the `TestLogger` every
 * log, and the `TestConsole` every call. Setup records its output too, which
 * goes with the tests it fails when it fails.
 * Logs are captured even with `Test.live`, unless the test replaces the
 * loggers itself; the live console prints instead of being captured.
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
