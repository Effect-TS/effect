/**
 * Animations that run on the platform's UI thread, so they keep their frame
 * rate while JavaScript is busy.
 *
 * **Details**
 *
 * - On iOS they commit to Core Animation through `UIView`'s animation
 *   methods, with a spring when `spring` is set.
 * - On Android they run as a `ViewPropertyAnimator` on the render thread,
 *   with an `OvershootInterpolator` for `spring`.
 * - Elsewhere, and when the native call fails, they fall back to the
 *   NativeScript view's own `animate`.
 *
 * `track` is a Mount that animates an element when it mounts and again each
 * time its `to` changes. `animateTo` is a Command that animates a ref'd
 * element. Both go through the `MotionDriver` service when one is provided,
 * which is how `TestMotion` records animations in tests, and otherwise
 * animate the view directly. Translations are in device-independent pixels
 * and `rotate` in degrees.
 *
 * **Example** (Sliding a card in on mount)
 *
 * ```ts
 * import { NativeScriptMotion } from "@effect/ui-nativescript"
 * import type { Html } from "effect/ui/html"
 *
 * declare const h: Html.Tags<never>
 * declare const shifted: boolean
 *
 * const card = h.div.onMount(
 *   NativeScriptMotion.track({
 *     from: { opacity: 0, translateY: 16 },
 *     to: { opacity: 1, translateX: shifted ? 120 : 0, translateY: 0 },
 *     spring: { damping: 0.65 }
 *   })
 * )
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Mount from "effect/ui/Mount"
import * as Renderer from "effect/ui/Renderer"
import { isAndroid, isApple } from "./internal/platform.ts"
import {
  androidKit,
  type AndroidViewLike,
  type AnimatableUIView,
  appleKit,
  type CGAffineTransformLike
} from "./internal/platformKit.ts"

/**
 * An animation curve.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const MotionEasing = Schema.Literals(["linear", "easeIn", "easeOut", "easeInOut"])

/**
 * An animation curve.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type MotionEasing = typeof MotionEasing.Type

/**
 * The properties an animation sets: opacity, translation in
 * device-independent pixels, uniform scale, and rotation in degrees.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const MotionTransform = Schema.Struct({
  opacity: Schema.optional(Schema.Number),
  translateX: Schema.optional(Schema.Number),
  translateY: Schema.optional(Schema.Number),
  scale: Schema.optional(Schema.Number),
  rotate: Schema.optional(Schema.Number)
})

/**
 * The properties an animation sets.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type MotionTransform = typeof MotionTransform.Type

/**
 * A spring's damping ratio, from 0 to 1, and initial velocity.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const SpringConfig = Schema.Struct({
  damping: Schema.optional(Schema.Number),
  velocity: Schema.optional(Schema.Number)
})

/**
 * A spring's damping ratio and initial velocity.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type SpringConfig = typeof SpringConfig.Type

/**
 * An animation: the properties to set at once (`from`), the ones to animate
 * to (`to`), and its timing.
 *
 * **Details**
 *
 * `durationMs` defaults to 280, or about 500 with a spring. `easing`
 * defaults to `easeOut` and is ignored with a spring. `spring: true` uses the
 * default spring.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const MotionSpec = Schema.Struct({
  from: Schema.optional(MotionTransform),
  to: MotionTransform,
  durationMs: Schema.optional(Schema.Number),
  delayMs: Schema.optional(Schema.Number),
  easing: Schema.optional(MotionEasing),
  spring: Schema.optional(Schema.Union([Schema.Boolean, SpringConfig]))
})

/**
 * An animation: the properties to set at once (`from`), the ones to animate
 * to (`to`), and its timing.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type MotionSpec = typeof MotionSpec.Type

/**
 * What runs an animation: Core Animation, Android's render thread, the
 * NativeScript view's `animate`, or a test driver.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type MotionBackend = "ios-coreanimation" | "android-renderthread" | "nativescript-view" | "test"

/**
 * What the `MotionDriver` service provides.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MotionDriverService {
  readonly backend: MotionBackend
  readonly animate: (node: unknown, spec: MotionSpec) => Effect.Effect<void>
}

/**
 * Runs the animations of `track` and `animateTo`. Defaults to
 * {@link animateNativeView}, so components run with no extra service
 * requirement and tests can override it with `TestMotion.make().layer`.
 *
 * @stability experimental
 * @category references
 * @since 4.2.0
 */
export const MotionDriver: Context.Reference<MotionDriverService> = Context.Reference<MotionDriverService>(
  "@effect/ui-nativescript/NativeScriptMotion/MotionDriver",
  {
    defaultValue: () => ({
      backend: detectMotionBackend(),
      animate: (node, spec) => Effect.sync(() => animateNativeView(node, spec))
    })
  }
)

/**
 * The backend that animates views on this platform.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.0
 */
export const detectMotionBackend = (): MotionBackend => {
  if (isApple()) return "ios-coreanimation"
  if (isAndroid()) return "android-renderthread"
  return "nativescript-view"
}

interface AnimatableView {
  ios?: AnimatableUIView
  android?: AndroidViewLike
  once?: (event: string, callback: () => void) => void
  off?: (event: string, callback: () => void) => void
  opacity?: number
  translateX?: number
  translateY?: number
  scaleX?: number
  scaleY?: number
  rotate?: number
  animate?: (options: Record<string, unknown>) => Promise<void>
}

const hasTransform = (t: MotionTransform): boolean =>
  t.translateX !== undefined || t.translateY !== undefined || t.scale !== undefined || t.rotate !== undefined

const affineTransform = (t: MotionTransform): CGAffineTransformLike => {
  const ui = appleKit()
  let transform = ui.CGAffineTransformIdentity
  if (t.translateX !== undefined || t.translateY !== undefined) {
    transform = ui.CGAffineTransformTranslate(transform, t.translateX ?? 0, t.translateY ?? 0)
  }
  if (t.scale !== undefined) transform = ui.CGAffineTransformScale(transform, t.scale, t.scale)
  if (t.rotate !== undefined) transform = ui.CGAffineTransformRotate(transform, (t.rotate * Math.PI) / 180)
  return transform
}

const applyIos = (view: AnimatableUIView, t: MotionTransform): void => {
  if (t.opacity !== undefined) view.alpha = t.opacity
  if (hasTransform(t)) view.transform = affineTransform(t)
}

// UIViewAnimationOptions: AllowUserInteraction (1 << 1) and
// BeginFromCurrentState (1 << 2), plus the curve in bits 16-17.
const iosOptions = (easing: MotionEasing | undefined): number => {
  const base = 2 | 4
  switch (easing) {
    case "linear":
      return base | (3 << 16)
    case "easeIn":
      return base | (1 << 16)
    case "easeInOut":
      return base
    default:
      return base | (2 << 16)
  }
}

const isReducedMotionIos = (): boolean => {
  try {
    return appleKit().UIAccessibilityIsReduceMotionEnabled?.() === true
  } catch {
    return false
  }
}

const animateIos = (view: AnimatableUIView, spec: MotionSpec): void => {
  if (isReducedMotionIos()) {
    applyIos(view, spec.to)
    return
  }
  if (spec.from) applyIos(view, spec.from)
  const duration = (spec.durationMs ?? (spec.spring ? 480 : 280)) / 1000
  const delay = (spec.delayMs ?? 0) / 1000
  const options = iosOptions(spec.easing)
  const animations = () => applyIos(view, spec.to)
  const { UIView } = appleKit()
  if (spec.spring) {
    const config = typeof spec.spring === "object" ? spec.spring : undefined
    UIView.animateWithDurationDelayUsingSpringWithDampingInitialSpringVelocityOptionsAnimationsCompletion(
      duration,
      delay,
      config?.damping ?? 0.68,
      config?.velocity ?? 0.4,
      options,
      animations,
      null
    )
  } else {
    UIView.animateWithDurationDelayOptionsAnimationsCompletion(duration, delay, options, animations, null)
  }
}

const applyAndroid = (view: AndroidViewLike, t: MotionTransform, density: number): void => {
  if (t.opacity !== undefined) view.setAlpha(t.opacity)
  if (t.translateX !== undefined) view.setTranslationX(t.translateX * density)
  if (t.translateY !== undefined) view.setTranslationY(t.translateY * density)
  if (t.scale !== undefined) {
    view.setScaleX(t.scale)
    view.setScaleY(t.scale)
  }
  if (t.rotate !== undefined) view.setRotation(t.rotate)
}

const androidInterpolator = (spec: MotionSpec): unknown => {
  const animation = androidKit().android.view.animation
  if (spec.spring) {
    const damping = typeof spec.spring === "object" ? spec.spring.damping : undefined
    const tension = damping !== undefined ? Math.max(0.5, 2.2 * (1 - Math.min(0.95, damping))) : 1.4
    return new animation.OvershootInterpolator(tension)
  }
  switch (spec.easing) {
    case "linear":
      return new animation.LinearInterpolator()
    case "easeIn":
      return new animation.AccelerateInterpolator()
    case "easeInOut":
      return new animation.AccelerateDecelerateInterpolator()
    default:
      return new animation.DecelerateInterpolator()
  }
}

const animateAndroid = (view: AndroidViewLike, spec: MotionSpec): void => {
  const density = view.getResources()?.getDisplayMetrics()?.density ?? 1
  if (spec.from) applyAndroid(view, spec.from, density)
  const animator = view.animate().setDuration(spec.durationMs ?? (spec.spring ? 480 : 280))
  // Always reset startDelay: Android reuses one ViewPropertyAnimator per view.
  animator.setStartDelay(spec.delayMs ?? 0)
  animator.setInterpolator(androidInterpolator(spec))
  const { to } = spec
  if (to.opacity !== undefined) animator.alpha(to.opacity)
  if (to.translateX !== undefined) animator.translationX(to.translateX * density)
  if (to.translateY !== undefined) animator.translationY(to.translateY * density)
  if (to.scale !== undefined) {
    animator.scaleX(to.scale)
    animator.scaleY(to.scale)
  }
  if (to.rotate !== undefined) animator.rotation(to.rotate)
  animator.start()
}

const animateWithView = (view: AnimatableView, spec: MotionSpec): void => {
  const { from, to } = spec
  if (from) {
    if (from.opacity !== undefined) view.opacity = from.opacity
    if (from.translateX !== undefined) view.translateX = from.translateX
    if (from.translateY !== undefined) view.translateY = from.translateY
    if (from.scale !== undefined) {
      view.scaleX = from.scale
      view.scaleY = from.scale
    }
    if (from.rotate !== undefined) view.rotate = from.rotate
  }
  if (typeof view.animate !== "function") return
  const options: Record<string, unknown> = {
    duration: spec.durationMs ?? (spec.spring ? 480 : 280),
    delay: spec.delayMs ?? 0
  }
  if (to.opacity !== undefined) options.opacity = to.opacity
  if (to.translateX !== undefined || to.translateY !== undefined) {
    options.translate = { x: to.translateX ?? 0, y: to.translateY ?? 0 }
  }
  if (to.scale !== undefined) options.scale = { x: to.scale, y: to.scale }
  if (to.rotate !== undefined) options.rotate = to.rotate
  try {
    void Promise.resolve(view.animate(options)).catch(() => {})
  } catch {
    // Ignore synchronous animation validation errors on detached/unsupported views.
  }
}

const pendingLoaded = new WeakMap<object, () => void>()

const scheduleOnLoaded = (view: AnimatableView, run: () => void): void => {
  const prev = pendingLoaded.get(view)
  if (prev !== undefined) {
    view.off?.("loaded", prev)
    pendingLoaded.delete(view)
  }
  if (typeof view.once !== "function") return
  const cb = () => {
    if (pendingLoaded.get(view) === cb) pendingLoaded.delete(view)
    run()
  }
  pendingLoaded.set(view, cb)
  view.once("loaded", cb)
}

/**
 * Animates a NativeScript or MasonKit view on the UI thread. A view that
 * isn't loaded yet animates when it loads. Anything that isn't an object is
 * ignored.
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const animateNativeView = (node: unknown, spec: MotionSpec): void => {
  if (!node || typeof node !== "object") return
  const view = node as AnimatableView
  try {
    if (isApple()) {
      if (view.ios) return animateIos(view.ios, spec)
      if (typeof view.once === "function") {
        scheduleOnLoaded(view, () => {
          if (view.ios) animateIos(view.ios, spec)
        })
        return
      }
    }
    if (isAndroid()) {
      if (view.android) return animateAndroid(view.android, spec)
      if (typeof view.once === "function") {
        scheduleOnLoaded(view, () => {
          if (view.android) animateAndroid(view.android, spec)
        })
        return
      }
    }
  } catch {
    // The view's `animate` below still runs the animation.
  }
  animateWithView(view, spec)
}

/**
 * Provides `MotionDriver` with {@link animateNativeView}.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer: Layer.Layer<never> = Layer.sync(MotionDriver, () => ({
  backend: detectMotionBackend(),
  animate: (node, spec) => Effect.sync(() => animateNativeView(node, spec))
}))

const animateWith = (node: unknown, spec: MotionSpec): Effect.Effect<void> =>
  MotionDriver.use((driver) => driver.animate(node, spec))

/**
 * A Mount that runs its animation when the element mounts, then animates to
 * each new `to` as the view renders it. `from` applies only on mount.
 *
 * @stability experimental
 * @category mounts
 * @since 4.2.0
 */
export const track = Mount.make(
  "@effect/ui-nativescript/NativeScriptMotion/track",
  { args: MotionSpec },
  (node: unknown, initial: MotionSpec, changes: Stream.Stream<MotionSpec>) =>
    Effect.gen(function*() {
      yield* animateWith(node, initial)
      // `changes` starts with the latest args, which are `initial` unless
      // they changed before it was read.
      let first = true
      yield* Stream.runForEach(changes, (spec) => {
        const replayed = first && spec === initial
        first = false
        if (replayed) return Effect.void
        const { from: _, ...next } = spec
        return animateWith(node, next)
      })
      return Component.noop
    })
)

/**
 * The Command behind {@link animateTo}. It does nothing when the ref isn't
 * rendered.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const AnimateTo: Command.Factory<
  { readonly ref: Renderer.Ref<any>; readonly spec: MotionSpec },
  Component.Noop
> = Command.make(
  "@effect/ui-nativescript/NativeScriptMotion/animateTo",
  { args: { ref: Renderer.Ref, spec: MotionSpec } },
  ({ ref, spec }) =>
    Effect.gen(function*() {
      const refs = yield* Renderer.Refs
      const found = yield* refs.lookup(ref as Renderer.Ref<unknown>)
      if (Option.isSome(found)) yield* animateWith(found.value, spec)
      return Component.noop
    })
)

/**
 * Animates the element rendered with `ref`.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const animateTo = <Node>(ref: Renderer.Ref<Node>, spec: MotionSpec) => AnimateTo.make({ ref, spec })
