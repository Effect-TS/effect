import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import * as ListNavigation from "effect/ui/kit/ListNavigation"

describe("ListNavigation", () => {
  it("target returns -1 for navigation keys on an empty list and undefined for other keys", () => {
    const empty = { at: -1, last: -1 }
    for (const key of ["Home", "End", "ArrowDown", "ArrowUp"]) {
      Assert.strictEquals(ListNavigation.target(key, empty), -1)
    }
    Assert.isUndefined(ListNavigation.target("a", empty))
  })
})
