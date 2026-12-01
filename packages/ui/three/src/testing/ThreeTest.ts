/**
 * A test harness that mounts a Three.js component on a host over a fresh
 * scene, with no renderer and no DOM.
 *
 * **Example** (Checking the scene graph a view builds)
 *
 * ```ts
 * import { Three } from "@effect/ui-three"
 * import { ThreeTest } from "@effect/ui-three/testing"
 * import { Effect, Schema } from "effect"
 *
 * const Cube = Three.component({
 *   name: "Cube",
 *   model: Schema.Null,
 *   message: Schema.Never
 * }).make({
 *   init: () => null,
 *   update: (model) => model,
 *   view: (h) => h.mesh.props({ name: "cube", position: [2, 0, 0] })
 * })
 *
 * export const cubeX = Effect.gen(function*() {
 *   const app = yield* ThreeTest.mount(Cube, {})
 *   return app.scene.getObjectByName("cube")?.position.x // 2
 * }).pipe(Effect.scoped)
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import type * as View from "effect/ui/View"
import * as THREE from "three"
import * as Three from "../Three.ts"
import * as ThreeHost from "../ThreeHost.ts"

type IsCore<V> = [V] extends [never] ? true
  : [V] extends [Three.Elements<Three.Core>] ? [Three.Elements<Three.Core>] extends [V] ? true
    : false
  : false

/**
 * The `vocabulary` option for a root of vocabulary `V`: optional for the core
 * vocabulary and a host-neutral root, which mount with `Three`, and
 * otherwise required and checked against `V`.
 */
type VocabularyOption<V extends View.Elements> = IsCore<V> extends true ? {
    /** The vocabulary the scene is written in. `Three` by default. */
    readonly vocabulary?: Pick<Three.Vocabulary<Three.Core>, "name" | "catalog"> | undefined
  }
  : {
    /** The vocabulary the scene is written in: what `Three.make` returned. */
    readonly vocabulary: Pick<
      Three.Vocabulary<V extends { readonly Catalog: infer C extends Three.Catalog } ? C : never>,
      "name" | "catalog"
    >
  }

/**
 * Options for {@link mount}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type TestOptions<V extends View.Elements, Events = unknown> =
  & VocabularyOption<V>
  & Pick<ThreeHost.MakeHostOptions, "invalidate" | "warn">
  & {
    /** The scene to mount on. A fresh one by default. */
    readonly scene?: THREE.Scene | undefined
    readonly key?: string | undefined
    readonly onEmit?: ((event: Events) => void) | undefined
  }

/** The options argument of `mount`: optional unless the root's vocabulary must be given. */
type OptionsArgument<V extends View.Elements, Events> = IsCore<V> extends true
  ? [options?: TestOptions<V, Events> | undefined]
  : [options: TestOptions<V, Events>]

/**
 * A component mounted by {@link mount}, with the scene it renders to and the
 * host.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MountedApp<out Model, in Msg, in Props = never> {
  readonly root: Renderer.Root<Model, Msg, Props>
  readonly scene: THREE.Scene
  readonly host: Renderer.Host<object> & { readonly dispose: () => void }
  /** Lets renders and mounts started by the last input run. */
  readonly settle: Effect.Effect<void>
}

const drainMicrotasks: Effect.Effect<void> = Effect.promise(async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => queueMicrotask(resolve))
  }
})

const settle: Effect.Effect<void> = Effect.andThen(
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0))),
  drainMicrotasks
)

/**
 * Mounts `component` with `props` and settles. It lives until the caller's
 * Scope closes, and the host then disposes what it still owns.
 *
 * **Gotchas**
 *
 * A component of a vocabulary made with `Three.make` needs that vocabulary
 * as the `vocabulary` option, for the host to construct its classes.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const mount = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & ThreeHost.ThreeRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  ...[options]: OptionsArgument<V, Events>
): Effect.Effect<
  MountedApp<Model, Msg, Props>,
  never,
  Exclude<R | RP, Three.Host> | Scope.Scope
> =>
  Effect.gen(function*() {
    const scene = options?.scene ?? new THREE.Scene()
    const invalidate = options?.invalidate ?? (() => {})
    const host = ThreeHost.makeHost(options?.vocabulary ?? Three, {
      invalidate,
      warn: options?.warn
    })
    // Added before the root mounts, so it runs after the root unmounts.
    yield* Effect.addFinalizer(() => Effect.sync(host.dispose))
    const context = Context.make(Renderer.Renderer, { host }).pipe(
      Context.add(Three.Host, { scene, invalidate })
    )
    const root = yield* Effect.provideContext(
      Renderer.mount(component as any, props as any, scene, {
        key: options?.key,
        onEmit: options?.onEmit,
        head: false
      }),
      context
    )
    yield* settle
    return { root, scene, host, settle }
  }) as any
