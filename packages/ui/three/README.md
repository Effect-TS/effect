# `@effect/ui-three`

Three.js vocabulary and scene host for building 3D scenes with `effect/ui`. You write a scene graph as components.

## Requirements

- Peer dependencies: `effect`, `three` (`>=0.187.0`), and `@types/three` for TypeScript

## Modules

- `Three`: the core vocabulary, as `Html` is the HTML one: `Three.component`, `Three.H`, `Three.ref`, `Three.make(catalog)` with the default catalog `Three.core`, typed props, and `Three.Host`
- `ThreeHost`: `makeHost`, the `Renderer.Host` that renders a tree into a Three.js scene
- `@effect/ui-three/testing`: `ThreeTest`, which mounts a scene with no renderer and no DOM

## A scene

`Three.component` puts the core Three.js tags on `h`. Models, `update`, Commands, and queries work as they do in the browser.

```ts
export const Cubes = Three.component({
  name: "Cubes",
  props: Schema.Struct({ count: Schema.Number }),
  model: Schema.NullOr(Schema.Number),
  message: Schema.Number
}).make({
  init: () => null,
  update: (_, selected) => selected,
  view: (h, selected) =>
    h.group(
      h.ambientLight.props({ intensity: 0.4 }),
      h.directionalLight.props({ position: [5, 5, 5], intensity: 1.5 }),
      ...Array.from({ length: h.props.count }, (_, id) =>
        h.mesh
          .key(String(id))
          .props({ name: `cube-${id}`, position: [id * 1.6, 0, 0] })
          .children(
            h.boxGeometry.args(1, 1, 1),
            h.meshStandardMaterial.prop("color", selected === id ? "hotpink" : "royalblue")
          ))
    )
})
```

- `prop` and `props` accept what Three.js setters take: `[x, y, z]` or a `Vector3` for a vector, a number for `setScalar`, any colour representation for a `Color`. They are type-checked against the class each tag constructs, so a misspelled name doesn't compile. A dot path such as `prop("position.x", 2)` sets a nested field and takes any value.
- `args` takes the constructor parameters of the tag's class. The object is constructed with them. A prop never rebuilds an object: new `args` are copied into a geometry, and any other class needs a new `key`.
- A material or geometry child is assigned to its parent's `material` or `geometry`. `.attach(path)` assigns any child to a property path instead, such as `h.fog.attach("fog")` at the root. When several children hold one path, the last of them in order shows; what the path held comes back when the last of them leaves.
- A prop that goes away restores what its target held before. Identical values are skipped, so a fresh `[x, y, z]` on every render costs nothing.
- Elements take no text and no events.
- The host disposes only what it constructed, never an object passed in as a prop value.

## The host

`ThreeHost.makeHost(vocabulary, options?)` is the `Renderer.Host` for a tree of that vocabulary. Provide it as `Renderer.Renderer`, provide `Three.Host` with the scene and a way to ask for a frame, and mount on a scene you own:

```ts
export const mounted = Effect.gen(function*() {
  const scene = new THREE.Scene()
  const invalidate = () => {
    // Ask your render loop for a frame.
  }
  const host = ThreeHost.makeHost(Three, { invalidate })
  yield* Effect.addFinalizer(() => Effect.sync(host.dispose))
  const root = yield* Renderer.mount(Cubes, { count: 3 }, scene, { head: false }).pipe(
    Effect.provideContext(
      Context.make(Renderer.Renderer, { host }).pipe(
        Context.add(Three.Host, { scene, invalidate })
      )
    )
  )
  return { root, scene }
})
```

The host keeps a logical tree beside the scene graph, since materials and geometries are assigned to a property of their parent rather than parented. It calls `invalidate` once at the end of each flush that changed the scene, and `dispose` disposes what it still owns. What it can't do as asked, such as a path that doesn't resolve, goes to the `warn` option, `console.warn` by default.

## Custom classes

`Three.make` makes a vocabulary from any catalog, shaped like the `Three` module, with its own `component` and `ref`. Spread `Three.core` and add classes from `three/addons` or your own, or list only the classes the app uses. There is no global registry, so two vocabularies don't interfere. Give the host the same vocabulary: every Three.js vocabulary shares one host marker, so the types can't catch a mismatch, and the host throws `Unknown Three.js tag` for a tag its catalog lacks.

```ts
class Spinner extends THREE.Group {
  speed = 1
}

const Scene = Three.make({ ...Three.core, spinner: Spinner })

const Spinning = Scene.component({ name: "Spinning", model: Schema.Null, message: Schema.Never }).make({
  init: () => null,
  update: (model) => model,
  view: (h) => h.spinner.props({ speed: 3 }).children(h.mesh(h.boxGeometry))
})

export const host = ThreeHost.makeHost(Scene)
```

A tag may not use a name `h` already has, such as `keepAlive` or `lazy`. A `text` tag replaces `h.text`.

`Three.core` has no `LOD`: an `LOD` shows one of the levels added with `addLevel`, and the host would add every child as shown at once. Add `THREE.LOD` to your own catalog and set its levels from a mount.

## Testing

`ThreeTest.mount` mounts a component on a host over a fresh scene, with no renderer and no DOM, and gives back the root, the scene, the host and `settle`:

```ts
export const cubes = Effect.gen(function*() {
  const app = yield* ThreeTest.mount(Cubes, { count: 3 })
  return app.scene.getObjectByName("cube-2")?.position.x // 3.2
}).pipe(Effect.scoped)
```

A component of a vocabulary made with `Three.make` is mounted with that vocabulary, which `ThreeTest` checks against the component: `ThreeTest.mount(Spinning, {}, { vocabulary: Scene })`.

## Credits

The prop setters, dot-path props, and attach rules are adapted from [Threlte](https://github.com/threlte/threlte), which is MIT-licensed. Its notice is in the header of `src/ThreeHost.ts`.
