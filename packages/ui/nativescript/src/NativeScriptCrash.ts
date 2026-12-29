/**
 * Crash reports and recovery screens: a root's `fallback` that shows what
 * failed, with buttons to copy the details and to start again.
 *
 * **Details**
 *
 * `buildCrashReport` reads the error from an `AsyncResult.Failure`, as a
 * root's `fallback` receives it, or from any thrown value, and
 * `formatCrashText` turns the report into plain text to copy or file.
 * `makeHtmlCrashFallback` draws the screen with HTML elements, for
 * `MasonHost`, and `makeNativeScriptCrashFallback` with the NativeScript
 * vocabulary's `stackLayout`, `label` and `button`.
 *
 * The buttons call `onCopy` and `onRestart` through the hosts' native tap
 * hook, `__onNativeAction`, as a fallback has no `update` to send messages
 * to. In a browser they do nothing.
 *
 * **Example** (Recovering from a failed root)
 *
 * ```ts
 * import { MasonHost, NativeScriptCrash } from "@effect/ui-nativescript"
 * import { App } from "./App.ts"
 *
 * MasonHost.run(App, {}, {
 *   fallback: NativeScriptCrash.makeHtmlCrashFallback({
 *     componentName: "App",
 *     onCopy: (text) => console.log(text),
 *     onRestart: () => console.log("restart")
 *   })
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Cause from "effect/Cause"
import * as Schema from "effect/Schema"
import type * as Html from "effect/ui/html/Html"
import type * as View from "effect/ui/View"

/**
 * The Schema of a crash report.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const CrashReport = Schema.Struct({
  title: Schema.String,
  message: Schema.String,
  stack: Schema.String,
  componentName: Schema.String,
  timestamp: Schema.String
})

/**
 * What failed, where and when: the error's message and stack (or the
 * Cause, pretty-printed), the component, and an ISO 8601 timestamp.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type CrashReport = typeof CrashReport.Type

const errorDetails = (failure: unknown): { readonly message: string; readonly stack: string } => {
  if (Cause.isCause(failure)) {
    const pretty = Cause.pretty(failure)
    return { message: pretty.split("\n")[0] || "Unhandled Effect failure", stack: pretty }
  }
  if (failure && typeof failure === "object") {
    const result = failure as { readonly _tag?: unknown; readonly cause?: unknown }
    if (result._tag === "Failure" && Cause.isCause(result.cause)) {
      const pretty = Cause.pretty(result.cause)
      return { message: pretty.split("\n")[0] || "Unhandled Effect failure", stack: pretty }
    }
    if (failure instanceof Error) {
      return {
        message: failure.message || failure.name || "Unexpected error",
        stack: failure.stack ?? String(failure)
      }
    }
    const { message, stack } = failure as { readonly message?: unknown; readonly stack?: unknown }
    if (typeof message === "string") {
      return { message, stack: String(stack ?? message) }
    }
  }
  const text = String(failure ?? "Unknown error")
  return { message: text, stack: text }
}

/**
 * Builds a report from an `AsyncResult.Failure`, an `Error`, an object with
 * a `message`, or any other value. `now` supplies the timestamp.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const buildCrashReport = (
  failure: unknown,
  componentName = "EffectUIApp",
  now: () => Date = () => new Date()
): CrashReport => {
  const { message, stack } = errorDetails(failure)
  return {
    title: `${componentName} encountered an error`,
    message,
    stack,
    componentName,
    timestamp: now().toISOString()
  }
}

/**
 * Formats a report as plain text, for the clipboard or an issue.
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const formatCrashText = (report: CrashReport): string =>
  [
    `[${report.componentName}] ${report.title}`,
    `Time: ${report.timestamp}`,
    `Message: ${report.message}`,
    "",
    "Stack / Cause:",
    report.stack
  ].join("\n")

/**
 * Options for the fallbacks: the component name the report shows, and what
 * the Copy Diagnostics and Start Again buttons do. `onCopy` receives
 * `formatCrashText`'s text.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface CrashFallbackOptions {
  readonly componentName?: string | undefined
  readonly onCopy?: ((text: string) => void) | undefined
  readonly onRestart?: (() => void) | undefined
}

const buttonStyle = {
  color: "#ffffff",
  padding: "10px 14px",
  borderRadius: "8px",
  fontWeight: "600"
} as const

/**
 * A `fallback` for `MasonHost` roots that draws the report with HTML
 * elements. The buttons have the ids `crash-copy-btn` and
 * `crash-restart-btn`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeHtmlCrashFallback = (options?: CrashFallbackOptions | undefined) =>
(
  failure: unknown,
  h: View.WithTags<never, {}, Html.Elements>
): View.Content<never> => {
  const report = buildCrashReport(failure, options?.componentName ?? "EffectUIApp")
  const text = formatCrashText(report)
  return h.section
    .class("flex flex-col gap-3 p-4 rounded-xl")
    .style({
      display: "flex",
      flexDirection: "column",
      gap: "12px",
      padding: "16px",
      borderRadius: "12px",
      backgroundColor: "#1b1414",
      borderColor: "#ef4444",
      borderWidth: "1px",
      color: "#fef2f2"
    })
    .children(
      h.h2.style({ fontSize: "18px", fontWeight: "700", color: "#fca5a5" }).children(report.title),
      h.p.style({ fontSize: "14px", color: "#fee2e2" }).children(report.message),
      h.pre
        .style({
          fontSize: "11px",
          color: "#e5e7eb",
          backgroundColor: "#0f0c0c",
          padding: "10px",
          borderRadius: "8px"
        })
        .children(report.stack.slice(0, 600)),
      h.div
        .class("flex flex-row gap-2")
        .style({ display: "flex", flexDirection: "row", gap: "8px" })
        .children(
          h.button
            .attr("id", "crash-copy-btn")
            .style({ ...buttonStyle, backgroundColor: "#27272a" })
            .prop("__onNativeAction", () => options?.onCopy?.(text))
            .children("Copy Diagnostics"),
          h.button
            .attr("id", "crash-restart-btn")
            .style({ ...buttonStyle, backgroundColor: "#dc2626" })
            .prop("__onNativeAction", () => options?.onRestart?.())
            .children("Start Again")
        )
    )
}

/**
 * A `fallback` for roots of the NativeScript vocabulary that draws the
 * report with `stackLayout`, `label` and `button`.
 *
 * **Details**
 *
 * `h` is untyped so this module doesn't depend on the vocabulary; pass the
 * fallback straight to the host's `fallback` option.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeNativeScriptCrashFallback = (options?: CrashFallbackOptions | undefined) =>
(
  failure: unknown,
  h: any
): any => {
  const report = buildCrashReport(failure, options?.componentName ?? "NativeEffectApp")
  const text = formatCrashText(report)
  const content = h.stackLayout
    .style({
      padding: 20,
      margin: 16,
      borderRadius: 16,
      backgroundColor: "#1b1414",
      borderColor: "#ef4444",
      borderWidth: 1
    })
    .children(
      h.label
        .text(report.title)
        .textWrap(true)
        .style({ fontSize: 18, fontWeight: "700", color: "#fca5a5", marginBottom: 8 }),
      h.label
        .text(report.message)
        .textWrap(true)
        .style({ fontSize: 14, color: "#fee2e2", marginBottom: 12 }),
      h.label
        .text(report.stack.slice(0, 400))
        .textWrap(true)
        .style({
          fontSize: 11,
          color: "#d4d4d8",
          backgroundColor: "#0f0c0c",
          padding: 10,
          borderRadius: 8,
          marginBottom: 14
        }),
      h.button
        .text("Copy Diagnostics")
        .style({ backgroundColor: "#27272a", color: "#ffffff", borderRadius: 10, padding: 12, marginBottom: 8 })
        .prop("__onNativeAction", () => options?.onCopy?.(text)),
      h.button
        .text("Start Again")
        .style({ backgroundColor: "#dc2626", color: "#ffffff", borderRadius: 10, padding: 12 })
        .prop("__onNativeAction", () => options?.onRestart?.())
    )
  return h.scrollView ? h.scrollView.children(content) : content
}
