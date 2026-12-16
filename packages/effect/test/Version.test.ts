import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import * as Version from "effect/Version"

describe("Version", () => {
  it("exposes a real version and supports isolated version overrides", () => {
    const original = Version.getCurrentVersion()
    Assert.match(original, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)
    Assert.notStrictEquals(original, "0.0.0")
    try {
      Version.setCurrentVersion("test-version")
      Assert.strictEquals(Version.getCurrentVersion(), "test-version")
    } finally {
      Version.setCurrentVersion(original)
    }
    Assert.strictEquals(Version.getCurrentVersion(), original)
  })
})
