/**
 * The Three.js vocabulary for `effect/ui`.
 *
 * A vocabulary comes from a catalog: a record from tag to class. Everything
 * else is derived from the catalog's type: the tags on `h`, the node each
 * renders to, its typed props, its constructor arguments and its refs.
 *
 * - `Three.core` is the default catalog of common scene-graph classes.
 * - The module is the core catalog's vocabulary, as `Html` is the HTML one:
 *   `Three.component` and `Three.ref` belong to it, and `Three.vocabulary`
 *   is the same vocabulary as a value. A bundle that uses them keeps every
 *   class of `Three.core`.
 * - `Three.make(catalog)` makes a vocabulary of the same shape from any
 *   catalog, such as one of only the classes an app uses, or `Three.core`
 *   spread with classes from `three/addons` or your own.
 *
 * Give the host the same vocabulary:
 * `ThreeHost.makeHost(Three)`.
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Context from "effect/Context"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import * as View from "effect/ui/View"
import * as THREE from "three"

/**
 * A class a tag constructs.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Constructor = new(...args: any) => object

/**
 * Tags to the classes they construct.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Catalog = { readonly [tag: string]: Constructor }

/**
 * Names `h` already has, which a tag would shadow. A `text` tag is allowed,
 * and replaces `h.text`.
 *
 * **Details**
 *
 * Most names come from the exported types of `h`: `View.HelperBase`, and
 * what a component's helper adds for keep-alive blocks, queries, slots and
 * shared reads. The rest are the fields `effect/ui` sets on each `h`
 * (`elements`, `runningFn`, `at` and `store`), which no exported type names:
 * they hide a tag of the same name, since tags live on the helper's
 * prototype.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type Reserved =
  | keyof View.HelperBase<unknown, unknown>
  | keyof Component.KeepAliveHelpers<unknown, unknown, unknown, {}, unknown>
  | keyof Component.QueryHelpers<{ readonly query: unknown }>
  | keyof Component.SlotHelpers<"slot">
  | keyof Component.SharedHelpers<{ readonly owner: unknown }>
  | HelperFields

type HelperFields = "elements" | "runningFn" | "at" | "store"

// Checked against `Reserved` both ways, so it lists every name and no other.
const reserved: { readonly [K in Reserved]: true } = {
  props: true,
  el: true,
  isRunning: true,
  id: true,
  lazy: true,
  keepAlive: true,
  queries: true,
  patched: true,
  slots: true,
  reads: true,
  elements: true,
  runningFn: true,
  at: true,
  store: true
}

/**
 * The default catalog: the scene-graph classes of `three` most apps use.
 *
 * **Gotchas**
 *
 * It has no `LOD`: an `LOD` shows one of its levels, added with `addLevel`,
 * and the host would add every child as one shown at once. Add `THREE.LOD`
 * to a catalog of your own and set its levels from a mount.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const core = {
  // objects
  object3D: THREE.Object3D,
  group: THREE.Group,
  mesh: THREE.Mesh,
  instancedMesh: THREE.InstancedMesh,
  line: THREE.Line,
  lineSegments: THREE.LineSegments,
  lineLoop: THREE.LineLoop,
  points: THREE.Points,
  sprite: THREE.Sprite,
  // cameras
  perspectiveCamera: THREE.PerspectiveCamera,
  orthographicCamera: THREE.OrthographicCamera,
  // lights
  ambientLight: THREE.AmbientLight,
  directionalLight: THREE.DirectionalLight,
  pointLight: THREE.PointLight,
  spotLight: THREE.SpotLight,
  hemisphereLight: THREE.HemisphereLight,
  rectAreaLight: THREE.RectAreaLight,
  // geometries
  bufferGeometry: THREE.BufferGeometry,
  boxGeometry: THREE.BoxGeometry,
  sphereGeometry: THREE.SphereGeometry,
  planeGeometry: THREE.PlaneGeometry,
  circleGeometry: THREE.CircleGeometry,
  ringGeometry: THREE.RingGeometry,
  coneGeometry: THREE.ConeGeometry,
  cylinderGeometry: THREE.CylinderGeometry,
  capsuleGeometry: THREE.CapsuleGeometry,
  torusGeometry: THREE.TorusGeometry,
  torusKnotGeometry: THREE.TorusKnotGeometry,
  tetrahedronGeometry: THREE.TetrahedronGeometry,
  octahedronGeometry: THREE.OctahedronGeometry,
  dodecahedronGeometry: THREE.DodecahedronGeometry,
  icosahedronGeometry: THREE.IcosahedronGeometry,
  // materials
  meshBasicMaterial: THREE.MeshBasicMaterial,
  meshStandardMaterial: THREE.MeshStandardMaterial,
  meshPhysicalMaterial: THREE.MeshPhysicalMaterial,
  meshLambertMaterial: THREE.MeshLambertMaterial,
  meshPhongMaterial: THREE.MeshPhongMaterial,
  meshToonMaterial: THREE.MeshToonMaterial,
  meshNormalMaterial: THREE.MeshNormalMaterial,
  meshMatcapMaterial: THREE.MeshMatcapMaterial,
  meshDepthMaterial: THREE.MeshDepthMaterial,
  shadowMaterial: THREE.ShadowMaterial,
  lineBasicMaterial: THREE.LineBasicMaterial,
  lineDashedMaterial: THREE.LineDashedMaterial,
  pointsMaterial: THREE.PointsMaterial,
  spriteMaterial: THREE.SpriteMaterial,
  // helpers
  axesHelper: THREE.AxesHelper,
  gridHelper: THREE.GridHelper,
  // fog, attached to the scene with `.attach("fog")`
  fog: THREE.Fog,
  fogExp2: THREE.FogExp2
} as const

/**
 * The type of the default catalog.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export type Core = typeof core

/**
 * The node a tag of catalog `C` renders to.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type NodeOf<C extends Catalog, K extends keyof C> = InstanceType<
  C[K]
>

type SetArgs<T> = T extends { set: (...args: infer A) => any } ? A : never

/**
 * What a prop of type `T` accepts: the value itself, the arguments of its
 * `set` (so `[1, 2, 3]` for a `Vector3`), a scalar for `setScalar`, or a
 * colour representation for a `Color`.
 *
 * **Gotchas**
 *
 * The forms beside the value apply only to a field that always holds its
 * value object, since they are set into it. A field that may be `null` or
 * `undefined`, such as `boundingBox` or a scene's `background`, takes the
 * value itself.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type Settable<T> = [T] extends [NonNullable<T>] ? SettableValue<T> : T

type SettableValue<T> = T extends THREE.Color ? T | THREE.ColorRepresentation
  : T extends { set: (...args: any) => any } ?
      | T
      | Readonly<SetArgs<T>>
      | (T extends { setScalar: (s: number) => any } ? number : never)
  : T

/**
 * Fields that aren't props: identity, the tree, and matrices Three.js
 * computes. `readonly` fields are not left out, since `@types/three` marks
 * `position`, `rotation` and `scale` `readonly`: they're set in place.
 */
type Omitted =
  | "id"
  | "uuid"
  | "type"
  | "parent"
  | "children"
  | "userData"
  | "animations"
  | "matrixWorld"
  | "modelViewMatrix"
  | "normalMatrix"
  | `is${string}`

/**
 * The props of a node of type `N`.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type Props<N> = {
  readonly [
    K in keyof N as K extends Omitted ? never
      : N[K] extends (...args: any) => any ? never
      : K
  ]?: Settable<N[K]>
}

/**
 * A dot path to a nested field, such as `"position.x"` or
 * `"shadow.camera.far"`.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type DotPath = `${string}.${string}`

/**
 * What a prop named `K` takes on a node of type `N`: the prop's forms for
 * one of its props, any value for a dot path, which isn't checked, and
 * nothing for another name, such as `uuid`, a method or a misspelling.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type PropValue<N, K> = K extends keyof Props<N> ? Props<N>[K]
  : K extends DotPath ? unknown
  : never

/**
 * A path to attach a child to on its parent. The common ones are listed for
 * completion; any path is accepted, since a child doesn't know its parent's
 * type.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type AttachPath =
  | "material"
  | "geometry"
  | "fog"
  | "background"
  | "environment"
  | "map"
  | "envMap"
  | "normalMap"
  | "roughnessMap"
  | "metalnessMap"
  | "emissiveMap"
  | "aoMap"
  | "alphaMap"
  | (string & {})

/**
 * One child argument of a Three.js element: elements, child components,
 * slots and element builders. Strings and `View.Text` are rejected at compile
 * time and runtime, since a scene holds no text.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type NoTextInput<Msg, R = never> =
  | View.Element<Msg, R>
  | View.Child<Msg, R>
  | View.Outlet
  | View.ElementBuilder<Msg, R, any, any>
  | false
  | null
  | undefined
  | ReadonlyArray<
    | View.Element<Msg, R>
    | View.Child<Msg, R>
    | View.Outlet
    | View.ElementBuilder<Msg, R, any, any>
    | false
    | null
    | undefined
  >

/**
 * The name of every Three.js vocabulary.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const name = "three"

/**
 * The tags that may hold text: none, since a scene holds no text.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const textParents: ReadonlyArray<string> = []

const noText: Pick<View.Vocabulary, "name" | "textParents"> = {
  name,
  textParents
}

/**
 * The builder of a Three.js element. `Node` is the object it renders to and
 * `Args` its class's constructor parameters.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
export class Element<
  out Msg,
  out R = never,
  in out E = {},
  in out Node = unknown,
  out Tag extends string = string,
  in out Args extends ReadonlyArray<unknown> = ReadonlyArray<unknown>
> extends View.ElementBuilder<Msg, R, E, Node, Tag> {
  /**
   * Phantom: keeps the Three.js builder type through
   * `View.WithRequirements`.
   *
   * @since 4.2.0
   */
  declare readonly "~With"?: Element<
    Msg,
    R | this["~Add"],
    E,
    Node,
    Tag,
    Args
  >

  /**
   * Sets the constructor arguments the object is constructed with. Changing
   * them later doesn't rebuild it: a geometry takes new arguments in place,
   * and anything else needs a new `key`.
   *
   * **Gotchas**
   *
   * The arguments count as new when one differs: value objects such as
   * vectors by `equals`, plain objects key by key, and any other object by
   * reference, so pass such an argument as a stable reference rather than
   * one made each render.
   *
   * A geometry takes new arguments by being disposed, which dispatches
   * `dispose` on it so the renderer frees its buffers, and then copying a
   * geometry built from them. It stays the same object, with its own props
   * and `userData`.
   *
   * @since 4.2.0
   */
  args(...args: Args): this {
    return (this as View.ElementBuilder<Msg, R, E, Node, Tag>).prop("args", args) as this
  }

  /**
   * Assigns the node to a property path of its parent instead of adding it.
   *
   * @since 4.2.0
   */
  attach(path: AttachPath): this {
    return (this as View.ElementBuilder<Msg, R, E, Node, Tag>).prop("attach", path) as this
  }

  /**
   * Adds children after the ones the builder holds. Text is rejected, since
   * a scene holds none.
   *
   * @since 4.2.0
   */
  children<This, const C extends ReadonlyArray<NoTextInput<Msg, unknown>>>(
    this: This,
    ...inputs: C
  ): View.WithRequirements<This, View.Requirements<C[number]>>
  children(...inputs: ReadonlyArray<View.Input<Msg, unknown>>): unknown {
    return View.withNoTextContent(this, inputs, noText)
  }
}

/**
 * Types `prop` and `props` by the node. Any other name must be a dot path,
 * such as `"position.x"`, which takes any value.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Element<
  out Msg,
  out R = never,
  in out E = {},
  in out Node = unknown,
  out Tag extends string = string,
  in out Args extends ReadonlyArray<unknown> = ReadonlyArray<unknown>
> {
  /**
   * Sets a prop through the `set`/`setScalar` setters, or removes it with
   * `undefined`, which restores what its target held before.
   *
   * @since 4.2.0
   */
  prop<K extends (keyof Props<Node> & string) | DotPath>(
    name: K,
    value: PropValue<Node, K>
  ): this
  /**
   * Sets several props, as one `prop` call per key.
   *
   * @since 4.2.0
   */
  props<const A extends object>(
    properties: A & { readonly [K in keyof A]?: PropValue<Node, K> }
  ): this
}

/**
 * The tags of catalog `C`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export type Tags<C extends Catalog, Msg> = {
  readonly [K in keyof C & string]: View.Shorthand<
    Element<
      Msg,
      never,
      {},
      NodeOf<C, K>,
      K,
      ConstructorParameters<C[K]>
    >
  >
}

/**
 * Service for the imperative side of a mounted Three.js tree: the scene it
 * renders into, and a way to ask for a frame. It is also the marker service
 * that `Renderer.mount` requires for every Three.js vocabulary.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export class Host extends Context.Service<Host, {
  readonly scene: THREE.Scene
  readonly invalidate: () => void
}>()(
  "@effect/ui-three/Three/Host"
) {}

declare module "effect/ui/Command" {
  interface FrameworkServices {
    readonly ThreeHost: Host
  }
}

/**
 * The type-level vocabulary of catalog `C`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export interface Elements<C extends Catalog> extends View.Elements {
  readonly Tags: Tags<C, this["Msg"]>
  readonly Host: Host
  /** The catalog, which the host is given with the vocabulary. */
  readonly Catalog: C
}

/**
 * The vocabulary of catalog `C`, shaped like the `Three` module: what
 * `Component.define({ elements })` and the host take, with the catalog the
 * host constructs elements from, and its own `component` and `ref`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export interface Vocabulary<C extends Catalog> extends View.Vocabulary<Elements<C>> {
  /** The element builders put on `h`, one per tag. */
  readonly tags: Readonly<Record<keyof C & string, Element<any, any, any, any, any, any>>>
  readonly catalog: C
  /** Defines a component whose view renders this vocabulary. */
  readonly component: Component.Define<Elements<C>>
  /** Declares a ref typed to the object `tag` constructs. */
  readonly ref: <K extends keyof C & string>(
    name: string,
    tag: K
  ) => Renderer.Ref<NodeOf<C, K>>
}

/**
 * The `h` of a view in a vocabulary of catalog `C`.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type HOf<C extends Catalog, Msg> = View.WithTags<
  Msg,
  unknown,
  Elements<C>
>

/**
 * The `h` of a view in the core vocabulary.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type H<Msg> = HOf<Core, Msg>

/**
 * Creates a vocabulary from `catalog`, with its own `component` and `ref`.
 * It goes wherever the `Three` module does: to `Component.define`, to the
 * host and to `ThreeTest.mount`.
 *
 * **When to use**
 *
 * Use to render classes the core catalog doesn't have, such as those from
 * `three/addons` or your own, or to keep only the classes an app uses.
 *
 * **Gotchas**
 *
 * A tag may not use a name `h` already has (see `Reserved`): `make` throws
 * for one. Give the host this vocabulary.
 *
 * **Example** (Adding a class to the core catalog)
 *
 * ```ts
 * import { Three } from "@effect/ui-three"
 * import * as THREE from "three"
 *
 * class Spinner extends THREE.Group {
 *   speed = 1
 * }
 *
 * const Scene = Three.make({ ...Three.core, spinner: Spinner })
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const make = <
  const C extends Catalog & { readonly [K in Reserved]?: never }
>(
  catalog: C
): Vocabulary<C> => {
  const tags: Record<string, Element<any, any, any, any, any, any>> = {}
  for (const tag of Object.keys(catalog)) {
    if (Object.hasOwn(reserved, tag)) {
      throw new Error(`Three.make: tag <${tag}> would shadow h.${tag}`)
    }
    tags[tag] = View.shorthand(new Element(tag))
  }
  const elements: View.Vocabulary<Elements<C>> = { name, tags, textParents }
  return {
    ...elements,
    // Every key of the catalog got a builder above.
    tags: tags as Vocabulary<C>["tags"],
    catalog,
    component: Component.withElements(elements),
    ref: (refName) => Renderer.ref(refName)
  }
}

/**
 * The core vocabulary: the `Three` module as a value.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const vocabulary: Vocabulary<Core> = make(core)

/**
 * The core catalog, so the `Three` module is a vocabulary itself.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const catalog: Core = core

/**
 * The element builders the core vocabulary puts on `h`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const tags: Vocabulary<Core>["tags"] = vocabulary.tags

/**
 * Phantom type carrier, so the `Three` module namespace satisfies
 * `View.Vocabulary<Elements<Core>>`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const Elements: Elements<Core> | undefined = undefined

/**
 * Defines a component whose view renders the core vocabulary, equivalent to
 * `Component.define({ ...options, elements: Three })`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const component: Component.Define<Elements<Core>> = vocabulary.component

/**
 * Declares a ref typed to the object a tag of the core vocabulary
 * constructs, for Commands that need it.
 *
 * @stability experimental
 * @category refs
 * @since 4.2.0
 */
export const ref: <K extends keyof Core & string>(
  name: string,
  tag: K
) => Renderer.Ref<NodeOf<Core, K>> = vocabulary.ref
