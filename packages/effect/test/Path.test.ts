import { describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Path from "effect/Path"
import { Assert } from "effect/testing"

describe("Path", () => {
  it.effect("format adds a missing dot to extensions", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      Assert.strictEquals(path.format({ name: "report", ext: "csv" }), "report.csv")
      Assert.strictEquals(path.format({ name: "report", ext: ".csv" }), "report.csv")
      Assert.strictEquals(path.format({ name: "report", ext: "" }), "report")
    }).pipe(Effect.provide(Path.layer)))

  it.effect("resolveWithin keeps POSIX paths lexically inside the root", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      Assert.some(path.resolveWithin("/srv/app", "src/index.ts"), "/srv/app/src/index.ts")
      Assert.some(path.resolveWithin("/srv/app/", "src/index.ts"), "/srv/app/src/index.ts")
      Assert.some(path.resolveWithin("/srv/app", "."), "/srv/app")
      Assert.some(path.resolveWithin("/srv/app", ""), "/srv/app")
      Assert.some(path.resolveWithin("/srv/app", "..foo"), "/srv/app/..foo")
      Assert.some(path.resolveWithin("/", "etc/passwd"), "/etc/passwd")

      Assert.isNone(path.resolveWithin("/srv/app", "../app-other/x.ts"))
      Assert.isNone(path.resolveWithin("/srv/app", "a/../../b"))
      Assert.isNone(path.resolveWithin("/srv/app", "/etc/passwd"))
    }).pipe(Effect.provide(Path.layer)))

  it.effect("fromFileUrl fails with BadArgument for malformed percent-encodings", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      Assert.strictEquals(yield* path.fromFileUrl(new URL("file:///tmp/a%20b")), "/tmp/a b")

      const error = yield* Effect.flip(path.fromFileUrl(new URL("file:///tmp/%")))
      Assert.strictEquals(error._tag, "BadArgument")
      Assert.strictEquals(error.module, "Path")
      Assert.strictEquals(error.method, "fromFileUrl")
      Assert.isTrue(error.cause instanceof URIError)
    }).pipe(Effect.provide(Path.layer)))
})
