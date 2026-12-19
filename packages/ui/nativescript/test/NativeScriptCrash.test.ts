import * as NativeScriptCrash from "@effect/ui-nativescript/NativeScriptCrash"
import { describe, expect, it } from "vitest"

const at = () => new Date("2026-11-26T00:00:00.000Z")

describe("NativeScriptCrash", () => {
  it("reports an Error, an object with a message, and any other value", () => {
    const error = new Error("broken")
    expect(NativeScriptCrash.buildCrashReport(error, "App", at)).toEqual({
      title: "App encountered an error",
      message: "broken",
      stack: error.stack,
      componentName: "App",
      timestamp: "2026-11-26T00:00:00.000Z"
    })
    expect(NativeScriptCrash.buildCrashReport({ message: "plain" }, "App", at)).toMatchObject({
      message: "plain",
      stack: "plain"
    })
    expect(NativeScriptCrash.buildCrashReport(undefined, "App", at)).toMatchObject({
      message: "Unknown error",
      stack: "Unknown error"
    })
    expect(NativeScriptCrash.buildCrashReport(42).componentName).toBe("EffectUIApp")
  })

  it("formats a report as plain text", () => {
    const report = NativeScriptCrash.buildCrashReport(new Error("broken"), "App", at)
    expect(NativeScriptCrash.formatCrashText({ ...report, stack: "at line 1" })).toBe(
      [
        "[App] App encountered an error",
        "Time: 2026-11-26T00:00:00.000Z",
        "Message: broken",
        "",
        "Stack / Cause:",
        "at line 1"
      ].join("\n")
    )
  })

  it("draws the NativeScript fallback with stackLayout, label and button", () => {
    interface Node {
      readonly tag: string
      readonly calls: Array<[string, ReadonlyArray<unknown>]>
    }
    const builder = (tag: string): unknown => {
      const node: Node = { tag, calls: [] }
      const chain: Record<string, unknown> = new Proxy(node as unknown as Record<string, unknown>, {
        get: (target, key) =>
          key in target
            ? target[key as string]
            : (...args: ReadonlyArray<unknown>) => {
              node.calls.push([key as string, args])
              return chain
            }
      })
      return chain
    }
    const h = new Proxy({}, { get: (_, tag) => builder(String(tag)) })
    let copied = ""
    let restarted = 0

    const root = NativeScriptCrash.makeNativeScriptCrashFallback({
      onCopy: (text) => {
        copied = text
      },
      onRestart: () => {
        restarted += 1
      }
    })(new Error("broken"), h) as Node

    expect(root.tag).toBe("scrollView")
    const stack = (root.calls.find(([name]) => name === "children")![1] as ReadonlyArray<Node>)[0]!
    expect(stack.tag).toBe("stackLayout")
    const children = stack.calls.find(([name]) => name === "children")![1] as ReadonlyArray<Node>
    expect(children.map((child) => child.tag)).toEqual(["label", "label", "label", "button", "button"])
    expect(children[0]!.calls[0]).toEqual(["text", ["NativeEffectApp encountered an error"]])
    const tap = (node: Node) => (node.calls.find(([name]) => name === "prop")![1][1] as () => void)()
    tap(children[3]!)
    tap(children[4]!)
    expect(copied).toContain("Message: broken")
    expect(restarted).toBe(1)
  })
})
