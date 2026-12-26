/**
 * Ref Commands for views of the `NativeScript` vocabulary: `focus`, `blur`,
 * `measure` and `animate`.
 *
 * Commands run through `NativeScript.Host` and `Renderer.Refs`, both
 * framework services, so issuing them adds no requirements to a component.
 *
 * @stability experimental
 * @since 4.2.0
 */
import type { View as NSView } from "@nativescript/core"
import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import * as NativeScript from "./NativeScript.ts"

/**
 * Result of ref Commands that perform an action: whether the ref was rendered.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Found {
  readonly found: boolean
}

/**
 * What {@link animate} animates. `rotate` is in degrees and `duration` in
 * milliseconds.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface AnimateArgs {
  readonly opacity?: number | undefined
  readonly scale?: { readonly x: number; readonly y: number } | undefined
  readonly translate?: { readonly x: number; readonly y: number } | undefined
  readonly duration?: number | undefined
  readonly delay?: number | undefined
  readonly rotate?: number | undefined
  readonly curve?: string | undefined
}

const PointSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number
})

const withNode = <N, A>(
  ref: Renderer.Ref<N>,
  f: (host: Context.Service.Shape<typeof NativeScript.Host>, node: N) => A
): Effect.Effect<Option.Option<A>, never, Renderer.Refs | NativeScript.Host> =>
  Renderer.Refs.use((refs) =>
    Effect.flatMap(refs.lookup(ref), (node) =>
      Option.isNone(node)
        ? Effect.succeed(Option.none())
        : NativeScript.Host.useSync((host) => Option.some(f(host, node.value))))
  )

const found = <N>(
  ref: Renderer.Ref<N>,
  f: (host: Context.Service.Shape<typeof NativeScript.Host>, node: N) => void
): Effect.Effect<Found, never, Renderer.Refs | NativeScript.Host> =>
  Effect.map(withNode(ref, f), (done): Found => ({ found: Option.isSome(done) }))

/**
 * The Command definition behind {@link focus}.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const Focus: Command.Factory<{ readonly ref: Renderer.Ref<any> }, Found> = Command.make(
  "@effect/ui-nativescript/NativeScriptCommand/Focus",
  { args: { ref: Renderer.Ref } },
  ({ ref }) => found(ref, (host, node) => host.focus(node as NSView))
)

/**
 * The Command definition behind {@link blur}.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const Blur: Command.Factory<{ readonly ref: Renderer.Ref<any> }, Found> = Command.make(
  "@effect/ui-nativescript/NativeScriptCommand/Blur",
  { args: { ref: Renderer.Ref } },
  ({ ref }) => found(ref, (host, node) => host.blur(node as NSView))
)

/**
 * The Command definition behind {@link measure}.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const Measure: Command.Factory<
  { readonly ref: Renderer.Ref<any> },
  Option.Option<NativeScript.Rect>
> = Command.make(
  "@effect/ui-nativescript/NativeScriptCommand/Measure",
  { args: { ref: Renderer.Ref } },
  ({ ref }) => withNode(ref, (host, node) => host.measure(node as NSView))
)

/**
 * The Command definition behind {@link scrollTo}.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const ScrollTo: Command.Factory<
  {
    readonly ref: Renderer.Ref<any>
    readonly x: number
    readonly y: number
    readonly animated?: boolean | undefined
  },
  Found
> = Command.make(
  "@effect/ui-nativescript/NativeScriptCommand/ScrollTo",
  {
    args: {
      ref: Renderer.Ref,
      x: Schema.Number,
      y: Schema.Number,
      animated: Schema.optional(Schema.Boolean)
    }
  },
  ({ animated, ref, x, y }) => found(ref, (host, node) => host.scrollTo?.(node as NSView, x, y, animated))
)

/**
 * The Command definition behind {@link animate}.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const Animate: Command.Factory<
  { readonly ref: Renderer.Ref<any> } & AnimateArgs,
  Component.Noop
> = Command.make(
  "@effect/ui-nativescript/NativeScriptCommand/Animate",
  {
    args: {
      ref: Renderer.Ref,
      opacity: Schema.optional(Schema.Number),
      scale: Schema.optional(PointSchema),
      translate: Schema.optional(PointSchema),
      duration: Schema.optional(Schema.Number),
      delay: Schema.optional(Schema.Number),
      rotate: Schema.optional(Schema.Number),
      curve: Schema.optional(Schema.String)
    }
  },
  ({ curve, delay, duration, opacity, ref, rotate, scale, translate }) =>
    Effect.flatMap(
      withNode(ref, (host, node) => ({ host, node: node as NSView })),
      (target) => {
        if (Option.isNone(target)) return Effect.succeed(Component.noop)
        const { host, node } = target.value
        const opts: NativeScript.AnimateOptions = { opacity, scale, translate, duration, delay, rotate, curve }
        return Effect.as(
          Effect.callback<void>((resume) => {
            let settled = false
            const done = () => {
              if (settled) return
              settled = true
              resume(Effect.void)
            }
            const creatable = node as NSView & {
              createAnimation?: (def: Record<string, unknown>) => {
                play(): Promise<void>
                cancel(): void
              }
            }
            if (typeof creatable.createAnimation === "function") {
              const def: Record<string, unknown> = {}
              for (const [key, value] of Object.entries(opts)) {
                if (value !== undefined) def[key] = value
              }
              try {
                const anim = creatable.createAnimation(def)
                void anim.play().then(done, done)
                return Effect.sync(() => {
                  settled = true
                  try {
                    anim.cancel()
                  } catch {
                    // Ignore cancel failures.
                  }
                })
              } catch {
                done()
                return undefined
              }
            }
            try {
              void Promise.resolve(host.animate(node, opts)).then(done, done)
            } catch {
              done()
            }
            return Effect.sync(() => {
              settled = true
            })
          }),
          Component.noop
        )
      }
    )
)

/**
 * Focuses the view named by `ref` after commit, raising the keyboard for a
 * text input. `f` maps whether the ref was rendered to a message.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const focus = <N extends NSView, Msg>(
  ref: Renderer.Ref<N>,
  f: (result: Found) => Msg
): Command.Mapped<Command.Issued<Found, never, Found, "Effect">, Msg> => Command.map(Focus.make({ ref }), f)

/**
 * Dismisses the keyboard of the view named by `ref`. `f` maps whether the
 * ref was rendered to a message.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const blur = <N extends NSView, Msg>(
  ref: Renderer.Ref<N>,
  f: (result: Found) => Msg
): Command.Mapped<Command.Issued<Found, never, Found, "Effect">, Msg> => Command.map(Blur.make({ ref }), f)

/**
 * Measures the view named by `ref` in its window, or `Option.none()` when the
 * ref isn't rendered.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const measure = <N extends NSView, Msg>(
  ref: Renderer.Ref<N>,
  f: (rect: Option.Option<NativeScript.Rect>) => Msg
): Command.Mapped<
  Command.Issued<Option.Option<NativeScript.Rect>, never, Option.Option<NativeScript.Rect>, "Effect">,
  Msg
> => Command.map(Measure.make({ ref }), f)

/**
 * Scrolls the `scrollView` named by `ref` to `(x, y)` in DIPs. `f` maps
 * whether the ref was rendered to a message.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const scrollTo = <N extends NSView, Msg>(
  ref: Renderer.Ref<N>,
  x: number,
  y: number,
  f: (result: Found) => Msg,
  animated?: boolean | undefined
): Command.Mapped<Command.Issued<Found, never, Found, "Effect">, Msg> =>
  Command.map(ScrollTo.make({ ref, x, y, animated }), f)

/**
 * Animates the view named by `ref`, completing when the animation ends.
 *
 * @stability experimental
 * @category commands
 * @since 4.2.0
 */
export const animate = <N extends NSView>(
  ref: Renderer.Ref<N>,
  options: AnimateArgs
): Command.Issued<Component.Noop, never, Component.Noop, "Effect"> => Animate.make({ ref, ...options })
