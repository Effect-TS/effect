/**
 * The Three.js host for `effect/ui`: `makeHost` is the `Renderer.Host` that
 * renders a tree into a Three.js scene.
 *
 * **Nodes are the Three.js objects themselves.** Refs and mounts receive the
 * `Mesh`, `Material` or `BufferGeometry` an element renders to, typed per
 * tag, so a mount annotated with `THREE.Object3D` fits any object.
 *
 * **The host keeps a logical tree** beside the scene graph, because a scene
 * graph mixes `Object3D`s, which Three.js parents, with materials and
 * geometries, which are assigned to a property of their parent. `parentOf`
 * and `nextOf` answer from the logical tree; the Three.js side follows it in
 * `insertBefore` and `remove`.
 *
 * **Construction.** The renderer passes an element's props to
 * `createElement(tag, props)`, so the object is constructed with
 * `props.args`. A prop never rebuilds an object, as Effect UI's `Host`
 * contract says: new `args` are copied into a geometry in place, and any
 * other class needs a new `key` to be constructed again.
 *
 * **Props** go through the setters adapted from Threlte: `setScalar` for a
 * number, `set(...array)`, `copy` for a value of the same class,
 * `set(value)`, else assignment. A dot path such as `position.x` sets a
 * nested field. A prop that goes away restores the value its target had
 * before the prop was first set. Identical values are skipped, since the
 * renderer compares with `!==` and `[x, y, z]` is new every render: vectors,
 * colours, Euler angles, quaternions and matrices by `equals`, arrays element
 * by element, and anything else by reference.
 *
 * **Attach.** A material or geometry child is assigned to its parent's
 * `material` or `geometry`, any child to the path given with `attach`.
 * Several children may hold one path: the last of them in the parent's
 * children shows, whatever order they came in, and when none is left the
 * path shows what it held before any of them, or loses the key if it had
 * none. A prop of the same name on the parent changes that last value. When
 * an object on the path is replaced, by a prop, another child or a
 * geometry's new `args`, the path is resolved again on the new object, and
 * dot-path props through it, such as `material.opacity`, are set again on
 * whatever it shows. A dot-path prop or an `attach` path that doesn't
 * resolve yet takes effect once it does. A new `geometry` clears the
 * `boundingBox` and `boundingSphere` that a parent such as an
 * `InstancedMesh` caches.
 *
 * **Materials** are marked for an update (`needsUpdate`) when a boolean prop
 * changes, and when a prop or an attached child puts a texture in or takes
 * one out.
 *
 * **Ownership.** The host disposes only what it constructed. Objects passed
 * in as prop values, such as a shared material or a loaded texture, belong to
 * whoever acquired them: before disposing an object, such as a
 * `GridHelper` whose `dispose` frees its `material`, the host puts back what
 * its props and attached children replaced. A removed subtree is disposed in
 * `commit`, if it wasn't put back in the same flush, and `dispose` disposes
 * everything still alive.
 *
 * **Warnings.** What the host can't do as asked goes to `warn`, once per
 * node and path: new `args` on anything but a geometry, a one-segment prop
 * that isn't a field of the node, an `attach` path or a dot-path prop that
 * doesn't resolve, a material or geometry under a parent without
 * `material` or `geometry`, and a child that has no attach path and isn't
 * an `Object3D` under an `Object3D`.
 *
 * @stability experimental
 * @since 4.2.0
 */

/*
 * The prop setter (`assign`), dot-path props (`resolvePath`) and the attach
 * rules are adapted from Threlte.
 *
 * Upstream: https://github.com/threlte/threlte
 * Version: @threlte/core 8.7.0, commit 7dbbdaa4bfb140105f8ee5ed0d3284a4578cd90b
 * Files: `packages/core/src/lib/components/T/utils/useProps.svelte.ts`
 * (`setter`, and the dot-path resolution in `setProp`),
 * `packages/core/src/lib/utilities/resolvePropertyPath.ts`, and
 * `packages/core/src/lib/components/T/utils/useAttach.svelte.ts`.
 *
 * Changes from upstream: a value of the same class is copied with `copy`; a
 * prop that goes away restores what its target held before, instead of
 * being set to `undefined`; identical values are skipped by the equality of
 * value objects rather than for scalars only; a path that doesn't resolve is
 * reported once per node and path; several children may hold one attach
 * path, on a stack over the parent's own value; a function prop is not an
 * event listener; and `attach` takes only a path, not a function, `false` or
 * an `Object3D`.
 *
 * MIT License
 *
 * Copyright (c) 2022 Grischa Erbe
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import type * as Renderer from "effect/ui/Renderer"
import type * as THREE from "three"
import type * as Three from "./Three.ts"

/** The node `createText` returns. The vocabulary allows no text, so it never shows. */
class TextNode {
  text: string
  constructor(text: string) {
    this.text = text
  }
}

/** Where `h.keepAlive` parks a subtree: detached from the scene. */
class Container {
  readonly _tag = "Container"
}

/**
 * Options for `makeHost`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MakeHostOptions {
  /** Called once at the end of a flush that changed the scene. */
  readonly invalidate?: (() => void) | undefined
  /**
   * Receives what the host can't do as asked, such as a path that doesn't
   * resolve. `console.warn` by default.
   */
  readonly warn?: ((message: string) => void) | undefined
}

/**
 * Passes when a root component renders Three.js elements or is
 * host-neutral, and otherwise names the host its vocabulary requires.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type ThreeRoot<V> = [Renderer.HostOf<V>] extends [Three.Host] ? unknown
  : {
    readonly "A Three.js host shows Three.js elements. This root's vocabulary needs": Renderer.HostOf<V>
  }

/** Where a child is assigned on its parent. */
interface Attached {
  readonly parent: object
  readonly path: string
}

/** A path of a parent that children hold. */
interface Slot {
  /**
   * The object the path's last segment is on, resolved again when an object
   * on the path is replaced, or `undefined` while the path doesn't resolve.
   */
  target: Record<string, unknown> | undefined
  readonly key: string
  /** Whether `target` had `key` before any child: if not, it is deleted, not set back. */
  present: boolean
  /** The parent's own value of the path, from before any prop or child: what disposal puts back. */
  original: unknown
  /** What the path shows once no child holds it: `original`, or the parent's prop of that name. */
  base: unknown
  /** The children holding the path. The last of them in the parent's children shows. */
  readonly holders: Array<object>
  /** The holder that shows. */
  shown: object | undefined
}

interface NodeState {
  readonly owned: boolean
  parent: object | undefined
  readonly kids: Array<object>
  /** The path given with the `attach` prop. */
  attach: string | undefined
  /** Where this node is assigned on its parent, if it is. */
  attached: Attached | undefined
  /** On a parent: the paths its children hold. */
  readonly slots: Map<string, Slot>
  /** On a parent: the children whose `attach` path doesn't resolve yet, with the path. */
  readonly pending: Map<object, string>
  /** On a child: the parent it waits on in `pending`. */
  waiting: object | undefined
  /**
   * The last value given per prop, as a copy the caller can't change, also
   * for a dot path that doesn't resolve yet.
   */
  readonly last: Map<string, unknown>
  /** The value each prop's target had before the prop was first set. */
  readonly initial: Map<string, unknown>
  /** The props whose key wasn't on their target before: they are deleted, not set back. */
  readonly absent: Set<string>
  /** What `warn` was already told about this node, by path. */
  warned: Set<string> | undefined
}

const flag = (value: unknown, name: string): boolean =>
  value !== null && typeof value === "object" && (value as Record<string, unknown>)[name] === true

const isObject3D = (node: unknown): node is THREE.Object3D => flag(node, "isObject3D")

const isMaterial = (node: unknown): node is THREE.Material => flag(node, "isMaterial")

const isGeometry = (node: unknown): node is THREE.BufferGeometry => flag(node, "isBufferGeometry")

const isTexture = (value: unknown): value is THREE.Texture => flag(value, "isTexture")

const isProjectionCamera = (
  node: unknown
): node is THREE.PerspectiveCamera | THREE.OrthographicCamera =>
  flag(node, "isPerspectiveCamera") || flag(node, "isOrthographicCamera")

const projectionKeys = new Set([
  "fov",
  "aspect",
  "near",
  "far",
  "zoom",
  "left",
  "right",
  "top",
  "bottom"
])

const resolvePath = (
  root: object,
  path: string
):
  | { readonly target: Record<string, unknown>; readonly key: string }
  | undefined =>
{
  const parts = path.split(".")
  let target = root as Record<string, unknown>
  for (let i = 0; i < parts.length - 1; i++) {
    const next = target[parts[i]!]
    if (next === null || typeof next !== "object") return undefined
    target = next as Record<string, unknown>
  }
  return { target, key: parts[parts.length - 1]! }
}

/**
 * Threlte's setter: `setScalar` for a number, `set(...array)`, `copy`,
 * `set(value)`, else assign. `null` and `undefined` are assigned.
 */
const assign = (
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void => {
  const current = target[key] as any
  if (
    value !== null && value !== undefined && current !== null &&
    typeof current === "object"
  ) {
    if (
      typeof value === "number" && typeof current.setScalar === "function" &&
      current.isColor !== true
    ) {
      current.setScalar(value)
      return
    }
    if (typeof current.set === "function") {
      if (Array.isArray(value)) {
        current.set(...value)
      } else if (
        value !== null && typeof value === "object" &&
        typeof current.copy === "function" &&
        (value as object).constructor === current.constructor
      ) {
        current.copy(value)
      } else {
        current.set(value)
      }
      return
    }
  }
  target[key] = value
}

interface ValueObject {
  clone(): unknown
  equals(other: never): boolean
}

const isValueObject = (value: unknown): value is ValueObject =>
  flag(value, "isVector2") || flag(value, "isVector3") ||
  flag(value, "isVector4") || flag(value, "isColor") ||
  flag(value, "isEuler") || flag(value, "isQuaternion") ||
  flag(value, "isMatrix3") || flag(value, "isMatrix4")

/**
 * A copy of a value object, so restoring it later isn't affected by `set`.
 * Anything else, such as a material or a texture, is kept by reference.
 */
const snapshot = (value: unknown): unknown => isValueObject(value) ? value.clone() : value

/**
 * What `last` keeps of a prop's value: value objects cloned and arrays
 * copied, so a caller changing them in place can't make the next value look
 * the same.
 */
const remember = (value: unknown): unknown => Array.isArray(value) ? value.map(remember) : snapshot(value)

/**
 * Whether a prop's new value would change nothing: value objects of one
 * class by `equals`, arrays element by element, anything else by reference.
 */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false
    return true
  }
  return isValueObject(a) && isValueObject(b) &&
    a.constructor === b.constructor &&
    (a.equals as (other: unknown) => boolean)(b)
}

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Whether new constructor arguments would change nothing: each as
 * `sameValue` compares it, and a plain object, such as a geometry's options,
 * key by key, since one is usually written fresh each render.
 */
const sameArgs = (a: unknown, b: unknown): boolean => {
  if (!Array.isArray(a) || !Array.isArray(b)) return sameValue(a, b)
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x: unknown = a[i]
    const y: unknown = b[i]
    if (sameValue(x, y)) continue
    if (!isPlainObject(x) || !isPlainObject(y)) return false
    const keys = Object.keys(x)
    if (keys.length !== Object.keys(y).length) return false
    for (const key of keys) {
      if (!Object.hasOwn(y, key) || !sameValue(x[key], y[key])) return false
    }
  }
  return true
}

/** Marks `target` for an update when it is a material that gained, lost or swapped a texture. */
const touchTexture = (target: object, before: unknown, after: unknown): void => {
  if (before !== after && isMaterial(target) && (isTexture(before) || isTexture(after))) {
    target.needsUpdate = true
  }
}

/**
 * Clears the bounds an object such as an `InstancedMesh` caches from its
 * geometry, when its `geometry` changes.
 */
const clearBounds = (target: Record<string, unknown>, key: string): void => {
  if (key !== "geometry" || !isObject3D(target)) return
  if (target["boundingBox"] != null) target["boundingBox"] = null
  if (target["boundingSphere"] != null) target["boundingSphere"] = null
}

/**
 * What setting `key` of `target` from `before` asks of Three.js, whoever set
 * it: a material update for a texture or a boolean, a camera's projection,
 * and a parent's cached bounds.
 */
const afterSet = (target: Record<string, unknown>, key: string, before: unknown): void => {
  const after = target[key]
  touchTexture(target, before, after)
  if (isMaterial(target) && typeof after === "boolean" && after !== before) {
    target.needsUpdate = true
  }
  // The camera may be nested, as in `shadow.camera.far` on a light.
  if (isProjectionCamera(target) && projectionKeys.has(key)) {
    target.updateProjectionMatrix()
  }
  if (after !== before) clearBounds(target, key)
}

const disposable = (
  node: object
): node is { dispose(): void } => typeof (node as { dispose?: unknown }).dispose === "function"

const className = (node: object): string => node.constructor.name

/**
 * Creates a `Renderer.Host` for a tree of `vocabulary`, `Three` or what
 * `Three.make` returned, constructing its elements from the vocabulary's
 * catalog. Mount the tree on a scene you own.
 *
 * **When to use**
 *
 * Use to render components into a scene you own and draw. Provide the host
 * as `Renderer.Renderer`, and `Three.Host` with the scene and a way to ask
 * for a frame, and call `dispose` when the tree is gone.
 *
 * **Gotchas**
 *
 * Every Three.js vocabulary shares the `Three.Host` marker, so the types
 * don't check that `vocabulary` is the one the tree renders with. Given
 * another, such as `Three` for a component of a `Three.make` vocabulary,
 * the host throws `Unknown Three.js tag` at the first tag its catalog lacks.
 * `ThreeTest.mount` checks it.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeHost = (
  vocabulary: Pick<Three.Vocabulary<Three.Catalog>, "name" | "catalog">,
  options?: MakeHostOptions | undefined
): Renderer.Host<object> & { readonly dispose: () => void } => {
  const catalog: Three.Catalog = vocabulary.catalog
  const invalidate = options?.invalidate ?? (() => {})
  // oxlint-disable-next-line no-console
  const warn = options?.warn ?? ((message: string) => console.warn(message))

  const states = new WeakMap<object, NodeState>()
  const newState = (owned: boolean): NodeState => ({
    owned,
    parent: undefined,
    kids: [],
    attach: undefined,
    attached: undefined,
    slots: new Map(),
    pending: new Map(),
    waiting: undefined,
    last: new Map(),
    initial: new Map(),
    absent: new Set(),
    warned: undefined
  })
  /** Nodes the host didn't construct, such as the scene, get a state when first seen. */
  const stateOf = (node: object): NodeState => {
    let state = states.get(node)
    if (state === undefined) {
      state = newState(false)
      states.set(node, state)
    }
    return state
  }

  /** Owned objects not yet disposed. */
  const live = new Set<object>()
  const detached = new Set<object>()
  let dirty = false

  /** Tells `warn` about `path` of `node`, once. */
  const warnOnce = (state: NodeState, path: string, message: string): void => {
    state.warned ??= new Set()
    if (state.warned.has(path)) return
    state.warned.add(path)
    warn(message)
  }

  const attachPathOf = (node: object, state: NodeState) =>
    state.attach ??
      (isMaterial(node)
        ? "material"
        : isGeometry(node)
        ? "geometry"
        : undefined)

  /** Shows `value` on `slot`'s path. */
  const show = (slot: Slot, value: unknown): void => {
    const target = slot.target
    if (target === undefined) return
    const before = target[slot.key]
    target[slot.key] = value
    touchTexture(target, before, value)
    clearBounds(target, slot.key)
  }

  /**
   * Puts the path's own value back: its base, or with `own` its original. A
   * key that wasn't there before is deleted, so nothing reads `undefined`
   * from it, as Three.js does from `attributes`.
   */
  const putBack = (slot: Slot, own: boolean): void => {
    const target = slot.target
    if (target === undefined) return
    const before = target[slot.key]
    const value = own ? slot.original : slot.base
    if (!slot.present && value === undefined) {
      delete target[slot.key]
    } else {
      target[slot.key] = slot.original
      if (!own) assign(target, slot.key, slot.base)
    }
    touchTexture(target, before, target[slot.key])
    clearBounds(target, slot.key)
  }

  /**
   * Sets prop `name` back to what its target held before it was first set,
   * or deletes a key that wasn't there.
   */
  const restoreProp = (node: object, state: NodeState, name: string): void => {
    const resolved = resolvePath(node, name)
    if (resolved === undefined || !state.initial.has(name)) return
    const { key, target } = resolved
    const before = target[key]
    if (state.absent.has(name)) delete target[key]
    else assign(target, key, snapshot(state.initial.get(name)))
    afterSet(target, key, before)
  }

  /**
   * Sets a dot-path prop back to what its target held, before the object it
   * is on is replaced, and forgets that target's value.
   */
  const unapply = (node: object, state: NodeState, name: string): void => {
    restoreProp(node, state, name)
    state.initial.delete(name)
    state.absent.delete(name)
  }

  /** Holds again the children waiting on a path under `prefix` of `parent` that may now resolve. */
  const retryPending = (parent: object, state: NodeState, prefix: string): void => {
    const ready: Array<readonly [object, string]> = []
    for (const [child, path] of state.pending) {
      if (path.startsWith(prefix)) ready.push([child, path])
    }
    for (const [child, path] of ready) {
      state.pending.delete(child)
      const childState = stateOf(child)
      childState.waiting = undefined
      hold(parent, child, childState, path, false)
    }
  }

  /** Takes `node` off the children waiting on its parent. */
  const stopWaiting = (node: object, state: NodeState): void => {
    if (state.waiting === undefined) return
    stateOf(state.waiting).pending.delete(node)
    state.waiting = undefined
  }

  /**
   * Runs `change`, which replaces what `path` of `node` holds, and keeps
   * what reaches through it in step: the dot-path props under it are set
   * back on the old object and set again on the new one, the paths children
   * hold under it are resolved again, and children waiting on a path under
   * it try again. A dot-path prop that didn't resolve before is set now if
   * it does.
   */
  const replacing = (
    node: object,
    state: NodeState,
    path: string,
    change: () => void
  ): void => {
    const prefix = path + "."
    const under: Array<readonly [string, unknown]> = []
    for (const [name, value] of state.last) {
      if (name.startsWith(prefix) && !state.slots.has(name)) under.push([name, value])
    }
    for (const [name] of under) unapply(node, state, name)
    change()
    for (const [name, value] of under) applyProp(node, state, name, value)
    for (const [slotPath, slot] of state.slots) {
      if (slotPath.startsWith(prefix)) resync(node, state, slotPath, slot)
    }
    retryPending(node, state, prefix)
  }

  /**
   * Resolves `path` of `parent` again. When the object it ends on was
   * replaced, the old one gets its value back and the new one shows the
   * holder. When the same object's own value was replaced underneath, as
   * `BufferGeometry.copy` does, that is its new original.
   */
  const resync = (parent: object, state: NodeState, path: string, slot: Slot): void => {
    const target = resolvePath(parent, path)?.target
    if (target === slot.target) {
      if (target !== undefined && slot.shown !== undefined && target[slot.key] !== slot.shown) {
        slot.present = slot.key in target
        slot.original = target[slot.key]
        slot.base = state.last.has(path) ? state.last.get(path) : slot.original
        show(slot, slot.shown)
      }
      return
    }
    putBack(slot, true)
    slot.target = target
    if (target === undefined) {
      warnOnce(
        state,
        `attach ${path}`,
        `Three.js: attach path "${path}" no longer resolves on ${className(parent)}`
      )
      return
    }
    slot.present = slot.key in target
    slot.original = target[slot.key]
    slot.base = state.last.has(path) ? state.last.get(path) : slot.original
    if (slot.shown !== undefined) show(slot, slot.shown)
    else putBack(slot, false)
  }

  /**
   * Shows the holder of `slot` that comes last in the parent's children,
   * or the path's base once none is left.
   */
  const refresh = (parent: object, parentState: NodeState, slot: Slot, path: string): void => {
    let top: object | undefined
    let at = -1
    for (const holder of slot.holders) {
      const index = parentState.kids.indexOf(holder)
      if (index >= at) {
        at = index
        top = holder
      }
    }
    if (top === slot.shown) return
    slot.shown = top
    replacing(parent, parentState, path, () => {
      if (top !== undefined) {
        show(slot, top)
        return
      }
      parentState.slots.delete(path)
      putBack(slot, false)
    })
  }

  /**
   * Adds `node` to the children holding `path` on `parent`. An `implicit`
   * path, `material` or `geometry`, is taken only where the parent has one.
   */
  const hold = (
    parent: object,
    node: object,
    state: NodeState,
    path: string,
    implicit: boolean
  ): void => {
    const parentState = stateOf(parent)
    let slot = parentState.slots.get(path)
    if (slot === undefined) {
      const resolved = resolvePath(parent, path)
      if (resolved === undefined) {
        warnOnce(
          state,
          `attach ${path}`,
          `Three.js: attach path "${path}" doesn't resolve on ${className(parent)}`
        )
        // Tried again when an object on the path is set.
        parentState.pending.set(node, path)
        state.waiting = parent
        return
      }
      const present = resolved.key in resolved.target
      if (implicit && !present) {
        warnOnce(
          state,
          `attach ${path}`,
          `Three.js: ${className(node)} has no attach path, and ${className(parent)} has no ${path} for it`
        )
        return
      }
      const current = resolved.target[resolved.key]
      // A prop that set this path replaced the parent's own value, which is
      // what disposal puts back.
      const original = parentState.initial.has(path) && !isValueObject(current)
        ? parentState.initial.get(path)
        : current
      slot = {
        target: resolved.target,
        key: resolved.key,
        present,
        original,
        base: current,
        holders: [],
        shown: undefined
      }
      parentState.slots.set(path, slot)
    }
    slot.holders.push(node)
    state.attached = { parent, path }
    refresh(parent, parentState, slot, path)
  }

  /** Takes `node` off the children holding its path. */
  const release = (node: object, state: NodeState, attached: Attached): void => {
    state.attached = undefined
    const parentState = stateOf(attached.parent)
    const slot = parentState.slots.get(attached.path)
    if (slot === undefined) return
    const index = slot.holders.indexOf(node)
    if (index < 0) return
    slot.holders.splice(index, 1)
    refresh(attached.parent, parentState, slot, attached.path)
  }

  const attachThree = (parent: object, node: object): void => {
    if (node instanceof TextNode || parent instanceof Container) return
    const state = stateOf(node)
    stopWaiting(node, state)
    const path = attachPathOf(node, state)
    const attached = state.attached
    if (attached !== undefined) {
      // A move among the children holding the same path: only which one
      // shows may change.
      if (attached.parent === parent && attached.path === path) {
        const parentState = stateOf(parent)
        const slot = parentState.slots.get(path)
        if (slot !== undefined) refresh(parent, parentState, slot, path)
        return
      }
      release(node, state, attached)
    }
    if (path !== undefined) {
      hold(parent, node, state, path, state.attach === undefined)
      return
    }
    if (!isObject3D(parent)) {
      warnOnce(
        state,
        "add",
        `Three.js: ${className(node)} has no attach path, and ${className(parent)} isn't an Object3D to add it to`
      )
      return
    }
    if (!isObject3D(node)) {
      warnOnce(
        state,
        "add",
        `Three.js: ${className(node)} isn't an Object3D and has no attach path, so it isn't added to ${
          className(parent)
        }`
      )
      return
    }
    // A move within the same parent reorders its children, with no
    // `removed` and `added` events.
    const moving = node.parent === parent
    if (moving) parent.children.splice(parent.children.indexOf(node), 1)
    else if (node.parent !== null) node.parent.remove(node)
    // Place it before the next logical sibling that Three.js parents here.
    const siblings = stateOf(parent).kids
    let index = parent.children.length
    for (let i = siblings.indexOf(node) + 1; i < siblings.length; i++) {
      const sibling = siblings[i]
      if (isObject3D(sibling) && sibling.parent === parent) {
        index = parent.children.indexOf(sibling)
        break
      }
    }
    parent.children.splice(index, 0, node)
    if (moving) return
    node.parent = parent
    node.dispatchEvent({ type: "added" })
    parent.dispatchEvent({ type: "childadded", child: node })
  }

  const detachThree = (node: object): void => {
    const state = states.get(node)
    if (state !== undefined) stopWaiting(node, state)
    if (state?.attached !== undefined) {
      release(node, state, state.attached)
      return
    }
    if (isObject3D(node) && node.parent !== null) node.parent.remove(node)
  }

  /**
   * Puts back what `node`'s props and attached children replaced, so its
   * `dispose` frees only what is its own, never a value a prop gave.
   */
  const restoreOwn = (node: object, state: NodeState): void => {
    // Props through a path first, while the objects they reach are shown.
    for (const name of Array.from(state.initial.keys())) {
      if (name.includes(".") && !state.slots.has(name)) unapply(node, state, name)
    }
    for (const slot of state.slots.values()) putBack(slot, true)
    for (const [name, initial] of state.initial) {
      if (state.slots.has(name)) continue
      const resolved = resolvePath(node, name)
      if (resolved === undefined) continue
      const current = resolved.target[resolved.key]
      if (state.absent.has(name)) delete resolved.target[resolved.key]
      // A value object was set in place, so it is still the node's own.
      else if (current !== initial && !isValueObject(current)) {
        resolved.target[resolved.key] = initial
      }
    }
  }

  const disposeOne = (node: object): void => {
    if (!live.delete(node) || !disposable(node)) return
    const state = states.get(node)
    if (state !== undefined) restoreOwn(node, state)
    node.dispose()
  }

  const disposeTree = (node: object): void => {
    for (const child of states.get(node)?.kids ?? []) disposeTree(child)
    disposeOne(node)
  }

  const dispose = (): void => {
    // A copy: disposing removes from `live`.
    for (const node of Array.from(live)) disposeOne(node)
    detached.clear()
  }

  /**
   * Sets prop `name` of `node` to `value`, or back to what its target held
   * before when `value` is `undefined`. Returns whether the path resolved.
   */
  const applyProp = (
    node: object,
    state: NodeState,
    name: string,
    value: unknown
  ): boolean => {
    const resolved = resolvePath(node, name)
    if (resolved === undefined) {
      warnOnce(
        state,
        `prop ${name}`,
        `Three.js: prop path "${name}" doesn't resolve on ${className(node)}`
      )
      return false
    }
    const { key, target } = resolved
    if (target === node && !(key in node)) {
      warnOnce(
        state,
        `prop ${name}`,
        `Three.js: prop "${name}" isn't a field of ${className(node)}`
      )
    }
    if (!state.initial.has(name)) {
      state.initial.set(name, snapshot(target[key]))
      if (!(key in target)) state.absent.add(name)
    }
    if (value === undefined) {
      restoreProp(node, state, name)
      return true
    }
    const before = target[key]
    assign(target, key, value)
    afterSet(target, key, before)
    return true
  }

  /** Copies a geometry built from `args` into `node`, keeping the props it was given. */
  const setArgs = (
    node: THREE.BufferGeometry,
    state: NodeState,
    args: ReadonlyArray<unknown>
  ): void => {
    const fresh = new (node.constructor as Three.Constructor)(
      ...args
    ) as THREE.BufferGeometry
    const userData = node.userData
    // The renderer drops the old buffers on `dispose`, and uploads the new
    // ones on the next frame.
    node.dispose()
    // `copy` writes into `drawRange`, which may be an object a prop gave.
    node.drawRange = { start: 0, count: Infinity }
    node.copy(fresh)
    node.userData = userData // A geometry such as `BoxGeometry` keeps the args it was built from in
     // `parameters`, which `copy` leaves alone. `fresh` is dropped, so its
    // object can be shared.
    ;(node as { parameters?: unknown }).parameters = (fresh as { parameters?: unknown }).parameters
    fresh.dispose()
    // `copy` replaced `index`, `attributes` and the rest: what children hold
    // goes on the new ones, and children waiting on a path try again.
    for (const [path, slot] of state.slots) resync(node, state, path, slot)
    retryPending(node, state, "")
    // `copy` also took `name` and `drawRange` from `fresh`: set the props
    // again. A dot path reaches a new object, whose value is its own.
    for (const [name, value] of state.last) {
      if (name !== "args" && name !== "attach" && !state.slots.has(name)) {
        if (name.includes(".")) {
          state.initial.delete(name)
          state.absent.delete(name)
        }
        applyProp(node, state, name, value)
      }
    }
    // The object showing this geometry may cache bounds from its old shape.
    const attached = state.attached
    if (attached !== undefined) {
      const slot = stateOf(attached.parent).slots.get(attached.path)
      if (slot?.target !== undefined) clearBounds(slot.target, slot.key)
    }
  }

  const setProp = (node: object, name: string, value: unknown): void => {
    if (node instanceof TextNode || node instanceof Container) return
    const state = stateOf(node)
    if (state.last.has(name) && (name === "args" ? sameArgs : sameValue)(state.last.get(name), value)) return
    if (name === "args") {
      state.last.set(name, remember(value))
      if (!isGeometry(node)) {
        warnOnce(
          state,
          "args",
          `Three.js: new args on ${className(node)} take effect only with a new key`
        )
        return
      }
      setArgs(node, state, (value ?? []) as ReadonlyArray<unknown>)
    } else if (name === "attach") {
      state.last.set(name, value)
      state.attach = value === undefined ? undefined : String(value)
      if (state.parent !== undefined) {
        detachThree(node)
        attachThree(state.parent, node)
      }
    } else {
      const slot = state.slots.get(name)
      if (slot !== undefined) {
        // A child holds this path and shows: the prop is what shows once
        // none does.
        if (!state.initial.has(name)) {
          state.initial.set(name, snapshot(slot.original))
        }
        slot.base = value === undefined
          ? snapshot(state.initial.get(name))
          : value
        state.last.set(name, remember(value))
      } else {
        let applied = false
        replacing(node, state, name, () => {
          applied = applyProp(node, state, name, value)
        })
        // Kept also when the path doesn't resolve, to be set once it does,
        // as when a child arrives on it.
        state.last.set(name, remember(value))
        if (!applied) return
      }
    }
    dirty = true
  }

  const host: Renderer.Host<object> & { readonly dispose: () => void } = {
    createElement(tag, props) {
      const Class = Object.hasOwn(catalog, tag) ? catalog[tag] : undefined
      if (Class === undefined) {
        throw new Error(`Unknown Three.js tag: <${tag}>`)
      }
      const args = props["args"] as ReadonlyArray<unknown> | undefined
      const node = args === undefined ? new Class() : new Class(...args)
      const state = newState(true)
      // The `setProp` of the same args that follows is then skipped.
      if (args !== undefined) state.last.set("args", remember(args))
      states.set(node, state)
      live.add(node)
      return node
    },
    createText: (text) => new TextNode(text),
    setText(node, text) {
      if (node instanceof TextNode) node.text = text
    },
    // Attributes have no meaning in a scene graph; `name` is a prop.
    setAttr() {},
    setProp,
    insertBefore(parent, node, ref) {
      const state = stateOf(node)
      if (state.parent !== undefined) {
        const kids = stateOf(state.parent).kids
        kids.splice(kids.indexOf(node), 1)
      }
      const kids = stateOf(parent).kids
      const index = ref === undefined ? -1 : kids.indexOf(ref)
      if (index < 0) kids.push(node)
      else kids.splice(index, 0, node)
      state.parent = parent
      detached.delete(node)
      if (parent instanceof Container) detachThree(node)
      else attachThree(parent, node)
      dirty = true
    },
    remove(node) {
      const state = stateOf(node)
      if (state.parent !== undefined) {
        const kids = stateOf(state.parent).kids
        kids.splice(kids.indexOf(node), 1)
        state.parent = undefined
      }
      detachThree(node)
      detached.add(node)
      dirty = true
    },
    parentOf: (node) => states.get(node)?.parent,
    nextOf(node) {
      const parent = states.get(node)?.parent
      if (parent === undefined) return undefined
      const kids = stateOf(parent).kids
      return kids[kids.indexOf(node) + 1]
    },
    // No element takes events.
    setEvents() {},
    elements: [vocabulary.name],
    controlled: new Set(),
    runsMounts: true,
    createContainer: () => new Container(),
    commit() {
      for (const node of detached) {
        // Still out of the tree at the end of the flush: it left for good.
        if (states.get(node)?.parent === undefined) disposeTree(node)
      }
      detached.clear()
      if (dirty) {
        dirty = false
        invalidate()
      }
    },
    dispose
  }
  return host
}
