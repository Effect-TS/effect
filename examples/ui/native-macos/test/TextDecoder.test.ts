import * as NativeMetro from "@effect/ui-native/node/NativeMetro"
import { Assert } from "effect/testing"
import * as Fs from "node:fs"
import * as Module from "node:module"
import * as Path from "node:path"
import { it } from "vitest"

const require = Module.createRequire(import.meta.url)
const Babel = require("@babel/core")

it("runs the TextDecoder polyfill as Metro compiles it, before any require exists", async () => {
  const config = await NativeMetro.withEffectUi<NativeMetro.MetroConfig>({
    projectRoot: Path.join(import.meta.dirname, "..")
  }, { prebundle: false })
  const [polyfill] = config.serializer!.getPolyfills!({ platform: "macos" })
  const { code } = Babel.transformSync(Fs.readFileSync(polyfill!, "utf8"), {
    babelrc: false,
    configFile: false,
    presets: [require.resolve("@react-native/babel-preset")]
  })
  const g: { TextDecoder?: typeof TextDecoder } = {}
  new Function("globalThis", code)(g)
  const decoder = new g.TextDecoder!()
  const bytes = new TextEncoder().encode("\uFEFFé€😀")
  Assert.strictEquals(
    decoder.decode(bytes.subarray(0, 6), { stream: true }) +
      decoder.decode(bytes.subarray(6)),
    "é€😀"
  )
  Assert.strictEquals(decoder.decode(new Uint8Array([0x61, 0xc3])), "a\uFFFD")
})
