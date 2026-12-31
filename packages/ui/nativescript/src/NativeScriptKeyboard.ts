/**
 * The software keyboard: its height and phase as a Subscription, a Command
 * that hides it, and the spacing that docks a composer bar above it.
 *
 * **Details**
 *
 * `Keyboard` is a service, so components stay host-agnostic and tests
 * drive it with `TestKeyboard`. {@link layer} implements it with no plugins:
 *
 * - On iOS it observes `UIKeyboardWillChangeFrameNotification` and
 *   `UIKeyboardWillHideNotification`, and reports the keyboard's height in
 *   points and the animation's duration.
 * - On Android it reads the IME inset with `WindowInsetsCompat.Type.ime()` on
 *   the activity's decor view, in device-independent pixels, with a
 *   `durationMs` of 220. It replaces any `OnApplyWindowInsetsListener` already
 *   set on the decor view while the Stream runs.
 *
 * Changes start at the first `changes` subscriber, so `current` reads
 * `initialKeyboardState` until then.
 *
 * **Example** (A composer that follows the keyboard)
 *
 * ```ts
 * import { NativeScriptKeyboard } from "@effect/ui-nativescript"
 * import { Schema } from "effect"
 * import { UiSchema } from "effect/ui"
 * import { Html } from "effect/ui/html"
 *
 * const Message = UiSchema.TaggedEnum({
 *   KeyboardChanged: { height: Schema.Number, visible: Schema.Boolean },
 *   PressedDone: {}
 * })
 *
 * const Composer = Html.component({
 *   name: "Composer",
 *   model: Schema.Struct({ height: Schema.Number, visible: Schema.Boolean }),
 *   message: Message
 * }).make({
 *   init: () => ({ height: 0, visible: false }),
 *   subscriptions: () => [
 *     NativeScriptKeyboard.watchKeyboard(({ height, visible }) => Message.KeyboardChanged({ height, visible }))
 *   ],
 *   update: {
 *     KeyboardChanged: ($, { height, visible }) => $.evolve({ height, visible }),
 *     PressedDone: ($) => $.run(NativeScriptKeyboard.DismissKeyboard.make())
 *   },
 *   view: (h, model) => {
 *     const { marginBottom } = NativeScriptKeyboard.dockedComposerStyle({ ...model, durationMs: 0, phase: "visible" })
 *     return h.div.style({ marginBottom: `${marginBottom}px` }).children(
 *       h.button.on("click", Message.PressedDone()).children("Done")
 *     )
 *   }
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Subscription from "effect/ui/Subscription"
import { apple, isAndroid, isApple } from "./internal/platform.ts"
import {
  type AndroidActivityLike,
  type AndroidInputMethodManagerLike,
  androidKit,
  appleKit,
  type NSNotificationLike
} from "./internal/platformKit.ts"

/**
 * Where the keyboard is in its show and hide animations.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const KeyboardPhase = Schema.Literals(["hidden", "showing", "visible", "hiding"])

/**
 * Where the keyboard is in its show and hide animations.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type KeyboardPhase = typeof KeyboardPhase.Type

/**
 * The keyboard's state: whether it shows, its height, and how long its
 * animation takes.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const KeyboardState = Schema.Struct({
  visible: Schema.Boolean,
  height: Schema.Number,
  durationMs: Schema.Number,
  phase: KeyboardPhase
})

/**
 * The keyboard's state: whether it shows, its height, and how long its
 * animation takes.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type KeyboardState = typeof KeyboardState.Type

/**
 * The hidden keyboard.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.0
 */
export const initialKeyboardState: KeyboardState = {
  visible: false,
  height: 0,
  durationMs: 0,
  phase: "hidden"
}

/**
 * What the `Keyboard` service provides.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface KeyboardServiceShape {
  /** The latest state. */
  readonly current: Effect.Effect<KeyboardState>
  /** Each change to the state. */
  readonly changes: Stream.Stream<KeyboardState>
  /** Hides the keyboard. */
  readonly dismiss: Effect.Effect<void>
}

/**
 * The keyboard's state, its changes, and a way to hide it.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export class Keyboard extends Context.Service<Keyboard, KeyboardServiceShape>()(
  "@effect/ui-nativescript/NativeScriptKeyboard/Keyboard"
) {}

/**
 * A Command that hides the keyboard. Provide `DismissKeyboard.layer`, which
 * requires `Keyboard`.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export class DismissKeyboard extends Command.Service<DismissKeyboard>()(
  "@effect/ui-nativescript/NativeScriptKeyboard/DismissKeyboard",
  { args: {}, success: Component.Noop }
) {
  /**
   * Runs the Command with `Keyboard`'s `dismiss`.
   *
   * @since 4.2.0
   */
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const keyboard = yield* Keyboard
      return () => keyboard.dismiss.pipe(Effect.as(Component.noop))
    })
  )
}

/**
 * A Subscription that sends `toMessage`'s message for each keyboard change.
 *
 * @stability experimental
 * @category subscriptions
 * @since 4.2.0
 */
export const watchKeyboard = <Msg>(
  toMessage: (state: KeyboardState) => Msg
): Subscription.Subscription<Msg, Keyboard> =>
  Subscription.make(
    "@effect/ui-nativescript/NativeScriptKeyboard/watchKeyboard",
    Stream.unwrap(
      Effect.gen(function*() {
        const keyboard = yield* Keyboard
        return Stream.map(keyboard.changes, toMessage)
      })
    )
  )

/**
 * The bottom margin and padding that keep a composer bar above the
 * keyboard, or `restingBottomInset` above the bottom edge while it's hidden.
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const dockedComposerStyle = (
  state: KeyboardState,
  restingBottomInset = 12
): { readonly marginBottom: number; readonly paddingBottom: number } => ({
  marginBottom: state.visible ? Math.max(0, Math.round(state.height)) : restingBottomInset,
  paddingBottom: state.visible ? 8 : 12
})

const hidden = (durationMs: number): KeyboardState => ({ visible: false, height: 0, durationMs, phase: "hidden" })

const dismissNative: Effect.Effect<void> = Effect.suspend(() => {
  if (isApple()) {
    return Effect.sync(() => {
      try {
        apple().UIApplication.sharedApplication.sendActionToFromForEvent("resignFirstResponder", null, null, null)
      } catch {
        // No native window to resign, such as before the app has launched.
      }
    })
  }
  if (isAndroid()) {
    return Effect.tryPromise(async () => {
      const { Application, Utils } = await import("@nativescript/core")
      const activity = (Application.android?.foregroundActivity ?? Application.android?.startActivity) as
        | AndroidActivityLike
        | undefined
      const focus = activity?.getCurrentFocus?.()
      const context = Utils.android.getApplicationContext() as
        | { getSystemService(name: string): unknown }
        | undefined
      const imm = context?.getSystemService(
        androidKit().android.content.Context.INPUT_METHOD_SERVICE
      ) as AndroidInputMethodManagerLike | null | undefined
      if (focus && imm) imm.hideSoftInputFromWindow(focus.getWindowToken(), 0)
    }).pipe(Effect.ignore)
  }
  return Effect.void
})

const appleViewportHeight = (): number => {
  const ui = appleKit()
  const scenes = ui.UIApplication.sharedApplication.connectedScenes?.allObjects
  if (scenes) {
    for (let i = 0; i < scenes.count; i++) {
      const windows = scenes.objectAtIndex(i).windows
      if (!windows) continue
      for (let j = 0; j < windows.count; j++) {
        const win = windows.objectAtIndex(j)
        if (win.isKeyWindow) return win.bounds.size.height
      }
    }
  }
  return ui.UIApplication.sharedApplication.keyWindow?.bounds.size.height ?? ui.UIScreen.mainScreen.bounds.size.height
}

const appleDurationMs = (notification: NSNotificationLike): number => {
  const ui = appleKit()
  const duration = notification.userInfo?.objectForKey(ui.UIKeyboardAnimationDurationUserInfoKey) as
    | { readonly doubleValue: number }
    | null
    | undefined
  return duration ? Math.round(duration.doubleValue * 1000) : 250
}

const watchApple = (push: (state: KeyboardState) => void) =>
  Effect.gen(function*() {
    const ui = appleKit()
    const center = ui.NSNotificationCenter.defaultCenter
    let lastVisible = false
    let lastHeight = 0
    const emit = (next: KeyboardState) => {
      if (next.visible === lastVisible && next.height === lastHeight) return
      lastVisible = next.visible
      lastHeight = next.height
      push(next)
    }
    const onFrameChange = (notification: NSNotificationLike) => {
      try {
        const info = notification.userInfo
        const end = info?.objectForKey(ui.UIKeyboardFrameEndUserInfoKey) as
          | { readonly CGRectValue: { readonly origin: { readonly y: number } } }
          | null
          | undefined
        const viewportHeight = appleViewportHeight()
        const height = end ? Math.max(0, Math.round(viewportHeight - end.CGRectValue.origin.y)) : 0
        emit({
          visible: height > 0,
          height,
          durationMs: appleDurationMs(notification),
          phase: height > 0 ? "visible" : "hidden"
        })
      } catch {
        // A notification without the frame keys is ignored.
      }
    }
    const frameObserver = center.addObserverForNameObjectQueueUsingBlock(
      ui.UIKeyboardWillChangeFrameNotification,
      null,
      ui.NSOperationQueue.mainQueue,
      onFrameChange
    )
    const hideObserver = center.addObserverForNameObjectQueueUsingBlock(
      ui.UIKeyboardWillHideNotification,
      null,
      ui.NSOperationQueue.mainQueue,
      (notification) => emit(hidden(appleDurationMs(notification)))
    )
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        center.removeObserver(frameObserver)
        center.removeObserver(hideObserver)
      })
    )
  })

const watchAndroid = (push: (state: KeyboardState) => void) =>
  Effect.gen(function*() {
    const { Application, Utils } = yield* Effect.promise(() => import("@nativescript/core"))
    const activity = (Application.android?.foregroundActivity ?? Application.android?.startActivity) as
      | AndroidActivityLike
      | undefined
    const decorView = activity?.getWindow?.()?.getDecorView?.()
    const kit = androidKit()
    const androidx = kit.androidx
    const observer = decorView?.getViewTreeObserver?.()
    const OnGlobalLayoutListener = kit.android.view.ViewTreeObserver?.OnGlobalLayoutListener
    if (!decorView || !androidx || !observer || !OnGlobalLayoutListener) return
    const { ViewCompat, WindowInsetsCompat } = androidx.core.view
    let lastVisible = false
    let lastHeight = 0
    // Observe layout passes non-destructively so we never replace @nativescript/core's
    // edge-to-edge OnApplyWindowInsetsListener on the decor view.
    const listener = new OnGlobalLayoutListener({
      onGlobalLayout() {
        try {
          const insets = ViewCompat.getRootWindowInsets?.(decorView)
          if (!insets) return
          const ime = WindowInsetsCompat.Type.ime()
          const visible = insets.isVisible(ime)
          const imeBottom = visible ? insets.getInsets(ime).bottom : 0
          const navType = WindowInsetsCompat.Type.navigationBars?.()
          const navBottom = visible && navType !== undefined ? insets.getInsets(navType).bottom : 0
          const rawHeight = Math.max(0, imeBottom - navBottom)
          const height = visible
            ? Math.max(0, Math.round(Utils.layout.toDeviceIndependentPixels(rawHeight)))
            : 0
          if (visible === lastVisible && height === lastHeight) return
          lastVisible = visible
          lastHeight = height
          push({ visible, height, durationMs: 220, phase: visible ? "visible" : "hidden" })
        } catch {
          // Insets that can't be read leave the state as it was.
        }
      }
    })
    observer.addOnGlobalLayoutListener(listener)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        try {
          decorView.getViewTreeObserver?.()?.removeOnGlobalLayoutListener(listener)
        } catch {
          // ViewTreeObserver is no longer alive.
        }
      })
    )
  })

/**
 * Provides `Keyboard` from the iOS and Android keyboards. Elsewhere,
 * `changes` sends nothing and `dismiss` does nothing.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer: Layer.Layer<Keyboard> = Layer.sync(Keyboard, () => {
  let latest = initialKeyboardState
  const changes = Stream.callback<KeyboardState>((queue) => {
    const push = (next: KeyboardState) => {
      latest = next
      Queue.offerUnsafe(queue, next)
    }
    if (isApple()) return watchApple(push)
    if (isAndroid()) return watchAndroid(push)
    return Effect.void
  })
  return {
    current: Effect.sync(() => latest),
    changes,
    dismiss: dismissNative
  }
})
