/**
 * How the host follows what the renderer asks of it: the tree, props, attach,
 * ownership and the end of a flush. Each test drives a `Stage` component
 * through views given as steps, and checks the Three.js objects.
 */
import { Three, ThreeHost } from "@effect/ui-three"
import { ThreeTest } from "@effect/ui-three/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import type * as View from "effect/ui/View"
import * as THREE from "three"
import { vi } from "vitest"

type H = Three.H<number>
type Step = (h: H) => View.Content<number>

/** A component whose Model is the index of the step its view renders. */
const stage = (steps: ReadonlyArray<Step>) =>
  Three.component({
    name: "Stage",
    model: Schema.Number,
    message: Schema.Number
  }).make({
    init: () => 0,
    update: (_, step) => step,
    view: (h, step) => steps[step]!(h)
  })

const setup = Effect.fnUntraced(function*(
  steps: ReadonlyArray<Step>,
  warn?: (message: string) => void
) {
  let invalidated = 0
  const invalidate = () => {
    invalidated++
  }
  const { root, scene, settle } = yield* ThreeTest.mount(stage(steps), {}, { invalidate, warn })
  const go = (step: number) => Effect.andThen(Effect.sync(() => root.send(step)), settle)
  const top = () => scene.children[0]!
  const names = (object: THREE.Object3D) => object.children.map((child) => child.name)
  return { scene, go, top, names, invalidations: () => invalidated }
})

const onDispose = (object: { addEventListener: (...args: any) => void }) => {
  const seen = { disposed: false, count: 0 }
  object.addEventListener("dispose", () => {
    seen.disposed = true
    seen.count++
  })
  return seen
}

const group = (h: H, name: string) => h.group.key(name).props({ name })

const namedMaterial = (h: H, key: string) => h.meshBasicMaterial.key(key).props({ name: key })

const Extra = Three.make({ ...Three.core, texture: THREE.Texture, attribute: THREE.BufferAttribute })

type ExtraStep = (h: Three.HOf<typeof Extra.catalog, number>) => View.Content<number>

/** `setup`, for a stage in the `Extra` vocabulary. */
const setupExtra = Effect.fnUntraced(function*(steps: ReadonlyArray<ExtraStep>) {
  const App = Extra.component({
    name: "Stage",
    model: Schema.Number,
    message: Schema.Number
  }).make({
    init: () => 0,
    update: (_, step) => step,
    view: (h, step) => steps[step]!(h)
  })
  const { root, scene, settle } = yield* ThreeTest.mount(App, {}, { vocabulary: Extra })
  const go = (step: number) => Effect.andThen(Effect.sync(() => root.send(step)), settle)
  return { go, top: () => scene.children[0]! }
})

const colors = new Float32Array(72)
const indices = new Uint16Array(36)

/** A grid helper that keeps the material it was constructed with. */
class Grid extends THREE.GridHelper {
  readonly own = this.material as THREE.Material
}

const Grids = Three.make({ ...Three.core, grid: Grid })

describe("ThreeHost", () => {
  describe("tree", () => {
    it.effect("follows keyed inserts, moves and removals, keeping each object", () =>
      Effect.gen(function*() {
        const { go, names, top } = yield* setup([
          (h) => h.group(group(h, "a"), group(h, "b"), group(h, "c")),
          (h) => h.group(group(h, "c"), group(h, "a"), group(h, "b")),
          (h) => h.group(group(h, "a"), group(h, "x"), group(h, "b")),
          (h) => h.group(group(h, "b"))
        ])
        assert.deepStrictEqual(names(top()), ["a", "b", "c"])
        const [a, b, c] = top().children
        yield* go(1)
        assert.deepStrictEqual(names(top()), ["c", "a", "b"])
        assert.deepStrictEqual(top().children, [c, a, b])
        yield* go(2)
        assert.deepStrictEqual(names(top()), ["a", "x", "b"])
        assert.strictEqual(top().children[0], a)
        assert.strictEqual(top().children[2], b)
        assert.isNull(c!.parent)
        yield* go(3)
        assert.deepStrictEqual(top().children, [b])
      }))

    it.effect("places a keyed insert among siblings that are attached, not added", () =>
      Effect.gen(function*() {
        const { go, names, top } = yield* setup([
          (h) => h.group(h.mesh(group(h, "a"), h.meshBasicMaterial.key("m"), group(h, "b"))),
          (h) => h.group(h.mesh(group(h, "a"), group(h, "x"), h.meshBasicMaterial.key("m"), group(h, "b")))
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.deepStrictEqual(names(mesh), ["a", "b"])
        yield* go(1)
        assert.deepStrictEqual(names(mesh), ["a", "x", "b"])
      }))

    it.effect("keeps siblings in order beside a child component that renders nothing", () =>
      Effect.gen(function*() {
        const Nothing = Three.component({
          name: "Nothing",
          model: Schema.Null,
          message: Schema.Never
        }).make({
          init: () => null,
          update: (model) => model,
          view: (h) => h.text("")
        })
        const { go, names, top } = yield* setup([
          (h) => h.group(group(h, "a"), Nothing(h, { key: "n" }), group(h, "b")),
          (h) => h.group(group(h, "a"), group(h, "b")),
          (h) => h.group(group(h, "a"), Nothing(h, { key: "n" }), group(h, "b"))
        ])
        assert.deepStrictEqual(names(top()), ["a", "b"])
        yield* go(1)
        assert.deepStrictEqual(names(top()), ["a", "b"])
        yield* go(2)
        assert.deepStrictEqual(names(top()), ["a", "b"])
      }))

    it.effect("keeps a node moved within one flush, and its owned children", () =>
      Effect.gen(function*() {
        const mesh = (h: H, name: string) => h.mesh.key(name).props({ name }).children(h.meshBasicMaterial)
        const { go, names, top } = yield* setup([
          (h) => h.group(mesh(h, "a"), mesh(h, "b")),
          (h) => h.group(mesh(h, "b"), mesh(h, "a"))
        ])
        const a = top().children[0] as THREE.Mesh
        const material = onDispose(a.material as THREE.Material)
        yield* go(1)
        assert.deepStrictEqual(names(top()), ["b", "a"])
        assert.strictEqual(top().children[1], a)
        assert.isFalse(material.disposed)
      }))

    it.effect("reorders a parent's children without removing and adding them", () =>
      Effect.gen(function*() {
        const { go, names, top } = yield* setup([
          (h) => h.group(group(h, "a"), group(h, "b"), group(h, "c")),
          (h) => h.group(group(h, "c"), group(h, "b"), group(h, "a"))
        ])
        const events: Array<string> = []
        for (const child of top().children) {
          child.addEventListener("removed", () => events.push(`removed ${child.name}`))
          child.addEventListener("added", () => events.push(`added ${child.name}`))
        }
        yield* go(1)
        assert.deepStrictEqual(names(top()), ["c", "b", "a"])
        assert.deepStrictEqual(events, [])
      }))

    it.effect("parks a kept-alive subtree out of the scene and brings it back", () =>
      Effect.gen(function*() {
        const Child = Three.component({
          name: "Child",
          model: Schema.Null,
          message: Schema.Never
        }).make({
          init: () => null,
          update: (model) => model,
          view: (h) => h.mesh.props({ name: "kept" }).children(h.meshBasicMaterial)
        })
        const Parent = Three.component({
          name: "Parent",
          model: Schema.Number,
          message: Schema.Number
        }).make({
          init: () => 0,
          update: (_, step) => step,
          view: (h, step) =>
            step === 0
              ? h.group(h.keepAlive((s) => Child(s, { key: "c" })))
              : h.group(h.keepAlive(() => null))
        })
        const { root, scene, settle } = yield* ThreeTest.mount(Parent, {})
        const go = (step: number) => Effect.andThen(Effect.sync(() => root.send(step)), settle)
        const top = () => scene.children[0]!
        const kept = top().children[0] as THREE.Mesh
        assert.strictEqual(kept.name, "kept")
        const material = onDispose(kept.material as THREE.Material)
        yield* go(1)
        assert.deepStrictEqual(top().children, [])
        assert.isFalse(material.disposed)
        yield* go(0)
        assert.deepStrictEqual(top().children, [kept])
        assert.isFalse(material.disposed)
      }))
  })

  describe("props", () => {
    it.effect("restores what a prop's target held once the prop goes away", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh.props({ position: [1, 2, 3], scale: 2, visible: false })
                .children(h.meshStandardMaterial.props({ color: "red" }))
            ),
          (h) => h.group(h.mesh.children(h.meshStandardMaterial))
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.deepStrictEqual(mesh.position.toArray(), [1, 2, 3])
        assert.deepStrictEqual(mesh.scale.toArray(), [2, 2, 2])
        assert.isFalse(mesh.visible)
        yield* go(1)
        assert.strictEqual(top().children[0], mesh)
        assert.deepStrictEqual(mesh.position.toArray(), [0, 0, 0])
        assert.deepStrictEqual(mesh.scale.toArray(), [1, 1, 1])
        assert.isTrue(mesh.visible)
        const material = mesh.material as THREE.MeshStandardMaterial
        assert.strictEqual(material.color.getHexString(), "ffffff")
      }))

    it.effect("keeps a copy of the last value, so changing it in place can't hide the next", () =>
      Effect.gen(function*() {
        const position = new THREE.Vector3(1, 0, 0)
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh.props({ position })),
          (h) => h.group(h.mesh.props({ position: new THREE.Vector3(5, 0, 0) }))
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.strictEqual(mesh.position.x, 1)
        position.set(5, 0, 0)
        yield* go(1)
        assert.strictEqual(mesh.position.x, 5)
      }))

    it.effect("assigns null as it is, also over a value object", () =>
      Effect.gen(function*() {
        const texture = new THREE.Texture()
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.instancedMesh.args(undefined, undefined, 1).children(h.meshBasicMaterial.props({ map: texture }))
            ),
          (h) =>
            h.group(
              h.instancedMesh.args(undefined, undefined, 1).props({ boundingBox: null }).children(
                h.meshBasicMaterial.props({ map: null })
              )
            )
        ])
        const mesh = top().children[0] as THREE.InstancedMesh
        mesh.computeBoundingBox()
        assert.strictEqual((mesh.material as THREE.MeshBasicMaterial).map, texture)
        yield* go(1)
        assert.isNull((mesh.material as THREE.MeshBasicMaterial).map)
        assert.isNull(mesh.boundingBox)
      }))

    it.effect("sets a dot-path prop back on an object it leaves, with what that asks of Three.js", () =>
      Effect.gen(function*() {
        const a = new THREE.MeshBasicMaterial()
        const b = new THREE.MeshBasicMaterial()
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh.props({ material: a }).prop("material.transparent", true)),
          (h) => h.group(h.mesh.props({ material: b }).prop("material.transparent", true))
        ])
        assert.strictEqual((top().children[0] as THREE.Mesh).material, a)
        assert.isTrue(a.transparent)
        const version = a.version
        yield* go(1)
        assert.isFalse(a.transparent)
        assert.strictEqual(a.version, version + 1)
        assert.isTrue(b.transparent)
      }))

    it.effect("sets a dot-path prop once a child makes its path resolve", () =>
      Effect.gen(function*() {
        // One array, so the renderer doesn't set the prop again: only the host
        // can set it once the texture arrives.
        const repeat2 = [2, 2]
        const withMap: ExtraStep = (h) =>
          h.mesh(h.meshBasicMaterial.prop("map.repeat", repeat2).children(h.texture.attach("map")))
        const later = yield* setupExtra([
          (h) => h.mesh(h.meshBasicMaterial.prop("map.repeat", repeat2)),
          withMap
        ])
        yield* later.go(1)
        const atOnce = yield* setupExtra([withMap])
        const repeat = (top: THREE.Object3D) =>
          ((top as THREE.Mesh).material as THREE.MeshBasicMaterial).map!.repeat.toArray()
        assert.deepStrictEqual(repeat(later.top()), [2, 2])
        assert.deepStrictEqual(repeat(atOnce.top()), [2, 2])
      }))

    it.effect("skips values identical to the last ones, fresh arrays included", () =>
      Effect.gen(function*() {
        const view: Step = (h) => h.group(h.mesh.props({ position: [1, 2, 3], visible: true }))
        const { go, invalidations, top } = yield* setup([view, view])
        const set = vi.spyOn(top().children[0]!.position, "set")
        const before = invalidations()
        yield* go(1)
        assert.strictEqual(set.mock.calls.length, 0)
        assert.strictEqual(invalidations(), before)
      }))

    it.effect("compares value objects by equals", () =>
      Effect.gen(function*() {
        const view = (order: THREE.EulerOrder): Step => (h) =>
          h.group(
            h.mesh.props({
              position: new THREE.Vector3(1, 2, 3),
              rotation: new THREE.Euler(0, 1, 0, order)
            }).children(h.meshStandardMaterial.props({ color: new THREE.Color("red") }))
          )
        const { go, invalidations, top } = yield* setup([view("XYZ"), view("XYZ"), view("ZYX")])
        const mesh = top().children[0] as THREE.Mesh
        const before = invalidations()
        yield* go(1)
        assert.strictEqual(invalidations(), before)
        yield* go(2)
        assert.strictEqual(invalidations(), before + 1)
        assert.strictEqual(mesh.rotation.order, "ZYX")
      }))

    it.effect("compares anything else by reference", () =>
      Effect.gen(function*() {
        const view: Step = (h) => h.group(h.mesh(h.boxGeometry.props({ drawRange: { start: 0, count: 3 } })))
        const { go, top } = yield* setup([view, view])
        const geometry = (top().children[0] as THREE.Mesh).geometry
        const range = geometry.drawRange
        yield* go(1)
        assert.notStrictEqual(geometry.drawRange, range)
        assert.deepStrictEqual(geometry.drawRange, { start: 0, count: 3 })
      }))

    it.effect("sets a nested field through a dot path and restores it", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh.prop("position.x", 3).prop("material.opacity", 0.5)),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.deepStrictEqual(mesh.position.toArray(), [3, 0, 0])
        assert.strictEqual((mesh.material as THREE.Material).opacity, 0.5)
        yield* go(1)
        assert.deepStrictEqual(mesh.position.toArray(), [0, 0, 0])
        assert.strictEqual((mesh.material as THREE.Material).opacity, 1)
      }))

    it.effect("updates a camera's projection when a projection prop changes", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.perspectiveCamera),
          (h) => h.group(h.perspectiveCamera.props({ fov: 30, aspect: 2 }))
        ])
        const camera = top().children[0] as THREE.PerspectiveCamera
        yield* go(1)
        assert.deepStrictEqual(
          camera.projectionMatrix.toArray(),
          new THREE.PerspectiveCamera(30, 2).projectionMatrix.toArray()
        )
      }))

    it.effect("updates a nested camera's projection, such as a light's shadow camera", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.directionalLight),
          (h) => h.group(h.directionalLight.prop("shadow.camera.far", 50))
        ])
        const light = top().children[0] as THREE.DirectionalLight
        yield* go(1)
        assert.deepStrictEqual(
          light.shadow.camera.projectionMatrix.toArray(),
          new THREE.OrthographicCamera(-5, 5, 5, -5, 0.5, 50).projectionMatrix.toArray()
        )
      }))

    it.effect("marks a material for an update when a boolean prop changes", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.meshStandardMaterial)),
          (h) => h.group(h.mesh(h.meshStandardMaterial.props({ transparent: true }))),
          (h) => h.group(h.mesh(h.meshStandardMaterial))
        ])
        const material = (top().children[0] as THREE.Mesh).material as THREE.Material
        const version = material.version
        yield* go(1)
        assert.strictEqual(material.version, version + 1)
        yield* go(2)
        assert.strictEqual(material.version, version + 2)
      }))

    it.effect("marks a material for an update when a texture prop comes or goes", () =>
      Effect.gen(function*() {
        const texture = new THREE.Texture()
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.meshStandardMaterial)),
          (h) => h.group(h.mesh(h.meshStandardMaterial.props({ map: texture }))),
          (h) => h.group(h.mesh(h.meshStandardMaterial))
        ])
        const material = (top().children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial
        const version = material.version
        yield* go(1)
        assert.strictEqual(material.map, texture)
        assert.strictEqual(material.version, version + 1)
        yield* go(2)
        assert.isNull(material.map)
        assert.strictEqual(material.version, version + 2)
      }))
  })

  describe("constructor arguments", () => {
    it.effect("compares plain-object args key by key", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []
        const view: Step = (h) => h.group(h.mesh(h.meshStandardMaterial.args({ color: "red", roughness: 0.5 })))
        const { go } = yield* setup([view, view], (message) => messages.push(message))
        yield* go(1)
        assert.deepStrictEqual(messages, [])
      }))

    it.effect("constructs with the args the renderer passes at creation", () =>
      Effect.gen(function*() {
        const copy = vi.spyOn(THREE.BufferGeometry.prototype, "copy")
        yield* Effect.addFinalizer(() => Effect.sync(() => copy.mockRestore()))
        const { top } = yield* setup([
          (h) =>
            h.group(
              h.instancedMesh.props({ name: "many" }).args(
                undefined,
                undefined,
                5
              )
                .children(h.boxGeometry.args(2, 3, 4), h.meshBasicMaterial)
            )
        ])
        // An InstancedMesh sizes its instance buffer only in its constructor.
        const mesh = top().children[0] as THREE.InstancedMesh
        assert.strictEqual(mesh.count, 5)
        assert.strictEqual(mesh.instanceMatrix.count, 5)
        assert.deepStrictEqual(
          (mesh.geometry as THREE.BoxGeometry).parameters,
          {
            width: 2,
            height: 3,
            depth: 4,
            widthSegments: 1,
            heightSegments: 1,
            depthSegments: 1
          }
        )
        // The args reach `setProp` again after creation and are skipped, so
        // the geometry isn't copied again.
        assert.strictEqual(copy.mock.calls.length, 0)
      }))

    it.effect("copies new args into a geometry, keeping the object", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.boxGeometry.args(1, 1, 1))),
          (h) => h.group(h.mesh(h.boxGeometry.args(2, 3, 4)))
        ])
        const mesh = top().children[0] as THREE.Mesh
        const geometry = mesh.geometry as THREE.BoxGeometry
        assert.strictEqual(geometry.parameters.width, 1)
        yield* go(1)
        assert.strictEqual(mesh.geometry, geometry)
        assert.strictEqual(geometry.parameters.width, 2)
        geometry.computeBoundingBox()
        assert.deepStrictEqual(geometry.boundingBox!.max.toArray(), [1, 1.5, 2])
      }))

    it.effect("keeps a geometry's other props and frees its old buffers on new args", () =>
      Effect.gen(function*() {
        const range = { start: 0, count: 6 }
        const box = (size: number): Step => (h) =>
          h.group(h.mesh(h.boxGeometry.args(size, size, size).props({ name: "box", drawRange: range })))
        const { go, top } = yield* setup([box(1), box(2)])
        const geometry = (top().children[0] as THREE.Mesh).geometry as THREE.BoxGeometry
        const seen = onDispose(geometry)
        assert.strictEqual(geometry.drawRange, range)
        yield* go(1)
        assert.strictEqual(geometry.parameters.width, 2)
        assert.isTrue(seen.disposed)
        assert.strictEqual(geometry.name, "box")
        assert.strictEqual(geometry.drawRange, range)
        assert.deepStrictEqual(range, { start: 0, count: 6 })
      }))

    it.effect("keeps a geometry's userData, and what is attached to it, on new args", () =>
      Effect.gen(function*() {
        const box = (size: number): Step => (h) =>
          h.group(h.mesh(h.boxGeometry.args(size, size, size).children(h.group.attach("userData.tag"))))
        const { go, top } = yield* setup([box(1), box(2)])
        const geometry = (top().children[0] as THREE.Mesh).geometry as THREE.BoxGeometry
        const userData = geometry.userData
        const tag = userData.tag
        assert.instanceOf(tag, THREE.Group)
        yield* go(1)
        assert.strictEqual(geometry.parameters.width, 2)
        assert.strictEqual(geometry.userData, userData)
        assert.strictEqual(geometry.userData.tag, tag)
      }))
  })

  describe("attach", () => {
    it.effect("assigns material and geometry children and restores the defaults", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh(
                h.sphereGeometry,
                h.meshStandardMaterial.props({ color: "red" })
              )
            ),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.instanceOf(mesh.geometry, THREE.SphereGeometry)
        assert.instanceOf(mesh.material, THREE.MeshStandardMaterial)
        const geometry = onDispose(mesh.geometry)
        const material = onDispose(mesh.material as THREE.Material)
        yield* go(1)
        assert.strictEqual(top().children[0], mesh)
        assert.notInstanceOf(mesh.geometry, THREE.SphereGeometry)
        assert.instanceOf(mesh.material, THREE.MeshBasicMaterial)
        assert.isTrue(geometry.disposed)
        assert.isTrue(material.disposed)
      }))

    it.effect("assigns a child to the path given with attach instead of adding it", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.perspectiveCamera.attach("userData.camera"))),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.deepStrictEqual(mesh.children, [])
        assert.instanceOf(mesh.userData.camera, THREE.PerspectiveCamera)
        yield* go(1)
        assert.isFalse("camera" in mesh.userData)
      }))

    it.effect("moves a child when its attach path changes, and adds it once it has none", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.perspectiveCamera.attach("userData.a"))),
          (h) => h.group(h.mesh(h.perspectiveCamera.attach("userData.b"))),
          (h) => h.group(h.mesh(h.perspectiveCamera))
        ])
        const mesh = top().children[0] as THREE.Mesh
        const camera = mesh.userData.a
        assert.instanceOf(camera, THREE.PerspectiveCamera)
        yield* go(1)
        assert.isUndefined(mesh.userData.a)
        assert.strictEqual(mesh.userData.b, camera)
        assert.deepStrictEqual(mesh.children, [])
        yield* go(2)
        assert.isFalse("b" in mesh.userData)
        assert.deepStrictEqual(mesh.children, [camera])
      }))

    it.effect("deletes a key it created once its last holder leaves", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setupExtra([
          (h) => h.mesh(h.boxGeometry(h.attribute.args(colors, 3).attach("attributes.color"))),
          (h) => h.mesh(h.boxGeometry)
        ])
        const geometry = (top() as THREE.Mesh).geometry
        assert.instanceOf(geometry.attributes.color, THREE.BufferAttribute)
        yield* go(1)
        assert.isFalse("color" in geometry.attributes)
      }))

    it.effect("keeps the parent's prop as what a held path shows after new args", () =>
      Effect.gen(function*() {
        // Of the box's own index's class, so the prop is copied into it.
        const own = new THREE.Uint16BufferAttribute(new Uint16Array(6), 1)
        const box = (size: number, held: boolean): ExtraStep => (h) =>
          h.mesh(
            h.boxGeometry.args(size, size, size).props({ index: own }).children(
              held && h.attribute.key("index").args(indices, 1).attach("index")
            )
          )
        const { go, top } = yield* setupExtra([box(1, true), box(2, true), box(2, false)])
        const geometry = (top() as THREE.Mesh).geometry
        assert.strictEqual(geometry.index!.array, indices)
        yield* go(1)
        assert.strictEqual(geometry.index!.array, indices)
        yield* go(2)
        // The prop's value, which a `BufferAttribute` takes by `copy`.
        assert.strictEqual(geometry.index!.count, own.count)
      }))

    it.effect("holds a child whose attach path resolves only later", () =>
      Effect.gen(function*() {
        const slot: { map?: THREE.Texture } = {}
        const { go, top } = yield* setupExtra([
          (h) => h.mesh(h.texture.attach("userData.slot.map")),
          (h) => h.mesh.prop("userData.slot", slot).children(h.texture.attach("userData.slot.map"))
        ])
        yield* go(1)
        assert.instanceOf(slot.map, THREE.Texture)
        assert.strictEqual((top() as THREE.Mesh).userData.slot, slot)
      }))

    it.effect("keeps what children hold on a geometry across new args", () =>
      Effect.gen(function*() {
        const box = (size: number): ExtraStep => (h) =>
          h.mesh(
            h.boxGeometry.args(size, size, size).children(
              h.attribute.key("color").args(colors, 3).attach("attributes.color"),
              h.attribute.key("index").args(indices, 1).attach("index")
            )
          )
        const { go, top } = yield* setupExtra([box(1), box(2), (h) => h.mesh(h.boxGeometry.args(2, 2, 2))])
        const geometry = (top() as THREE.Mesh).geometry as THREE.BoxGeometry
        const color = geometry.attributes.color
        const index = geometry.index
        assert.instanceOf(color, THREE.BufferAttribute)
        assert.strictEqual(index!.array, indices)
        yield* go(1)
        assert.strictEqual(geometry.parameters.width, 2)
        assert.strictEqual(geometry.attributes.color, color)
        assert.strictEqual(geometry.index, index)
        yield* go(2)
        assert.isFalse("color" in geometry.attributes)
        assert.isNotNull(geometry.index)
        assert.notStrictEqual(geometry.index, index)
      }))

    it.effect("moves what a child holds when an object on its path is replaced", () =>
      Effect.gen(function*() {
        const a = new THREE.MeshBasicMaterial()
        const b = new THREE.MeshBasicMaterial()
        const { go, top } = yield* setupExtra([
          (h) => h.mesh.props({ material: a }).children(h.texture.attach("material.map")),
          (h) => h.mesh.props({ material: b }).children(h.texture.attach("material.map")),
          (h) => h.mesh.props({ material: b })
        ])
        const texture = a.map
        assert.instanceOf(texture, THREE.Texture)
        yield* go(1)
        assert.isNull(a.map)
        assert.strictEqual(b.map, texture)
        assert.strictEqual((top() as THREE.Mesh).material, b)
        yield* go(2)
        assert.isNull(b.map)
      }))

    it.effect("sets dot-path props through an attached path on whatever it shows", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh.prop("material.opacity", 0.5).children(namedMaterial(h, "a"))),
          (h) => h.group(h.mesh.prop("material.opacity", 0.5).children(namedMaterial(h, "b"))),
          (h) => h.group(h.mesh.children(namedMaterial(h, "b")))
        ])
        const mesh = top().children[0] as THREE.Mesh
        const shown = () => mesh.material as THREE.Material
        const a = shown()
        assert.strictEqual(a.name, "a")
        assert.strictEqual(a.opacity, 0.5)
        yield* go(1)
        assert.strictEqual(shown().name, "b")
        assert.strictEqual(shown().opacity, 0.5)
        yield* go(2)
        assert.strictEqual(shown().opacity, 1)
      }))

    it.effect("attaches fog to the scene", () =>
      Effect.gen(function*() {
        const { go, scene } = yield* setup([
          (h) => h.fog.args("white", 1, 10).attach("fog"),
          (h) => h.group
        ])
        assert.instanceOf(scene.fog, THREE.Fog)
        assert.strictEqual((scene.fog as THREE.Fog).far, 10)
        assert.deepStrictEqual(scene.children, [])
        yield* go(1)
        assert.isNull(scene.fog)
      }))

    it.effect("lets an attached child win over the parent's prop of the same name", () =>
      Effect.gen(function*() {
        const shared = new THREE.MeshBasicMaterial({ color: "blue" })
        const sharedDisposed = onDispose(shared)
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh.props({ material: shared }).children(h.meshStandardMaterial)
            ),
          (h) => h.group(h.mesh.props({ material: shared })),
          (h) => h.group()
        ])
        const mesh = top().children[0] as THREE.Mesh
        assert.instanceOf(mesh.material, THREE.MeshStandardMaterial)
        yield* go(1)
        assert.strictEqual(mesh.material as THREE.Material, shared)
        yield* go(2)
        assert.isFalse(sharedDisposed.disposed)
      }))

    it.effect("takes a parent's prop given while a child holds the path as what shows after it", () =>
      Effect.gen(function*() {
        const shared = new THREE.MeshBasicMaterial({ color: "blue" })
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(h.meshStandardMaterial)),
          (h) => h.group(h.mesh.props({ material: shared }).children(h.meshStandardMaterial)),
          (h) => h.group(h.mesh.props({ material: shared })),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        const child = mesh.material
        assert.instanceOf(child, THREE.MeshStandardMaterial)
        yield* go(1)
        assert.strictEqual(mesh.material, child)
        yield* go(2)
        assert.strictEqual(mesh.material, shared)
        yield* go(3)
        assert.instanceOf(mesh.material, THREE.MeshBasicMaterial)
        assert.notStrictEqual(mesh.material, shared)
      }))

    it.effect("stacks children on one path and shows the last, whatever order they leave in", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(namedMaterial(h, "a"))),
          (h) => h.group(h.mesh(namedMaterial(h, "a"), namedMaterial(h, "b"))),
          (h) => h.group(h.mesh(namedMaterial(h, "a"), namedMaterial(h, "b"), namedMaterial(h, "c"))),
          (h) => h.group(h.mesh(namedMaterial(h, "b"), namedMaterial(h, "c"))),
          (h) => h.group(h.mesh(namedMaterial(h, "b"))),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        const shown = () => (mesh.material as THREE.Material).name
        assert.strictEqual(shown(), "a")
        for (const [step, name] of [[1, "b"], [2, "c"], [3, "c"], [4, "b"], [5, ""]] as const) {
          yield* go(step)
          assert.strictEqual(shown(), name)
        }
      }))

    it.effect("shows the last child holding a path in the parent's order, after a reorder too", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh(namedMaterial(h, "a"), namedMaterial(h, "b"))),
          (h) => h.group(h.mesh(namedMaterial(h, "b"), namedMaterial(h, "a"))),
          (h) => h.group(h.mesh(namedMaterial(h, "b")))
        ])
        const mesh = top().children[0] as THREE.Mesh
        const shown = () => (mesh.material as THREE.Material).name
        assert.strictEqual(shown(), "b")
        yield* go(1)
        assert.strictEqual(shown(), "a")
        yield* go(2)
        assert.strictEqual(shown(), "b")
      }))

    it.effect("clears the bounds a parent caches when its geometry changes", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) =>
            h.group(h.instancedMesh.args(undefined, undefined, 2).children(h.boxGeometry.key("box").args(1, 1, 1))),
          (h) =>
            h.group(h.instancedMesh.args(undefined, undefined, 2).children(h.boxGeometry.key("box").args(4, 4, 4))),
          (h) => h.group(h.instancedMesh.args(undefined, undefined, 2).children(h.sphereGeometry.key("sphere")))
        ])
        const mesh = top().children[0] as THREE.InstancedMesh
        mesh.computeBoundingSphere()
        assert.isNotNull(mesh.boundingSphere)
        yield* go(1)
        assert.isNull(mesh.boundingSphere)
        mesh.computeBoundingSphere()
        yield* go(2)
        assert.isNull(mesh.boundingSphere)
      }))

    it.effect("marks a material for an update when a texture child comes or goes", () =>
      Effect.gen(function*() {
        const App = Extra.component({
          name: "App",
          model: Schema.Boolean,
          message: Schema.Boolean
        }).make({
          init: () => false,
          update: (_, mapped) => mapped,
          view: (h, mapped) => h.mesh(h.meshStandardMaterial(mapped && h.texture.attach("map")))
        })
        const { root, scene, settle } = yield* ThreeTest.mount(App, {}, { vocabulary: Extra })
        const material = (scene.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial
        const version = material.version
        yield* Effect.andThen(Effect.sync(() => root.send(true)), settle)
        assert.instanceOf(material.map, THREE.Texture)
        assert.strictEqual(material.version, version + 1)
        yield* Effect.andThen(Effect.sync(() => root.send(false)), settle)
        assert.isNull(material.map)
        assert.strictEqual(material.version, version + 2)
      }))
  })

  describe("attach after a move", () => {
    it.effect("gives back what the path held when a child moved within its parent leaves", () =>
      Effect.gen(function*() {
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh(h.boxGeometry.key("g"), h.meshStandardMaterial.key("m"))
            ),
          (h) =>
            h.group(
              h.mesh(h.meshStandardMaterial.key("m"), h.boxGeometry.key("g"))
            ),
          (h) => h.group(h.mesh(h.boxGeometry.key("g")))
        ])
        const mesh = top().children[0] as THREE.Mesh
        const material = mesh.material as THREE.Material
        yield* go(1)
        assert.strictEqual(mesh.material, material)
        const seen = onDispose(material)
        yield* go(2)
        assert.instanceOf(mesh.material, THREE.MeshBasicMaterial)
        assert.isTrue(seen.disposed)
      }))

    it.effect("restores the very object a prop replaced, not a copy of it", () =>
      Effect.gen(function*() {
        const shared = new THREE.MeshBasicMaterial({ color: "blue" })
        const { go, top } = yield* setup([
          (h) => h.group(h.mesh),
          (h) => h.group(h.mesh.props({ material: shared })),
          (h) => h.group(h.mesh)
        ])
        const mesh = top().children[0] as THREE.Mesh
        const original = mesh.material
        yield* go(1)
        assert.strictEqual(mesh.material, shared)
        yield* go(2)
        assert.strictEqual(mesh.material, original)
      }))
  })

  describe("ownership", () => {
    it.effect("disposes what it constructed, never what came in as a prop", () =>
      Effect.gen(function*() {
        const external = new THREE.BoxGeometry()
        const externalDisposed = onDispose(external)
        const { go, top } = yield* setup([
          (h) =>
            h.group(
              h.mesh.props({ geometry: external }).children(h.meshBasicMaterial)
            ),
          (h) => h.group()
        ])
        const mesh = top().children[0] as THREE.Mesh
        const material = onDispose(mesh.material as THREE.Material)
        yield* go(1)
        assert.strictEqual(material.count, 1)
        assert.strictEqual(externalDisposed.count, 0)
      }))

    it.effect("puts back what props replaced before disposing an object", () =>
      Effect.gen(function*() {
        const shared = new THREE.LineBasicMaterial()
        const sharedDisposed = onDispose(shared)
        const { go, top } = yield* setup([
          (h) => h.group(h.gridHelper.key("grid")),
          (h) => h.group(h.gridHelper.key("grid").props({ material: shared })),
          (h) => h.group()
        ])
        const grid = top().children[0] as THREE.GridHelper
        const own = onDispose(grid.material as THREE.Material)
        yield* go(1)
        assert.strictEqual(grid.material, shared)
        yield* go(2)
        assert.strictEqual(sharedDisposed.count, 0)
        assert.strictEqual(own.count, 1)
      }))

    it.effect("puts back the object's own value when a child held a path a prop had set", () =>
      Effect.gen(function*() {
        const shared = new THREE.LineBasicMaterial()
        const sharedDisposed = onDispose(shared)
        const App = Grids.component({
          name: "App",
          model: Schema.Number,
          message: Schema.Number
        }).make({
          init: () => 0,
          update: (_, step) => step,
          view: (h, step) =>
            step === 2 ? h.group() : h.group(
              h.grid.key("grid").props({ material: shared }).children(step === 1 && h.lineBasicMaterial)
            )
        })
        const { root, scene, settle } = yield* ThreeTest.mount(App, {}, { vocabulary: Grids })
        const grid = scene.children[0]!.children[0] as Grid
        const own = onDispose(grid.own)
        assert.strictEqual(grid.material, shared)
        yield* Effect.andThen(Effect.sync(() => root.send(1)), settle)
        assert.instanceOf(grid.material, THREE.LineBasicMaterial)
        assert.notStrictEqual(grid.material, shared)
        yield* Effect.andThen(Effect.sync(() => root.send(2)), settle)
        assert.strictEqual(sharedDisposed.count, 0)
        assert.strictEqual(own.count, 1)
      }))

    it.effect("disposes everything it still owns when its Scope closes", () =>
      Effect.gen(function*() {
        const seen = yield* Effect.scoped(
          Effect.map(
            setup([(h) => h.group(h.mesh(h.boxGeometry, h.meshBasicMaterial))]),
            ({ top }) => {
              const mesh = top().children[0] as THREE.Mesh
              return {
                geometry: onDispose(mesh.geometry),
                material: onDispose(mesh.material as THREE.Material)
              }
            }
          )
        )
        assert.isTrue(seen.geometry.disposed)
        assert.isTrue(seen.material.disposed)
      }))
  })

  describe("commit", () => {
    it.effect("invalidates once per flush that changed the scene, and not otherwise", () =>
      Effect.gen(function*() {
        const still: Step = (h) => h.group(h.mesh.props({ position: [1, 0, 0] }))
        const { go, invalidations } = yield* setup([
          still,
          still,
          (h) =>
            h.group(
              h.mesh.props({ position: [2, 0, 0], scale: 3, visible: false })
            )
        ])
        const start = invalidations()
        assert.isAbove(start, 0)
        yield* go(1)
        assert.strictEqual(invalidations(), start)
        yield* go(2)
        assert.strictEqual(invalidations(), start + 1)
      }))
  })

  describe("errors", () => {
    it("throws for a tag the catalog doesn't have", () => {
      const host = ThreeHost.makeHost(Three)
      assert.throws(() => host.createElement("nope", {}), /Unknown Three\.js tag: <nope>/)
      assert.throws(() => host.createElement("toString", {}), /Unknown Three\.js tag: <toString>/)
    })

    it.effect("reports what it can't do to warn, a path once per node", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []
        const view = (count: number): Step => (h) =>
          h.group(
            h.mesh
              .prop("nope.x", count)
              // A misspelling the types reject.
              .prop("postion" as "position", 1)
              .children(h.meshBasicMaterial.attach("nope.map"), h.fog),
            h.instancedMesh.args(undefined, undefined, count),
            h.lineBasicMaterial(h.group)
          )
        const { go, invalidations } = yield* setup(
          [view(1), view(2), view(3)],
          (message) => messages.push(message)
        )
        const before = invalidations()
        yield* go(1)
        yield* go(2)
        // Nothing that changed resolved, so nothing changed.
        assert.strictEqual(invalidations(), before)
        assert.deepStrictEqual([...messages].sort(), [
          "Three.js: Fog isn't an Object3D and has no attach path, so it isn't added to Mesh",
          "Three.js: Group has no attach path, and LineBasicMaterial isn't an Object3D to add it to",
          "Three.js: LineBasicMaterial has no attach path, and Group has no material for it",
          "Three.js: attach path \"nope.map\" doesn't resolve on Mesh",
          "Three.js: new args on InstancedMesh take effect only with a new key",
          "Three.js: prop \"postion\" isn't a field of Mesh",
          "Three.js: prop path \"nope.x\" doesn't resolve on Mesh"
        ])
      }))
  })
})
