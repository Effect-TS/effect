/** @internal */
import * as Cause from "../../Cause.ts"
import type * as Context from "../../Context.ts"
import * as Hex from "../../encoding/Hex.ts"
import type * as Exit from "../../Exit.ts"
import * as Option from "../../Option.ts"
import * as Tracer from "../../Tracer.ts"
import type { ExtractTag } from "../../Types.ts"
import { entriesToAttributes } from "../OtlpResource.ts"
import type { KeyValue } from "../OtlpResource.ts"
import type { OtlpSpan } from "../OtlpTracer.ts"
import * as OtlpError from "./otlpError.ts"

/** @internal */
export class SpanImpl implements Tracer.Span {
  readonly _tag = "Span"
  readonly name: string
  readonly parent: Option.Option<Tracer.AnySpan>
  readonly annotations: Context.Context<never>
  readonly links: Array<Tracer.SpanLink>
  readonly kind: Tracer.SpanKind
  readonly sampled: boolean
  readonly export: ((span: SpanImpl) => void) | undefined
  status: Tracer.SpanStatus
  _traceId: string | undefined = undefined
  _spanId: string | undefined = undefined
  _attributes: Map<string, unknown> | undefined = undefined
  _events: Array<[name: string, startTime: bigint, attributes: Record<string, unknown> | undefined]> | undefined =
    undefined

  constructor(
    options: {
      readonly name: string
      readonly parent: Option.Option<Tracer.AnySpan>
      readonly annotations: Context.Context<never>
      readonly links: Array<Tracer.SpanLink>
      readonly startTime: bigint
      readonly kind: Tracer.SpanKind
      readonly sampled: boolean
    },
    exportFn?: (span: SpanImpl) => void,
    isSampled?: (span: SpanImpl) => boolean
  ) {
    this.name = options.name
    this.parent = options.parent
    this.annotations = options.annotations
    this.links = options.links
    this.kind = options.kind
    this.export = exportFn
    this.sampled = options.sampled && (isSampled === undefined || isSampled(this))
    this.status = {
      _tag: "Started",
      startTime: options.startTime
    }
  }

  get traceId(): string {
    return this._traceId ??= Option.isSome(this.parent) ? this.parent.value.traceId : Hex.random(32)
  }

  get spanId(): string {
    return this._spanId ??= Hex.random(16)
  }

  get attributes(): Map<string, unknown> {
    return this._attributes ??= new Map()
  }

  get events(): Array<[name: string, startTime: bigint, attributes: Record<string, unknown> | undefined]> {
    return this._events ??= []
  }

  end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    if (finishSpan(this, endTime, exit)) this.export?.(this)
  }

  attribute(key: string, value: unknown): void {
    if (this.status._tag === "Ended") return
    this.attributes.set(key, value)
  }

  event(name: string, startTime: bigint, attributes?: Record<string, unknown>): void {
    if (this.status._tag === "Ended") return
    this.events.push([name, startTime, attributes])
  }

  addLinks(links: ReadonlyArray<Tracer.SpanLink>): void {
    if (this.status._tag === "Ended") return
    // oxlint-disable-next-line no-restricted-syntax
    this.links.push(...links)
  }
}

// Finish exactly once, independently of whether this capture needs an
// exported record. Observers still see an ended span when it is discarded.
/** @internal */
export const finishSpan = (span: SpanImpl, endTime: bigint, exit: Exit.Exit<unknown, unknown>): boolean => {
  if (span.status._tag === "Ended") return false
  span.status = { _tag: "Ended", startTime: span.status.startTime, endTime, exit }
  return true
}

/** @internal */
export const makeOtlpSpan = (
  self: SpanImpl,
  prepareCause?: (cause: Cause.Cause<unknown>) => Cause.Cause<unknown>
): OtlpSpan => {
  const status = self.status as ExtractTag<Tracer.SpanStatus, "Ended">
  const attributes = self._attributes === undefined ? [] : entriesToAttributes(self._attributes)
  const events: OtlpSpan["events"] = []
  if (self._events !== undefined) {
    for (let i = 0; i < self._events.length; i++) {
      const [name, startTime, attributes] = self._events[i]
      events.push({
        name,
        timeUnixNano: String(startTime),
        attributes: attributes
          ? entriesToAttributes(Object.entries(attributes))
          : [],
        droppedAttributesCount: 0
      })
    }
  }
  let otelStatus: OtlpSpan["status"]

  const cause = status.exit._tag === "Failure" ? Tracer.causeWithoutIgnoredErrors(status.exit.cause) : undefined
  if (cause === undefined) {
    otelStatus = { code: StatusCode.Unset }
  } else if (Cause.hasInterruptsOnly(cause)) {
    otelStatus = { code: StatusCode.Unset }
    attributes.push({
      key: "effect.fiber.interrupted",
      value: { boolValue: true }
    })
  } else {
    const errors = Cause.prettyErrors(prepareCause ? prepareCause(cause) : cause, {
      includeCauseInStack: true
    })
    otelStatus = errors.length > 0
      ? { code: StatusCode.Error, message: errors[0].message }
      : { code: StatusCode.Unset }
    for (const error of errors) {
      const exceptionAttributes: Array<KeyValue> = [
        {
          "key": "exception.type",
          "value": {
            "stringValue": error.name
          }
        },
        {
          "key": "exception.message",
          "value": {
            "stringValue": error.message
          }
        },
        {
          "key": "exception.stacktrace",
          "value": {
            "stringValue": error.stack ?? "No stack trace available"
          }
        }
      ]
      const reason = OtlpError.reasonTag(error)
      if (reason !== undefined) {
        exceptionAttributes.push({ key: OtlpError.reasonAttribute, value: { stringValue: reason } })
      }
      events.push({
        name: "exception",
        timeUnixNano: String(status.endTime),
        droppedAttributesCount: 0,
        attributes: exceptionAttributes
      })
    }
  }

  const links: OtlpSpan["links"] = []
  for (let i = 0; i < self.links.length; i++) {
    const link = self.links[i]
    links.push({
      traceId: link.span.traceId.padStart(32, "0"),
      spanId: link.span.spanId,
      attributes: entriesToAttributes(Object.entries(link.attributes)),
      droppedAttributesCount: 0
    })
  }

  return {
    traceId: self.traceId.padStart(32, "0"),
    spanId: self.spanId,
    parentSpanId: Option.isSome(self.parent) ? self.parent.value.spanId : undefined,
    name: self.name,
    kind: SpanKind[self.kind],
    startTimeUnixNano: String(status.startTime),
    endTimeUnixNano: String(status.endTime),
    attributes,
    droppedAttributesCount: 0,
    events,
    droppedEventsCount: 0,
    status: otelStatus,
    links,
    droppedLinksCount: 0
  }
}

export const StatusCode = {
  Unset: 0,
  Ok: 1,
  Error: 2
} as const

const SpanKind = {
  unspecified: 0,
  internal: 1,
  server: 2,
  client: 3,
  producer: 4,
  consumer: 5
} as const
