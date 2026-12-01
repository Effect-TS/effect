import { Three, ThreeHost } from "@effect/ui-three"
import { ThreeTest } from "@effect/ui-three/testing"
import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Schema } from "effect"
import { Component, Renderer } from "effect/ui"
import * as THREE from "three"

class Spinner extends THREE.Group {
  speed = 1
}

const Scene = Three.make({ ...Three.core, spinner: Spinner })

describe("Three", () => {
  it.effect("renders a class added to the catalog, with its own props", () =>
    Effect.gen(function*() {
      const App = Scene.component({
        name: "App",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: (model) => model,
        view: (h) => h.spinner.props({ speed: 3, name: "s" }).children(h.mesh(h.boxGeometry))
      })
      const { scene } = yield* ThreeTest.mount(App, {}, { vocabulary: Scene })
      const spinner = scene.children[0]
      assert.instanceOf(spinner, Spinner)
      assert.strictEqual((spinner as Spinner).speed, 3)
      assert.instanceOf(spinner!.children[0], THREE.Mesh)
    }))

  it("refuses a tag that would shadow a name on h, and allows text", () => {
    // Checked against `Three.Reserved` both ways, so it lists every name.
    const reserved: { readonly [K in Three.Reserved]: true } = {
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
    for (const name of Object.keys(reserved)) {
      assert.throws(
        () => Three.make({ [name]: THREE.Mesh } as any),
        new RegExp(`^Three\\.make: tag <${name}> would shadow h\\.${name}$`)
      )
    }
    const Labels = Three.make({ ...Three.core, text: THREE.Group })
    assert.isDefined(Labels.tags["text"])
  })

  it.effect("is a vocabulary itself, for Component.define and the host", () =>
    Effect.gen(function*() {
      const App = Component.define({
        name: "App",
        model: Schema.Null,
        message: Schema.Never,
        elements: Three
      }).make({
        init: () => null,
        update: (model) => model,
        view: (h) => h.group(h.mesh.props({ name: "box" }))
      })
      const scene = new THREE.Scene()
      const host = ThreeHost.makeHost(Three)
      yield* Effect.addFinalizer(() => Effect.sync(host.dispose))
      yield* Renderer.mount(App, {}, scene, { head: false }).pipe(
        Effect.provideContext(
          Context.make(Renderer.Renderer, { host }).pipe(
            Context.add(Three.Host, { scene, invalidate: () => {} })
          )
        )
      )
      assert.instanceOf(scene.getObjectByName("box"), THREE.Mesh)
      assert.strictEqual(Three.vocabulary.catalog, Three.catalog)
      assert.strictEqual(Three.vocabulary.tags, Three.tags)
    }))

  it("rejects text children", () => {
    assert.throws(
      () => Three.vocabulary.tags.group.children("label" as any),
      /<group> can't hold text in the three vocabulary/
    )
  })
})
