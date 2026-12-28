// A test file that only loads through Vite: JSX, a `define` and a virtual
// module of the project's Vite config
import { Effect } from "effect"
import { Assert, Test } from "effect/testing"
import { renderToString } from "react-dom/server"
import { answer } from "virtual:answer"
import { Greeting } from "./Greeting.tsx"

export default Test.root("render")([
  Test.test("renders JSX")(Effect.sync(() => {
    Assert.strictEquals(renderToString(<Greeting name="vite" />), "<p class=\"greeting\">hello <!-- -->vite</p>")
  })),
  Test.test("sees the define of the config")(Effect.sync(() => {
    Assert.strictEquals(__FROM_CONFIG__, "from the config")
  })),
  Test.test("imports a virtual module of a plugin")(Effect.sync(() => {
    Assert.strictEquals(answer, 42)
  })),
  Test.test("fails where the source says")(Effect.sync(() => {
    Assert.strictEquals(answer, 41)
  }))
])
