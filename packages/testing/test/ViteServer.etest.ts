import * as ViteServer from "@effect/testing/ViteServer"
import { Effect } from "effect"
import { Assert, Test, TestServices } from "effect/testing"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("./fixtures/project", import.meta.url))

const serverConfig = {
  root,
  logLevel: "silent" as const,
  clearScreen: false,
  appType: "custom" as const,
  // Keep background PostCSS configuration searches out of the resource sample.
  css: { postcss: { plugins: [] } },
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, ws: false as const, watch: null }
}

const serverLayer = ViteServer.layer(serverConfig)

export default Test.root({ label: "ViteServer", layer: TestServices.live })(function*() {
  yield* Test.suite({ label: "layer", shared: serverLayer })(function*() {
    yield* Test.test("exposes the ViteDevServer and its named environments")(function*() {
      const vite = yield* ViteServer.ViteServer
      Assert.strictEquals(vite.server.config.root, root)
      const ssr = yield* vite.environment("ssr")
      Assert.strictEquals(ssr.name, "ssr")
      const client = yield* vite.environment("client")
      Assert.strictEquals(client.name, "client")
    })

    yield* Test.test("fails with ViteError naming available environments when missing")(function*() {
      const vite = yield* ViteServer.ViteServer
      for (const name of ["missing", "constructor", "toString", "__proto__"]) {
        const error = yield* Effect.flip(vite.environment(name))
        Assert.instanceOf(error, ViteServer.ViteError)
        Assert.includes(error.message, JSON.stringify(name))
        Assert.includes(error.message, "\"ssr\"")
      }
    })
  })

  yield* Test.test("layerFromServer wraps an existing server without closing it")(function*() {
    const outer = yield* ViteServer.make(serverConfig)
    let closed = false
    const originalClose = outer.server.close.bind(outer.server)
    outer.server.close = async () => {
      closed = true
      await originalClose()
    }

    const inner = yield* Effect.gen(function*() {
      const vite = yield* ViteServer.ViteServer
      return yield* vite.environment("ssr")
    }).pipe(Effect.provide(ViteServer.layerFromServer(outer.server)))

    Assert.strictEquals(inner.name, "ssr")
    Assert.isFalse(closed)
  })
})
