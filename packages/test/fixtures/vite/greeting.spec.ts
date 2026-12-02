// A test file only Vite can load: it imports a module a Vite plugin serves, and
// uses an enum, which Node's type stripping does not run
import { Test } from "effect/testing"
// @ts-expect-error served by the plugin in vite.config.ts
import { greeting } from "virtual:greeting"

enum Expected {
  Greeting = "hello from vite"
}

export default Test.register(function*() {
  yield* Test.test("greets")(function*() {
    if (greeting !== Expected.Greeting) throw new Error(`unexpected greeting: ${greeting}`)
  })
})
