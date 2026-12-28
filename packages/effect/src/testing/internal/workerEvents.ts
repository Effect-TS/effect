/**
 * A private representation for completed passes within a single worker
 * response. Never wait for a matching end or cross an acknowledgement.
 *
 * @internal
 */
import type * as Arr from "../../Array.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import { isObject } from "../../Predicate.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaParser from "../../SchemaParser.ts"
import * as TestEvent from "../runner/TestEvent.ts"

const Passed = Schema.TaggedStruct("Passed", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  started: Schema.Number,
  ended: Schema.Number,
  duration: Schema.Duration
})

/** @internal */
export const Standard = Schema.Union([
  Passed,
  TestEvent.Discovered,
  TestEvent.SuiteStarted,
  TestEvent.SuiteEnded,
  TestEvent.SuiteFailed,
  TestEvent.TestStarted,
  TestEvent.TestEnded
])
type Event = typeof Standard.Type

const copyLabels = (input: unknown): Array<string> | undefined => {
  if (!Array.isArray(input)) return undefined
  const copy: Array<string> = []
  for (let i = 0; i < input.length; i++) {
    const label: unknown = input[i]
    if (typeof label !== "string") return undefined
    copy.push(label)
  }
  return copy
}

const isEmptyRecord = (value: unknown): boolean =>
  isObject(value) && Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === 0

// The first response can contain thousands of tests. For unannotated
// trees without settings the JSON and domain fields are identical.
// Copy only declared fields. If any child needs the standard parser,
// leave the entire tree to it so errors retain their original paths.
const plainNode = (input: unknown): typeof TestEvent.Node.Type | undefined => {
  if (!isObject(input)) return undefined
  const { id, selected, location } = input
  if (typeof id !== "string" || typeof selected !== "boolean") return undefined
  const labels = copyLabels(input.labels)
  if (labels === undefined) return undefined
  let at
  if (location !== undefined) {
    if (!isObject(location)) return undefined
    const { file, line, column } = location
    if (
      typeof file !== "string" ||
      typeof line !== "number" || !Number.isFinite(line) ||
      typeof column !== "number" || !Number.isFinite(column)
    ) return undefined
    at = { location: { file, line, column } }
  } else if ("location" in input) {
    return undefined
  }
  if (input._tag === "Test") {
    if (!isEmptyRecord(input.annotations) || !isEmptyRecord(input.settings)) return undefined
    return { _tag: "Test", id, labels, selected, annotations: {}, settings: {}, ...at }
  }
  if (input._tag !== "Suite" || !Array.isArray(input.children)) return undefined
  const children: Array<typeof TestEvent.Node.Type> = []
  for (let i = 0; i < input.children.length; i++) {
    const child = plainNode(input.children[i])
    if (child === undefined) return undefined
    children.push(child)
  }
  return { _tag: "Suite", id, labels, selected, children, ...at }
}

// The private worker channel always uses JSON codecs. Schema flips both
// parameters for encoding. Leave duration conversions (including bigint
// nanoseconds) and all diagnostics to the same parsers in both directions.
/** @internal */
export const Event = Schema.declareConstructor<Event, unknown>()(
  [Schema.suspend(() => Schema.toCodecJson(Standard)), Schema.toCodecJson(Schema.Duration)],
  ([standard, duration]) => {
    const fallback = SchemaParser.decodeUnknownEffect(standard)
    const parseDuration = SchemaParser.decodeUnknownExit(duration)
    return (input, _, options) => {
      if (!isObject(input) || options.onExcessProperty === "error") return fallback(input, options)
      if (
        input._tag === "Discovered" && !("replaces" in input) && !("regressions" in input) &&
        typeof input.timestamp === "number" && Number.isFinite(input.timestamp)
      ) {
        const root = plainNode(input.root)
        if (root !== undefined) return Effect.succeed({ _tag: "Discovered", root, timestamp: input.timestamp } as const)
      }
      if (input._tag !== "Passed") return fallback(input, options)
      const { id, started, ended } = input
      if (
        typeof id !== "string" ||
        typeof started !== "number" || !Number.isFinite(started) ||
        typeof ended !== "number" || !Number.isFinite(ended)
      ) return fallback(input, options)
      const labels = copyLabels(input.labels)
      if (labels === undefined) return fallback(input, options)
      const result = parseDuration(input.duration, options)
      if (Exit.isFailure(result)) return fallback(input, options)
      return Effect.succeed({ _tag: "Passed", id, labels, started, ended, duration: result.value } as const)
    }
  },
  { toCodecJson: () => undefined }
)

/** @internal */
export const pack = (
  events: Arr.NonEmptyReadonlyArray<TestEvent.PartialEvent>
): Arr.NonEmptyReadonlyArray<Event> => {
  let out: Array<Event> | undefined
  for (let i = 0; i < events.length; i++) {
    const start = events[i]
    const end = events[i + 1]
    if (
      start._tag === "TestStarted" && end?._tag === "TestEnded" &&
      start.id === end.id && start.labels === end.labels &&
      end.result._tag === "Succeeded" && end.attempts.length === 0 &&
      Object.keys(start.annotations).length === 0 && Object.keys(end.annotations).length === 0
    ) {
      out ??= events.slice(0, i)
      out.push({
        _tag: "Passed",
        id: start.id,
        labels: start.labels,
        started: start.timestamp,
        ended: end.timestamp,
        duration: end.duration
      })
      i++
    } else {
      out?.push(start)
    }
  }
  // Each pair contributed one event, and every other event is unchanged.
  return out === undefined ? events : out as Arr.NonEmptyArray<Event>
}

/** @internal */
export const unpack = (
  events: Arr.NonEmptyReadonlyArray<Event>
): Arr.NonEmptyReadonlyArray<TestEvent.PartialEvent> => {
  const first = events.findIndex((event) => event._tag === "Passed")
  if (first < 0) return events as Arr.NonEmptyReadonlyArray<TestEvent.PartialEvent>
  const out = events.slice(0, first) as Array<TestEvent.PartialEvent>
  for (let i = first; i < events.length; i++) {
    const event = events[i]
    if (event._tag !== "Passed") {
      out.push(event)
      continue
    }
    const { duration, ended, id, labels, started } = event
    out.push(
      { _tag: "TestStarted", id, labels, annotations: {}, timestamp: started },
      {
        _tag: "TestEnded",
        id,
        labels,
        annotations: {},
        timestamp: ended,
        duration,
        result: { _tag: "Succeeded" },
        attempts: []
      }
    )
  }
  return out as Arr.NonEmptyArray<TestEvent.PartialEvent>
}
