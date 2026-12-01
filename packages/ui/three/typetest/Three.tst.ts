import { Three } from "@effect/ui-three"
import { ThreeTest } from "@effect/ui-three/testing"
import type { Effect, Scope } from "effect"
import { Schema } from "effect"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import type * as Renderer from "effect/ui/Renderer"
import * as THREE from "three"
import { describe, expect, it } from "tstyche"

declare const h: Three.H<"Msg">

class Spinner extends THREE.Group {
  speed = 1
}

const Scene = Three.make({ ...Three.core, spinner: Spinner })
declare const s: Three.HOf<typeof Scene.catalog, "Msg">

const App = Three.component({ name: "App", model: Schema.Null, message: Schema.Never }).make({
  init: () => null,
  update: (model) => model,
  view: (h) => h.group
})

const SceneApp = Scene.component({ name: "SceneApp", model: Schema.Null, message: Schema.Never }).make({
  init: () => null,
  update: (model) => model,
  view: (h) => h.spinner
})

const HtmlApp = Html.component({ name: "HtmlApp", model: Schema.Null, message: Schema.Never }).make({
  init: () => null,
  update: (model) => model,
  view: (h) => h.div
})

describe("core vocabulary", () => {
  it("types refs by the class each tag constructs", () => {
    expect(Three.ref("Box", "mesh")).type.toBe<Renderer.Ref<THREE.Mesh>>()
    expect(Three.ref("Camera", "perspectiveCamera")).type.toBe<
      Renderer.Ref<THREE.PerspectiveCamera>
    >()
    expect(Three.ref).type.not.toBeCallableWith("Nope", "vector3")
  })

  it("accepts props in the forms the setters take", () => {
    expect(h.mesh.props).type.toBeCallableWith({
      position: [1, 2, 3],
      scale: 2,
      rotation: [0, Math.PI, 0],
      visible: false,
      name: "box"
    })
    expect(h.meshStandardMaterial.props).type.toBeCallableWith({
      color: "hotpink",
      roughness: 0.5
    })
    expect(h.mesh.props).type.toBeCallableWith({
      position: new THREE.Vector3()
    })
    expect(h.mesh.prop).type.toBeCallableWith("position", [1, 2, 3])
    expect(h.meshStandardMaterial.prop).type.toBeCallableWith("color", 0xff0000)
  })

  it("rejects props of the wrong type and fields that aren't props", () => {
    expect(h.mesh.props).type.not.toBeCallableWith({ position: ["1", 2, 3] })
    expect(h.meshStandardMaterial.props).type.not.toBeCallableWith({
      roughness: "high"
    })
    expect(h.mesh.props).type.not.toBeCallableWith({ uuid: "x" })
    expect(h.mesh.props).type.not.toBeCallableWith({ parent: null })
    expect(h.mesh.props).type.not.toBeCallableWith({
      matrixWorld: new THREE.Matrix4()
    })
    expect(h.mesh.prop).type.not.toBeCallableWith("position", "up")
    expect(h.mesh.prop).type.not.toBeCallableWith("add", () => {})
  })

  it("rejects a misspelled prop, and props that only args and attach set", () => {
    expect(h.mesh.prop).type.not.toBeCallableWith("postion", [1, 2, 3])
    expect(h.mesh.props).type.not.toBeCallableWith({ postion: [1, 2, 3] })
    expect(h.boxGeometry.prop).type.not.toBeCallableWith("args", [1, 1, 1])
    expect(h.mesh.prop).type.not.toBeCallableWith("attach", "material")
  })

  it("offers the setter forms only for fields that always hold their value object", () => {
    expect(h.instancedMesh.props).type.not.toBeCallableWith({
      boundingBox: [new THREE.Vector3(), new THREE.Vector3()]
    })
    expect(h.instancedMesh.props).type.toBeCallableWith({ boundingBox: new THREE.Box3() })
    expect(h.instancedMesh.props).type.toBeCallableWith({ boundingBox: null })
    expect(h.instancedMesh.props).type.toBeCallableWith({ position: [1, 2, 3] })
  })

  it("accepts any value for a dot path", () => {
    expect(h.mesh.prop).type.toBeCallableWith("position.x", 1)
    expect(h.mesh.props).type.toBeCallableWith({ "material.opacity": 0.5 })
  })

  it("takes the constructor parameters of each tag's class as args", () => {
    expect(h.boxGeometry.args).type.toBeCallableWith(1, 2, 3)
    expect(h.boxGeometry.args).type.not.toBeCallableWith("1")
    expect(h.fog.args).type.toBeCallableWith("white", 1, 10)
  })

  it("keeps the Three.js builder through children and chains", () => {
    const mesh = h.mesh(h.boxGeometry)
    expect(mesh.props).type.toBeCallableWith({ position: [1, 2, 3] })
    expect(mesh.prop).type.toBeCallableWith("visible", false)
    expect(mesh.args).type.toBeCallableWith(new THREE.BoxGeometry())
    expect(mesh.attach).type.toBeCallableWith("userData.mesh")
    const group = h.group.props({ name: "g" }).children(h.mesh)
    expect(group.props).type.toBeCallableWith({ visible: false })
    expect(group.args).type.toBeCallableWith()
    expect(group.attach).type.toBeCallableWith("userData.group")
    expect(group).type.toBeAssignableTo<Three.Element<"Msg", never, {}, THREE.Group, "group", []>>()
  })

  it("rejects text children", () => {
    expect(h.group).type.not.toBeCallableWith("label")
    expect(h.mesh.children).type.not.toBeCallableWith(h.text("label"))
    expect(h.group).type.toBeCallableWith(h.mesh, false, [h.mesh])
  })

  it("takes no events", () => {
    expect(h.mesh.on).type.not.toBeCallableWith("click", "Msg")
  })

  it("completes common attach paths and accepts any other", () => {
    expect(h.meshStandardMaterial.attach).type.toBeCallableWith("material")
    expect(h.fog.attach).type.toBeCallableWith("fog")
    expect(h.mesh.attach).type.toBeCallableWith("userData.preview")
  })
})

describe("made vocabularies", () => {
  it("adds tags typed by the classes added to the catalog", () => {
    expect(s.spinner.props).type.toBeCallableWith({ speed: 2, name: "s" })
    expect(s.spinner.props).type.not.toBeCallableWith({ speed: "fast" })
    expect(Scene.ref("Spinner", "spinner")).type.toBe<Renderer.Ref<Spinner>>()
    expect(s.mesh.props).type.toBeCallableWith({ position: [0, 1, 0] })
  })

  it("refuses a tag that would shadow a name on h, and allows text", () => {
    expect(Three.make).type.not.toBeCallableWith({ keepAlive: THREE.Group })
    expect(Three.make).type.not.toBeCallableWith({ store: THREE.Group })
    expect(Three.make).type.not.toBeCallableWith({ el: THREE.Group })
    expect(Three.make).type.toBeCallableWith({ text: THREE.Group })
  })

  it("keeps the names on h beside the tags", () => {
    expect(h.text).type.toBeCallableWith("label")
    expect(h.el).type.toBeCallableWith("group")
  })
})

describe("ThreeTest.mount", () => {
  it("takes the core vocabulary by default", () => {
    expect(ThreeTest.mount(App, {})).type.toBe<
      Effect.Effect<ThreeTest.MountedApp<null, never, {}>, never, Scope.Scope>
    >()
  })

  it("requires a made vocabulary, and only that one", () => {
    expect(ThreeTest.mount).type.toBeCallableWith(SceneApp, {}, { vocabulary: Scene })
    expect(ThreeTest.mount).type.not.toBeCallableWith(SceneApp, {})
    expect(ThreeTest.mount).type.not.toBeCallableWith(SceneApp, {}, {})
    expect(ThreeTest.mount).type.not.toBeCallableWith(SceneApp, {}, { vocabulary: Three })
    expect(ThreeTest.mount).type.toBeCallableWith(App, {}, { vocabulary: Three })
  })

  it("takes the Three module as a vocabulary", () => {
    expect(Component.define).type.toBeCallableWith({
      name: "App",
      model: Schema.Null,
      message: Schema.Never,
      elements: Three
    })
  })

  it("rejects a root of another host's vocabulary", () => {
    expect(ThreeTest.mount).type.not.toBeCallableWith(HtmlApp, {})
  })
})
