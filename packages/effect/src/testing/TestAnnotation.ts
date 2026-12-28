/**
 * Values recorded on a test, such as its tags, its seed or its telemetry.
 * A {@link TestAnnotation} is the key a value is recorded and read with. An
 * {@link AnnotationMap} holds the values of one test, and {@link serialize} and
 * {@link decode} carry them across process boundaries.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import { dual } from "../Function.ts"
import * as Inspectable from "../Inspectable.ts"
import * as Predicate from "../Predicate.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import * as Schema from "../Schema.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import * as InternalLeaks from "./internal/leaks.ts"

/**
 * A value recorded on a test, and the key it is recorded and read with
 * ({@link add}, {@link get}).
 *
 * **Details**
 *
 * - `id`: names the annotation across processes, so namespace it.
 * - `schema`: serializes the value across processes.
 * - `initial` and `combine`: the value before anything is recorded, and how a
 *   recorded value merges with the one there.
 * - `render`: how a value reads in a report, as one line, or `undefined` to
 *   leave it out.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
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
 * @since 4.3.0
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
 * @since 4.3.0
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
 * @since 4.3.0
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
 * @since 4.3.0
 */
export const empty: AnnotationMap = makeMap(new Map())

/**
 * Reads an annotation, or its initial value when it was never recorded.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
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
 * @since 4.3.0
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
 * @since 4.3.0
 */
export const merge = (self: AnnotationMap, that: AnnotationMap): AnnotationMap =>
  that.values.size === 0 ? self : makeMap(new Map([...self.values, ...that.values]))

// An annotation value as a codec serialized it, carried as it is: unchanged by
// JSON and string tree codecs, and as bytes by binary ones
const OpaqueHole: Schema.declare<any> = Schema.declare((_: unknown): _ is any => true, {
  expected: "an already-encoded value",
  toCodecJson: () => undefined,
  toCodecStringTree: () => undefined,
  toCodec: () => Schema.link<any>()(Schema.Uint8Array, SchemaTransformation.passthrough())
})

/**
 * The values of an {@link AnnotationMap} as they cross a process boundary: each
 * value, encoded with the codec of the transport, under the `id` of its
 * annotation.
 *
 * @stability unstable
 * @category serialization
 * @since 4.3.0
 */
export const Encoded = Schema.Record(Schema.String, OpaqueHole)

/**
 * The values of an {@link AnnotationMap} as they cross a process boundary.
 *
 * @stability unstable
 * @category serialization
 * @since 4.3.0
 */
export interface Encoded extends Schema.Schema.Type<typeof Encoded> {}

/**
 * Encodes every value of a map with `codecFor`, the codec of the transport it
 * will cross.
 *
 * @stability unstable
 * @category serialization
 * @since 4.3.0
 */
export const serialize = (
  self: AnnotationMap,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<Encoded, Schema.SchemaError> =>
  self.values.size === 0 ? Effect.sync(() => ({})) : Effect.map(
    Effect.forEach(
      self.values,
      ([id, { annotation, value }]) =>
        Effect.map(Schema.encodeEffect(codecFor(annotation.schema))(value), (encoded) => [id, encoded] as const)
    ),
    Object.fromEntries
  )

/**
 * Reads an annotation from an {@link Encoded} record with `codecFor`, the codec
 * it was serialized with, or returns its initial value when it was never
 * recorded. Values of other annotations are left as they are.
 *
 * @stability unstable
 * @category serialization
 * @since 4.3.0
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
 * @since 4.3.0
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
 * Records the annotations of one run of a test, or of what a suite runs
 * itself, such as its `shared` layer and its `beforeAll` hooks: the runner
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
 * @since 4.3.0
 */
export interface Recorder {
  /** Live start of this attempt in epoch nanoseconds, when provided by the runner. */
  readonly startedAt?: bigint | undefined
  readonly record: <V>(annotation: TestAnnotation<V>, value: V) => void
  readonly annotations: () => AnnotationMap
}

/**
 * Makes a {@link Recorder} with nothing recorded.
 *
 * @stability unstable
 * @category recording
 * @since 4.3.0
 */
export const makeRecorder = (startedAt?: bigint): Recorder => {
  let annotations = empty
  return {
    startedAt,
    record: (annotation, value) => {
      annotations = add(annotations, annotation, value)
    },
    annotations: () => annotations
  }
}

const discarding: Recorder = { record: () => {}, annotations: () => empty }

/**
 * The {@link Recorder} of the test running, or of the suite when it is the
 * suite that runs something itself. Outside the runner it keeps nothing.
 *
 * @stability unstable
 * @category recording
 * @since 4.3.0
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
 * @since 4.3.0
 */
export const record = <V>(annotation: TestAnnotation<V>, value: V): Effect.Effect<void> =>
  Effect.contextWith((context: Context.Context<never>) => {
    Context.get(context, CurrentRecorder).record(annotation, value)
    return Effect.void
  })

/**
 * The tags of a test (the `tags` options of it and its suites), without duplicates, rendered as
 * `#unit #db`.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const tagged: TestAnnotation<ReadonlyArray<string>> = make("effect/testing/Tagged", {
  schema: Schema.Array(Schema.String),
  initial: [],
  combine: (a, b) => b.length === 0 ? a : Array.from(new Set([...a, ...b])),
  render: (tags) => tags.length === 0 ? undefined : tags.map((tag) => `#${tag}`).join(" ")
})

/**
 * The seed of the random generator a test drew values from (`TestRandom`),
 * the last one recorded; `undefined` when it drew none. A `seed` option
 * draws the same values again. Rendered as `seed 1234`.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const seed: TestAnnotation<number | undefined> = make("effect/testing/Seed", {
  schema: Schema.UndefinedOr(Schema.Number),
  initial: undefined,
  combine: (a, b) => b ?? a,
  render: (seed) => seed === undefined ? undefined : `seed ${seed}`
})

/**
 * Schema for a fiber a file started that is still alive when it ends
 * ({@link Leaks}).
 *
 * **Details**
 *
 * - `id`: the fiber's id, as its log entries have it.
 * - `state`: `Running`, `Blocked` on something the program completes, or
 *   `Pending` on something outside it (I/O, a live timer, a promise), as
 *   `FiberDiagnostics` sees it.
 * - `name`: its innermost `Effect.fn` frame, when it has one.
 * - `blockedOn`: what a `Blocked` fiber waits on, as text.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const LeakedFiber = Schema.Struct({
  id: Schema.Number,
  state: Schema.Literals(["Running", "Blocked", "Pending"]),
  name: Schema.optionalKey(Schema.String),
  blockedOn: Schema.optionalKey(Schema.String)
})

/**
 * A fiber a file started that is still alive when it ends.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export interface LeakedFiber extends Schema.Schema.Type<typeof LeakedFiber> {}

/**
 * Schema for what a file left open when it ended ({@link leaks}).
 *
 * **Details**
 *
 * - `resources`: the types of the resources its worker had open, such as
 *   timers and sockets, one entry per resource, that were not open before
 *   the file started, as the worker's platform names them
 *   (`TestRpc.ActiveResources`).
 * - `fibers`: the fibers its specs started that are still alive
 *   ({@link LeakedFiber}), after they had a few turns of the scheduler to
 *   end (`FiberDiagnostics.settle`).
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const Leaks = Schema.Struct({
  resources: Schema.Array(Schema.String),
  fibers: Schema.Array(LeakedFiber)
})

/**
 * What a file left open when it ended.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export interface Leaks extends Schema.Schema.Type<typeof Leaks> {}

/**
 * What a file left open when it ended ({@link Leaks}), recorded on its root
 * suite (`TestEvent.SuiteEnded`) by its worker: the resources its platform
 * has open (`TestRpc.ActiveResources`) and the fibers still alive. A
 * warning: the file fails for it only when its run asks
 * (`TestExecutor.RunOptions`, `failOnLeaks`). Rendered as
 * `left open: 2 × Timeout, fiber #12 poll (waits outside the program)`.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const leaks: TestAnnotation<Leaks> = make("effect/testing/Leaks", {
  schema: Leaks,
  initial: { resources: [], fibers: [] },
  combine: (a, b) => ({ resources: [...a.resources, ...b.resources], fibers: [...a.fibers, ...b.fibers] }),
  render: (leaks) =>
    leaks.resources.length === 0 && leaks.fibers.length === 0
      ? undefined
      : `left open: ${InternalLeaks.describe(leaks)}`
})
