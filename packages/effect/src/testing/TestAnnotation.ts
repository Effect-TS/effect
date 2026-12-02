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
 *   boundaries as cluster request payloads do: {@link serialize} encodes each
 *   value with the codec of the transport into an {@link Encoded} record,
 *   carried as it is, and {@link decode} reads a value from it with that codec
 *   on the other side, when it is needed.
 * - While a test runs, it and its services record values with {@link record},
 *   into the {@link Recorder} the runner gives it, and the runner adds them to
 *   its result.
 * - An annotation can say how it reads in a report (`render`), and reporters
 *   given it show it with its test ({@link render}).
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
 * - `render` is how a value reads in a report, as one short line, or
 *   `undefined` to leave it out, as for the initial value. Without it,
 *   reporters show nothing for the annotation.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export interface TestAnnotation<in out V> {
  readonly [AnnotationTypeId]: typeof AnnotationTypeId
  readonly id: string
  readonly schema: Schema.Codec<V, unknown>
  readonly initial: V
  readonly combine: (self: V, that: V) => V
  readonly render: ((value: V) => string | undefined) | undefined
}

const AnnotationTypeId = "~effect/testing/TestAnnotation"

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
 *   combine: (a, b) => a + b,
 *   render: (count) => count === 0 ? undefined : `${count} queries`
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
  readonly render?: ((value: V) => string | undefined) | undefined
}): TestAnnotation<V> => ({
  [AnnotationTypeId]: AnnotationTypeId,
  id,
  schema: options.schema,
  initial: options.initial,
  combine: options.combine,
  render: options.render
})

/**
 * Checks whether a value is a {@link TestAnnotation}.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isTestAnnotation = (u: unknown): u is TestAnnotation<unknown> => Predicate.hasProperty(u, AnnotationTypeId)

const TypeId = "~effect/testing/TestAnnotation/AnnotationMap"

/**
 * The values recorded on a test, by {@link TestAnnotation}.
 *
 * **Details**
 *
 * The map lives in the process that records it. To cross a process boundary
 * it is serialized into an {@link Encoded} record ({@link serialize}), whose
 * values are read on the other side with {@link decode}.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export interface AnnotationMap extends Inspectable.Inspectable {
  readonly [TypeId]: typeof TypeId
  /** @internal */
  readonly values: ReadonlyMap<string, { readonly annotation: TestAnnotation<any>; readonly value: unknown }>
}

const Proto = {
  ...Inspectable.BaseProto,
  [TypeId]: TypeId,
  toJSON(this: AnnotationMap): unknown {
    return Object.fromEntries(Array.from(this.values, ([id, { value }]) => [id, value]))
  }
}

const makeMap = (values: AnnotationMap["values"]): AnnotationMap => Object.assign(Object.create(Proto), { values })

/**
 * No annotations.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const empty: AnnotationMap = makeMap(new Map())

/**
 * Reads an annotation, or its initial value when it was never recorded.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const get: {
  <V>(annotation: TestAnnotation<V>): (self: AnnotationMap) => V
  <V>(self: AnnotationMap, annotation: TestAnnotation<V>): V
} = dual(2, <V>(self: AnnotationMap, annotation: TestAnnotation<V>): V => {
  const recorded = self.values.get(annotation.id)
  return recorded === undefined ? annotation.initial : recorded.value as V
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
  const values = new Map(self.values)
  values.set(annotation.id, { annotation, value: annotation.combine(get(self, annotation), value) })
  return makeMap(values)
})

/**
 * Combines two maps: the values recorded in `that` replace the values of the
 * same annotations in `self`.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const merge = (self: AnnotationMap, that: AnnotationMap): AnnotationMap =>
  that.values.size === 0 ? self : makeMap(new Map([...self.values, ...that.values]))

// An annotation value as a codec serialized it, carried as it is: unchanged by
// JSON and string tree codecs, and as bytes by binary ones, as cluster's
// `Envelope.OpaqueHole`
const OpaqueHole: Schema.declare<any> = Schema.declare((_: unknown): _ is any => true, {
  expected: "an already-encoded value",
  toCodecJson: () => undefined,
  toCodecStringTree: () => undefined,
  toCodec: () => Schema.link<any>()(Schema.Uint8Array, SchemaTransformation.passthrough())
})

/**
 * The values of an {@link AnnotationMap} as they cross a process boundary:
 * each value under the `id` of its annotation, as the codec of the transport
 * encoded it ({@link serialize}), carried as it is, as cluster carries a
 * request payload (`Envelope.PartialRequest`).
 *
 * @stability unstable
 * @category serialization
 * @since 4.1.8
 */
export const Encoded = Schema.Record(Schema.String, OpaqueHole)

/**
 * The values of an {@link AnnotationMap} as they cross a process boundary.
 *
 * @stability unstable
 * @category serialization
 * @since 4.1.8
 */
export interface Encoded extends Schema.Schema.Type<typeof Encoded> {}

/**
 * Encodes every value of a map with `codecFor`, the codec of the transport it
 * will cross, and the schema of its annotation, as cluster serializes a
 * request payload (`Message.serializeRequest`).
 *
 * @stability unstable
 * @category serialization
 * @since 4.1.8
 */
export const serialize = (
  self: AnnotationMap,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<Encoded, Schema.SchemaError> =>
  Effect.map(
    Effect.forEach(
      self.values,
      ([id, { annotation, value }]) =>
        Effect.map(Schema.encodeEffect(codecFor(annotation.schema))(value), (encoded) => [id, encoded] as const)
    ),
    Object.fromEntries
  )

/**
 * Reads an annotation from an {@link Encoded} record, decoding its value with
 * `codecFor`, the codec it was serialized with, or its initial value when it
 * was never recorded, as cluster decodes a request payload where its schema is
 * known (`Message.deserializeLocal`).
 *
 * **Details**
 *
 * Only the annotation read is decoded, so values whose annotation is unknown
 * on this side stay as they are.
 *
 * @stability unstable
 * @category serialization
 * @since 4.1.8
 */
export const decode = <V>(
  self: Encoded,
  annotation: TestAnnotation<V>,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<V, Schema.SchemaError> =>
  Object.hasOwn(self, annotation.id)
    ? Schema.decodeUnknownEffect(codecFor(annotation.schema))(self[annotation.id])
    : Effect.succeed(annotation.initial)

/**
 * What `annotations` render for a test, read from its {@link Encoded} record
 * with `codecFor`, in the order given: one line for each that was recorded
 * and renders something.
 *
 * **Details**
 *
 * Annotations without `render`, those not recorded, and values that cannot be
 * read are left out, so a reporter can be given any annotations.
 *
 * @stability unstable
 * @category rendering
 * @since 4.1.8
 */
export const render = (
  self: Encoded,
  annotations: Iterable<TestAnnotation<any>>,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.map(
    Effect.forEach(annotations, (annotation) =>
      annotation.render === undefined || !Object.hasOwn(self, annotation.id)
        ? Effect.succeed(undefined)
        : decode(self, annotation, codecFor).pipe(
          Effect.map((value) => annotation.render!(value)),
          Effect.orElseSucceed(() => undefined)
        )),
    (lines) => lines.filter((line): line is string => line !== undefined)
  )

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
 * How many times a test was run again after failing (`Test.retries`),
 * rendered as `retried 2×` when it was.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const retried: TestAnnotation<number> = make("effect/testing/Retried", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b,
  render: (count) => count === 0 ? undefined : `retried ${count}×`
})

/**
 * How many times a test was run again after passing (`Test.repeats`),
 * rendered as `repeated 2×` when it was.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const repeated: TestAnnotation<number> = make("effect/testing/Repeated", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b,
  render: (count) => count === 0 ? undefined : `repeated ${count}×`
})

/**
 * The tags of a test (`Test.tag`), without duplicates, rendered as
 * `#unit #db`.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const tagged: TestAnnotation<ReadonlyArray<string>> = make("effect/testing/Tagged", {
  schema: Schema.Array(Schema.String),
  initial: [],
  combine: (a, b) => b.length === 0 ? a : Array.from(new Set([...a, ...b])),
  render: (tags) => tags.length === 0 ? undefined : tags.map((tag) => `#${tag}`).join(" ")
})

/**
 * The seed of the random generator a test drew values from (`TestRandom`),
 * the last one recorded; `undefined` when it drew none. `Test.seed(seed)`
 * draws the same values again. Rendered as `seed 1234`.
 *
 * @stability unstable
 * @category annotations
 * @since 4.1.8
 */
export const seed: TestAnnotation<number | undefined> = make("effect/testing/Seed", {
  schema: Schema.UndefinedOr(Schema.Number),
  initial: undefined,
  combine: (a, b) => b ?? a,
  render: (seed) => seed === undefined ? undefined : `seed ${seed}`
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
export interface OutputEntry extends Schema.Schema.Type<typeof OutputEntry> {}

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
