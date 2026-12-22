import * as Context from "../Context.ts"
import type { ErrorReporter } from "../ErrorReporter.ts"
import type { Fiber } from "../Fiber.ts"
import { constTrue, constUndefined } from "../Function.ts"
import type { MemoMap } from "../Layer.ts"
import type { LogLevel, Severity } from "../LogLevel.ts"
import type { ReadonlyRecord } from "../Record.ts"
import type { StackFrame } from "../References.ts"
import type { SpanLink } from "../Tracer.ts"
import {
  CurrentLogLevelKey,
  CurrentStackFrameKey,
  defaultCurrentLogLevel,
  defaultMinimumLogLevel,
  defaultTracerEnabled,
  MinimumLogLevelKey,
  TracerEnabledKey
} from "./fiberCachedKeys.ts"

/** @internal */
export const CurrentErrorReporters = Context.Reference<ReadonlySet<ErrorReporter>>(
  "effect/ErrorReporter/CurrentErrorReporters",
  { defaultValue: () => new Set() }
)

/** @internal */
export const CurrentStackFrame: Context.Reference<StackFrame | undefined> = Context.Reference<StackFrame | undefined>(
  CurrentStackFrameKey,
  { defaultValue: constUndefined }
)

/**
 * The nearest `Layer.launch`. While constructing a layer, compare `memoMap` with
 * `Layer.CurrentMemoMap` to tell whether the layer is part of its build. Fibers
 * that the application starts inherit both, so the comparison means nothing
 * outside a layer constructor.
 *
 * @internal
 */
export const CurrentLaunch = Context.Reference<
  { readonly fiber: Fiber<unknown, unknown>; readonly memoMap: MemoMap } | undefined
>("effect/Layer/CurrentLaunch", { defaultValue: constUndefined })

/** @internal */
export const TracerEnabled: Context.Reference<boolean> = Context.Reference<boolean>(TracerEnabledKey, {
  defaultValue: () => defaultTracerEnabled
})

/** @internal */
export const TracerTimingEnabled = Context.Reference<boolean>("effect/References/TracerTimingEnabled", {
  defaultValue: constTrue
})

/** @internal */
export const TracerSpanAnnotations = Context.Reference<ReadonlyRecord<string, unknown>>(
  "effect/References/TracerSpanAnnotations",
  { defaultValue: () => ({}) }
)

/** @internal */
export const TracerSpanLinks = Context.Reference<ReadonlyArray<SpanLink>>("effect/References/TracerSpanLinks", {
  defaultValue: () => []
})

/** @internal */
export const CurrentLogAnnotations = Context.Reference<ReadonlyRecord<string, unknown>>(
  "effect/References/CurrentLogAnnotations",
  { defaultValue: () => ({}) }
)

/** @internal */
export const CurrentLogLevel: Context.Reference<Severity> = Context.Reference<Severity>(CurrentLogLevelKey, {
  defaultValue: () => defaultCurrentLogLevel
})

/** @internal */
export const MinimumLogLevel: Context.Reference<LogLevel> = Context.Reference<LogLevel>(MinimumLogLevelKey, {
  defaultValue: () => defaultMinimumLogLevel
})

/** @internal */
export const UnhandledLogLevel: Context.Reference<Severity | undefined> = Context.Reference(
  "effect/References/UnhandledLogLevel",
  { defaultValue: (): Severity | undefined => "Error" }
)

/** @internal */
export const CurrentLogSpans = Context.Reference<
  ReadonlyArray<[label: string, timestamp: number]>
>("effect/References/CurrentLogSpans", { defaultValue: () => [] })
