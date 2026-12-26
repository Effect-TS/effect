import * as NativeScriptMotion from "@effect/ui-nativescript/NativeScriptMotion"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it, vi } from "vitest"

describe("NativeScriptMotion", { concurrent: false }, () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("falls back to the view's animate off device", async () => {
    const animate = vi.fn((_options: Record<string, unknown>) => Promise.resolve())
    const view: Record<string, unknown> = { animate }
    expect(NativeScriptMotion.detectMotionBackend()).toBe("nativescript-view")

    await Effect.runPromise(
      Effect.gen(function*() {
        const driver = yield* NativeScriptMotion.MotionDriver
        expect(driver.backend).toBe("nativescript-view")
        yield* driver.animate(view, {
          from: { opacity: 0, scale: 0.5 },
          to: { opacity: 1, translateY: 8, scale: 1, rotate: 90 },
          delayMs: 40
        })
      }).pipe(Effect.provide(NativeScriptMotion.layer))
    )

    expect(view).toMatchObject({ opacity: 0, scaleX: 0.5, scaleY: 0.5 })
    expect(animate).toHaveBeenCalledWith({
      duration: 280,
      delay: 40,
      opacity: 1,
      translate: { x: 0, y: 8 },
      scale: { x: 1, y: 1 },
      rotate: 90
    })
    NativeScriptMotion.animateNativeView(undefined, { to: {} })
    NativeScriptMotion.animateNativeView("not a view", { to: {} })
  })

  it("commits a spring to Core Animation on iOS", () => {
    const calls: Array<ReadonlyArray<unknown>> = []
    vi.stubGlobal("__APPLE__", true)
    vi.stubGlobal("CGAffineTransformIdentity", [])
    vi.stubGlobal("CGAffineTransformTranslate", (t: Array<string>, x: number, y: number) => [...t, `t${x},${y}`])
    vi.stubGlobal("CGAffineTransformScale", (t: Array<string>, x: number) => [...t, `s${x}`])
    vi.stubGlobal("CGAffineTransformRotate", (t: Array<string>, angle: number) => [...t, `r${angle.toFixed(3)}`])
    vi.stubGlobal("UIView", {
      animateWithDurationDelayUsingSpringWithDampingInitialSpringVelocityOptionsAnimationsCompletion: (
        ...args: Array<unknown>
      ) => {
        calls.push(args.slice(0, 5))
        ;(args[5] as () => void)()
      }
    })
    const ios = { alpha: 1, transform: undefined as unknown }

    expect(NativeScriptMotion.detectMotionBackend()).toBe("ios-coreanimation")
    NativeScriptMotion.animateNativeView({ ios }, {
      from: { opacity: 0 },
      to: { opacity: 1, translateX: 10, scale: 2, rotate: 180 },
      spring: { damping: 0.5 }
    })

    expect(calls).toEqual([[0.48, 0, 0.5, 0.4, 2 | 4 | (2 << 16)]])
    expect(ios).toEqual({ alpha: 1, transform: ["t10,0", "s2", "r3.142"] })
  })

  it("runs a ViewPropertyAnimator on Android, in pixels, once the view loads", () => {
    const calls: Array<string> = []
    vi.stubGlobal("__ANDROID__", true)
    class Interpolator {
      constructor(readonly name: string, readonly arg?: number) {}
    }
    vi.stubGlobal("android", {
      view: {
        animation: {
          OvershootInterpolator: class extends Interpolator {
            constructor(tension: number) {
              super("overshoot", tension)
            }
          },
          LinearInterpolator: class extends Interpolator {
            constructor() {
              super("linear")
            }
          },
          AccelerateInterpolator: Interpolator,
          AccelerateDecelerateInterpolator: Interpolator,
          DecelerateInterpolator: Interpolator
        }
      }
    })
    const animator: Record<string, (...args: Array<any>) => unknown> = {}
    for (const name of ["setDuration", "setStartDelay", "alpha", "translationX", "translationY", "scaleX", "scaleY"]) {
      animator[name] = (value: unknown) => {
        calls.push(`${name}:${value}`)
        return animator
      }
    }
    animator.setInterpolator = (value: Interpolator) => {
      calls.push(`interpolator:${value.name}`)
      return animator
    }
    animator.start = () => calls.push("start")
    const native = {
      getResources: () => ({ getDisplayMetrics: () => ({ density: 3 }) }),
      setAlpha: (value: number) => calls.push(`setAlpha:${value}`),
      animate: () => animator
    }
    const view: { android?: typeof native; once: (event: string, callback: () => void) => void } = {
      once: (event, callback) => {
        calls.push(`once:${event}`)
        view.android = native
        callback()
      }
    }

    NativeScriptMotion.animateNativeView(view, {
      from: { opacity: 0 },
      to: { opacity: 1, translateY: 10 },
      easing: "linear",
      durationMs: 200,
      delayMs: 50
    })

    expect(calls).toEqual([
      "once:loaded",
      "setAlpha:0",
      "setDuration:200",
      "setStartDelay:50",
      "interpolator:linear",
      "alpha:1",
      "translationY:30",
      "start"
    ])
  })
})
