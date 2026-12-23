import * as Native from "@effect/ui-native/Native"
import * as NativeApp from "@effect/ui-native/NativeApp"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"
import { afterAll, assert, describe, it, vi } from "vitest"
import * as FakeFabric from "./utils/FakeFabric.ts"

// React Native ships Flow sources, so the modules NativeApp reaches into
// are stood in for.
const native = vi.hoisted(() => {
  const listeners = new Map<string, Array<(payload: unknown) => void>>()
  const state = {
    backPresses: 0,
    emitter: {
      addListener(type: string, listener: (payload: unknown) => void) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener])
        return {
          remove: () =>
            listeners.set(
              type,
              listeners.get(type)!.filter((l) => l !== listener)
            )
        }
      },
      listenerCount: (type: string) => listeners.get(type)?.length ?? 0,
      emit(type: string, payload?: unknown) {
        for (const listener of listeners.get(type) ?? []) listener(payload)
      }
    },
    modules: {
      DeviceEventManager: {
        invokeDefaultBackPressHandler: () => state.backPresses++
      },
      NativeMicrotasksCxx: { queueMicrotask }
    } as Record<string, unknown>
  }
  return state
})
vi.mock(
  "react-native/Libraries/EventEmitter/RCTDeviceEventEmitter",
  () => ({ default: native.emitter })
)
vi.mock(
  "react-native/Libraries/TurboModule/TurboModuleRegistry",
  () => ({ get: (name: string) => native.modules[name] ?? null })
)

const global = globalThis as any

const Greeting = Native.component({
  name: "Greeting",
  props: Schema.Struct({ name: Schema.String }),
  model: Schema.Struct({ name: Schema.String }),
  message: UiSchema.TaggedEnum({ Cleared: {} })
}).make({
  init: ($) => ({ name: $.props.name }),
  update: { Cleared: ($) => $.evolve({ name: () => "" }) },
  view: (h, model) => h.text.children(`Hello, ${model.name}`)
})

const Named = Native.component({
  name: "Named",
  props: Schema.Struct({ name: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => h.text.children(`Hello, ${h.props.name}`)
})

const settle = () => new Promise((r) => setTimeout(r, 10))

// Each test registers the app on the same globals.
describe("NativeApp", { concurrent: false }, () => {
  const fabric = FakeFabric.make()
  const modules = new Map<string, unknown>()
  global.nativeFabricUIManager = fabric.ui
  global.RN$registerCallableModule = (name: string, factory: () => unknown) => modules.set(name, factory())
  afterAll(() => {
    for (
      const key of [
        "nativeFabricUIManager",
        "RN$registerCallableModule",
        "RN$AppRegistry",
        "RN$stopSurface"
      ]
    ) {
      delete global[key]
    }
  })

  it("mounts the app on each surface native starts, until native stops it", async () => {
    // React Native has no queueMicrotask until `register` installs native's.
    const { queueMicrotask } = global
    delete global.queueMicrotask
    NativeApp.register(
      NativeApp.mount(
        Greeting,
        NativeApp.Surface.useSync(({ props }) => ({
          name: String(props.name)
        }))
      )
    )
    assert.includeMembers([...modules.keys()], [
      "RCTDeviceEventEmitter",
      "RCTNativeAppEventEmitter",
      "RCTLog",
      "HMRClient"
    ])
    assert.isFunction(global.performance.now)
    assert.strictEqual(global.queueMicrotask, queueMicrotask)

    global.RN$AppRegistry.runApplication("main", {
      rootTag: 11,
      initialProps: { name: "Tim" }
    })
    await settle()
    assert.strictEqual(
      FakeFabric.print(fabric.committed()),
      "<RCTText>Hello, Tim</>"
    )

    global.RN$stopSurface(11)
    await settle()
    assert.strictEqual(FakeFabric.print(fabric.committed()), "")
  })

  it("passes replaced props to the root with Native.Host, skipping equal ones", async () => {
    const runs: Array<unknown> = []
    NativeApp.register(
      NativeApp.mount(
        Named,
        Native.Host.use(() =>
          NativeApp.Surface.useSync(({ props }) => {
            runs.push(props)
            return { name: String(props.name) }
          })
        )
      )
    )
    global.RN$AppRegistry.runApplication("main", {
      rootTag: 21,
      initialProps: { name: "Tim", nested: { a: 1, b: [2] } }
    })
    await settle()
    assert.strictEqual(
      FakeFabric.print(fabric.committed()),
      "<RCTText>Hello, Tim</>"
    )

    // A display mode change sends equal props in new objects.
    global.RN$AppRegistry.setSurfaceProps("main", {
      rootTag: 21,
      initialProps: { nested: { b: [2], a: 1 }, name: "Tim" }
    }, 1)
    await settle()
    assert.strictEqual(runs.length, 1)

    global.RN$AppRegistry.setSurfaceProps("main", {
      rootTag: 21,
      initialProps: { name: "Ann" }
    })
    await settle()
    assert.strictEqual(runs.length, 2)
    assert.strictEqual(
      FakeFabric.print(fabric.committed()),
      "<RCTText>Hello, Ann</>"
    )

    global.RN$stopSurface(21)
    await settle()
  })

  it("replaces the first run of props with props native sends during it", async () => {
    let release: () => void = () => {}
    const gate = Effect.callback<void>((resume) => {
      release = () => resume(Effect.void)
    })
    let runs = 0
    NativeApp.register(
      NativeApp.mount(
        Named,
        NativeApp.Surface.use(({ props }) => {
          const name = { name: String(props.name) }
          return runs++ === 0 ? Effect.as(gate, name) : Effect.succeed(name)
        })
      )
    )
    global.RN$AppRegistry.runApplication("main", {
      rootTag: 41,
      initialProps: { name: "Tim" }
    })
    await settle()
    global.RN$AppRegistry.setSurfaceProps("main", {
      rootTag: 41,
      initialProps: { name: "Ann" }
    })
    await settle()
    assert.strictEqual(
      FakeFabric.print(fabric.committed()),
      "<RCTText>Hello, Ann</>"
    )
    release()
    await settle()
    assert.strictEqual(runs, 2)
    global.RN$stopSurface(41)
    await settle()
  })

  it("provides the device to the app's components", async () => {
    const seen: Array<string> = []
    const Probe = Native.component({
      name: "Probe",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      subscriptions: () => [
        Subscription.direct<undefined, never>(
          "device",
          undefined,
          undefined,
          (context) => {
            const device = Context.get(context, Native.Device)
            seen.push(device.os)
            return device.on("probe", (payload) => seen.push(payload))
          }
        )
      ],
      view: (h) => h.text.children("probe")
    })
    NativeApp.register(NativeApp.mount(Probe, {}))
    global.RN$AppRegistry.runApplication("main", { rootTag: 31 })
    await settle()
    native.emitter.emit("probe", "event")
    assert.deepStrictEqual(seen, ["ios", "event"])
    global.RN$stopSurface(31)
    await settle()
    native.emitter.emit("probe", "after")
    assert.deepStrictEqual(seen, ["ios", "event"])
  })

  it("creates a package's view after native registers it, and never asks for built-in views", async () => {
    const Host = Native.defineView(() => new Native.ViewElement<never>("composeHost"), {
      viewName: "ViewManagerAdapter_ExpoUI_HostView"
    })
    const App = Native.component({
      name: "App",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => h.view.children(h.text.children("Above"), Host)
    })
    // Android registers every package's Fabric views when first asked for one.
    // A view created before that keeps a stand-in that drops its state.
    let registered = false
    const created: Array<readonly [string, boolean]> = []
    global.__nativeComponentRegistry__hasComponent = () => registered = true
    global.nativeFabricUIManager = {
      ...fabric.ui,
      createNode(...args: Parameters<typeof fabric.ui.createNode>) {
        created.push([args[1], registered])
        return fabric.ui.createNode(...args)
      }
    }
    try {
      NativeApp.register(NativeApp.mount(App, {}))
      global.RN$AppRegistry.runApplication("main", { rootTag: 51 })
      await settle()
      assert.deepStrictEqual(created, [
        ["RCTView", false],
        ["RCTText", false],
        ["RCTRawText", false],
        ["ViewManagerAdapter_ExpoUI_HostView", true]
      ])
      global.RN$stopSurface(51)
      await settle()
    } finally {
      global.nativeFabricUIManager = fabric.ui
      delete global.__nativeComponentRegistry__hasComponent
    }
  })

  it("runs Android's default Back action unless another listener handles it", () => {
    native.emitter.emit("hardwareBackPress")
    assert.strictEqual(native.backPresses, 1)
    native.emitter.addListener("hardwareBackPress", () => {})
    native.emitter.emit("hardwareBackPress")
    assert.strictEqual(native.backPresses, 1)
  })

  it("reports startup defects through ErrorUtils, and ignores surface stops and restarts", async () => {
    const fatal: Array<unknown> = []
    const soft: Array<unknown> = []
    const failure = new TypeError("startup failure")
    global.ErrorUtils = {
      reportFatalError: (error: unknown) => fatal.push(error),
      reportError: (error: unknown) => soft.push(error)
    }
    try {
      NativeApp.register(
        NativeApp.mount(
          Named,
          Effect.sync((): { name: string } => {
            throw failure
          })
        )
      )
      global.RN$AppRegistry.runApplication("main", { rootTag: 61 })
      await settle()
      assert.deepStrictEqual(fatal, [failure])
      assert.deepStrictEqual(soft, [])

      NativeApp.register(
        NativeApp.mount(
          Named,
          NativeApp.Surface.useSync(({ props }) => ({
            name: String(props.name)
          }))
        )
      )
      global.RN$AppRegistry.runApplication("main", {
        rootTag: 62,
        initialProps: { name: "Tim" }
      })
      await settle()
      global.RN$AppRegistry.runApplication("main", {
        rootTag: 62,
        initialProps: { name: "Ann" }
      })
      await settle()
      global.RN$stopSurface(62)
      await settle()
      assert.deepStrictEqual(fatal, [failure])
      assert.deepStrictEqual(soft, [])
    } finally {
      delete global.ErrorUtils
    }
  })

  it("falls back to console.error for startup defects when ErrorUtils is absent", async () => {
    delete global.ErrorUtils
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      NativeApp.register(
        NativeApp.mount(
          Named,
          Effect.sync((): { name: string } => {
            throw new TypeError("startup failure")
          })
        )
      )
      global.RN$AppRegistry.runApplication("main", { rootTag: 63 })
      await settle()
      assert.strictEqual(error.mock.calls.length, 1)
      assert.include(
        error.mock.calls[0]!.map(String).join(" "),
        "startup failure"
      )
    } finally {
      error.mockRestore()
    }
  })

  it("reports defects when replaced surface props fail, and ignores superseded runs", async () => {
    const fatal: Array<unknown> = []
    const soft: Array<unknown> = []
    const failure = new TypeError("props failure")
    let release: () => void = () => {}
    const gate = Effect.callback<void>((resume) => {
      release = () => resume(Effect.void)
    })
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    global.ErrorUtils = {
      reportFatalError: (error: unknown) => fatal.push(error),
      // React Native's default handler rethrows.
      reportError(error: unknown) {
        soft.push(error)
        throw error
      }
    }
    try {
      NativeApp.register(
        NativeApp.mount(
          Named,
          NativeApp.Surface.use(({ props }) => {
            if (props.fail === true) {
              return Effect.sync((): { name: string } => {
                throw failure
              })
            }
            if (props.slow === true) {
              return Effect.as(gate, { name: "Slow" })
            }
            return Effect.succeed({ name: String(props.name) })
          })
        )
      )
      global.RN$AppRegistry.runApplication("main", {
        rootTag: 64,
        initialProps: { name: "Tim" }
      })
      await settle()
      assert.strictEqual(
        FakeFabric.print(fabric.committed()),
        "<RCTText>Hello, Tim</>"
      )

      global.RN$AppRegistry.setSurfaceProps("main", {
        rootTag: 64,
        initialProps: { slow: true }
      })
      await settle()
      global.RN$AppRegistry.setSurfaceProps("main", {
        rootTag: 64,
        initialProps: { fail: true }
      })
      await settle()
      assert.deepStrictEqual(soft, [failure])
      assert.deepStrictEqual(fatal, [])
      assert.strictEqual(logged.mock.calls.length, 1)
      assert.include(String(logged.mock.calls[0]![0]), "props failure")

      global.RN$stopSurface(64)
      await settle()
      assert.deepStrictEqual(soft, [failure])
      assert.deepStrictEqual(fatal, [])
    } finally {
      logged.mockRestore()
      release()
      global.RN$stopSurface(64)
      delete global.ErrorUtils
    }
  })

  it("falls back to Promise when NativeMicrotasksCxx is absent", async () => {
    const { queueMicrotask } = global
    const microtasks = native.modules.NativeMicrotasksCxx
    vi.resetModules()
    const Fresh = await import("@effect/ui-native/NativeApp")
    try {
      delete native.modules.NativeMicrotasksCxx
      delete global.queueMicrotask
      Fresh.register(Layer.empty)
      let ran = false
      global.queueMicrotask(() => {
        ran = true
      })
      assert.isFalse(ran)
      await Promise.resolve()
      assert.isTrue(ran)
    } finally {
      global.queueMicrotask = queueMicrotask
      native.modules.NativeMicrotasksCxx = microtasks
    }
  })
})
