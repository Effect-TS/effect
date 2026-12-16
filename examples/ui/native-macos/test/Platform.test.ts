import { Css } from "@effect/ui-native/kit"
import * as Option from "effect/Option"
import { Assert } from "effect/testing"
import Platform from "react-native/Libraries/Utilities/Platform"
import { it } from "vitest"

it("loads react-native-macos in place of react-native", () => {
  Assert.strictEquals(Platform.OS, "macos")
  Assert.strictEquals<unknown>(
    Option.getOrUndefined(Css.color("red")),
    0xffff0000
  )
})
