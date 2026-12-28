// A test file that renders into the document of its worker's DOM environment
import { Effect } from "effect"
import { Assert, Test } from "effect/testing"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { Greeting } from "./Greeting.tsx"

export default Test.root("dom")([
  Test.test("renders into the document")(Effect.sync(() => {
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    flushSync(() => root.render(<Greeting name="dom" />))
    Assert.strictEquals(container.querySelector(".greeting")?.textContent, "hello dom")
    root.unmount()
  }))
])
