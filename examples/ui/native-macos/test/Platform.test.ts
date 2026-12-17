import { Css } from "@effect/ui-native/kit"
import * as Option from "effect/Option"
import Platform from "react-native/Libraries/Utilities/Platform"
import { assert, it } from "vitest"

it("loads react-native-macos in place of react-native", () => {
  assert.strictEqual(Platform.OS, "macos")
  assert.strictEqual<unknown>(
    Option.getOrUndefined(Css.color("red")),
    0xffff0000
  )
})
