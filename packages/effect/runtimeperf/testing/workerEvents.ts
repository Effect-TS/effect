import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import assert from "node:assert/strict"
import * as WorkerEvents from "../../src/testing/internal/workerEvents.ts"

const batch = (kind: "passed" | "mixed" | "split") => {
  const events = Array.from({ length: 64 }, (_, i) => {
    const id = String(i)
    const labels = ["suite", "case " + i]
    const started = 1700000000000 + i
    if (kind === "mixed" && i % 4 === 0) {
      return { _tag: "TestStarted", id, labels, timestamp: started, annotations: { trace: "keep" } } as const
    }
    if (kind === "split") {
      // Each response starts with the previous pass's end and finishes
      // with the next start. Neither can be packed in this response.
      if (i % 4 === 3) return { _tag: "TestStarted", id, labels, timestamp: started, annotations: {} } as const
      if (i % 4 === 0) {
        return {
          _tag: "TestEnded",
          id,
          labels,
          timestamp: started + 1,
          annotations: {},
          duration: Duration.nanos(BigInt(i + 1)),
          result: { _tag: "Succeeded" },
          attempts: []
        } as const
      }
    }
    return { _tag: "Passed", id, labels, started, ended: started + 1, duration: Duration.nanos(BigInt(i + 1)) } as const
  })
  assert.ok(Arr.isArrayNonEmpty(events))
  const wire = events.map((event, i) =>
    event._tag !== "TestStarted" ? { ...event, duration: { _tag: "Nanos", value: String(i + 1) } } : event
  )
  const codec = Schema.toCodecJson(Schema.NonEmptyArray(WorkerEvents.Event))
  return { codec, events, wire }
}

const decode = (kind: "passed" | "mixed" | "split") => {
  const { codec, events, wire } = batch(kind)
  const run = Schema.decodeUnknownEffect(codec)
  return {
    run: () => Effect.runSync(run(wire)),
    validate: (result: unknown) => assert.deepEqual(result, events)
  }
}

export const decodePassed = () => decode("passed")
export const decodeMixed = () => decode("mixed")
export const decodeSplit = () => decode("split")

const encode = (kind: "passed" | "split") => {
  const { codec, events, wire } = batch(kind)
  const run = Schema.encodeEffect(codec)
  return {
    run: () => Effect.runSync(run(events)),
    validate: (result: unknown) => assert.deepEqual(result, wire)
  }
}

export const encodePassed = () => encode("passed")
export const encodeSplit = () => encode("split")

// The first response describes every test, including its declaration site.
const discovered = () => {
  const children = Array.from({ length: 64 }, (_, i) => ({
    _tag: "Test" as const,
    id: String(i),
    labels: ["suite", "case " + i],
    selected: i % 4 !== 0,
    annotations: {},
    settings: {},
    location: { file: "cases.etest.ts", line: i + 1, column: 2 }
  }))
  const events = [{
    _tag: "Discovered",
    timestamp: 1700000000000,
    root: { _tag: "Suite", id: "suite", labels: ["suite"], selected: true, children }
  }] as const
  const codec = Schema.toCodecJson(Schema.NonEmptyArray(WorkerEvents.Event))
  const wire = Schema.encodeSync(Schema.toCodecJson(Schema.NonEmptyArray(WorkerEvents.Standard)))(events)
  return { codec, events, wire }
}

export const decodeDiscovered = () => {
  const { codec, events, wire } = discovered()
  const run = Schema.decodeUnknownEffect(codec)
  return {
    run: () => Effect.runSync(run(wire)),
    validate: (result: unknown) => assert.deepEqual(result, events)
  }
}

export const encodeDiscovered = () => {
  const { codec, events, wire } = discovered()
  const run = Schema.encodeEffect(codec)
  return {
    run: () => Effect.runSync(run(events)),
    validate: (result: unknown) => assert.deepEqual(result, wire)
  }
}
