import * as NativeScriptKeyboard from "@effect/ui-nativescript/NativeScriptKeyboard"
import * as TestKeyboard from "@effect/ui-nativescript/testing/TestKeyboard"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it, vi } from "vitest"

const shown = { visible: true, height: 336, durationMs: 250, phase: "visible" } as const

describe("NativeScriptKeyboard", { concurrent: false }, () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("docks a composer above the keyboard or the resting inset", () => {
    expect(NativeScriptKeyboard.dockedComposerStyle(shown)).toEqual({ marginBottom: 336, paddingBottom: 8 })
    expect(NativeScriptKeyboard.dockedComposerStyle(NativeScriptKeyboard.initialKeyboardState)).toEqual({
      marginBottom: 12,
      paddingBottom: 12
    })
    expect(NativeScriptKeyboard.dockedComposerStyle(NativeScriptKeyboard.initialKeyboardState, 34).marginBottom).toBe(
      34
    )
  })

  it("TestKeyboard tracks the state and hides on dismiss", async () => {
    const keyboard = TestKeyboard.make()
    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const service = yield* NativeScriptKeyboard.Keyboard
        keyboard.emit(shown)
        const current = yield* service.current
        yield* service.dismiss
        yield* service.dismiss
        return { current, after: yield* service.current }
      }).pipe(Effect.provide(keyboard.layer))
    )
    expect(result.current).toEqual(shown)
    expect(result.after).toEqual({ visible: false, height: 0, durationMs: 0, phase: "hidden" })
    expect(keyboard.dismissCount()).toBe(2)
  })

  it("follows UIKit keyboard notifications on iOS and removes its observers", async () => {
    const blocks = new Map<string, (notification: unknown) => void>()
    const removed: Array<unknown> = []
    const resigned: Array<string> = []
    vi.stubGlobal("__APPLE__", true)
    vi.stubGlobal("NSNotificationCenter", {
      defaultCenter: {
        addObserverForNameObjectQueueUsingBlock: (
          name: string,
          _object: unknown,
          _queue: unknown,
          block: (notification: unknown) => void
        ) => {
          blocks.set(name, block)
          return `observer:${name}`
        },
        removeObserver: (observer: unknown) => removed.push(observer)
      }
    })
    vi.stubGlobal("NSOperationQueue", { mainQueue: "main" })
    vi.stubGlobal("UIScreen", { mainScreen: { bounds: { origin: { x: 0, y: 0 }, size: { width: 390, height: 844 } } } })
    vi.stubGlobal("UIKeyboardWillChangeFrameNotification", "change")
    vi.stubGlobal("UIKeyboardWillHideNotification", "hide")
    vi.stubGlobal("UIKeyboardFrameEndUserInfoKey", "frame")
    vi.stubGlobal("UIKeyboardAnimationDurationUserInfoKey", "duration")
    vi.stubGlobal("UIApplication", {
      sharedApplication: { sendActionToFromForEvent: (action: string) => resigned.push(action) }
    })

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const keyboard = yield* NativeScriptKeyboard.Keyboard
          const fiber = yield* keyboard.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped)
          yield* Effect.yieldNow
          const userInfo = new Map<string, unknown>([
            ["frame", { CGRectValue: { origin: { y: 508 } } }],
            ["duration", { doubleValue: 0.25 }]
          ])
          blocks.get("change")!({ userInfo: { objectForKey: (key: string) => userInfo.get(key) } })
          const current = yield* keyboard.current
          blocks.get("hide")!({ userInfo: null })
          yield* keyboard.dismiss
          return { changes: yield* Fiber.join(fiber), current }
        }).pipe(Effect.provide(NativeScriptKeyboard.layer))
      )
    )

    expect(result.current).toEqual(shown)
    expect(result.changes).toEqual([shown, { visible: false, height: 0, durationMs: 250, phase: "hidden" }])
    expect(removed).toEqual(["observer:change", "observer:hide"])
    expect(resigned).toEqual(["resignFirstResponder"])
  })

  it("does nothing off device", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const keyboard = yield* NativeScriptKeyboard.Keyboard
        yield* keyboard.dismiss
        return {
          changes: yield* Stream.runCollect(keyboard.changes.pipe(Stream.interruptWhen(Effect.void))),
          current: yield* keyboard.current
        }
      }).pipe(Effect.provide(NativeScriptKeyboard.layer))
    )
    expect(result.current).toEqual(NativeScriptKeyboard.initialKeyboardState)
    expect(result.changes).toEqual([])
  })
})
