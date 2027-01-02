import { describe, it, vi } from "@effect/vitest"
import { assertNone, assertSome, assertTrue, strictEqual } from "@effect/vitest/utils"
import * as Effect from "effect/Effect"
import * as Path from "effect/Path"

describe("Path", () => {
  it.effect("format adds a missing dot to extensions", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      strictEqual(path.format({ name: "report", ext: "csv" }), "report.csv")
      strictEqual(path.format({ name: "report", ext: ".csv" }), "report.csv")
      strictEqual(path.format({ name: "report", ext: "" }), "report")
    }).pipe(Effect.provide(Path.layer)))

  it.effect("resolveWithin keeps POSIX paths lexically inside the root", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      assertSome(path.resolveWithin("/srv/app", "src/index.ts"), "/srv/app/src/index.ts")
      assertSome(path.resolveWithin("/srv/app/", "src/index.ts"), "/srv/app/src/index.ts")
      assertSome(path.resolveWithin("/srv/app", "."), "/srv/app")
      assertSome(path.resolveWithin("/srv/app", ""), "/srv/app")
      assertSome(path.resolveWithin("/srv/app", "..foo"), "/srv/app/..foo")
      assertSome(path.resolveWithin("/", "etc/passwd"), "/etc/passwd")

      assertNone(path.resolveWithin("/srv/app", "../app-other/x.ts"))
      assertNone(path.resolveWithin("/srv/app", "a/../../b"))
      assertNone(path.resolveWithin("/srv/app", "/etc/passwd"))
    }).pipe(Effect.provide(Path.layer)))

  it.effect("fromFileUrl fails with BadArgument for malformed percent-encodings", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      strictEqual(yield* path.fromFileUrl(new URL("file:///tmp/a%20b")), "/tmp/a b")

      const error = yield* Effect.flip(path.fromFileUrl(new URL("file:///tmp/%")))
      strictEqual(error._tag, "BadArgument")
      strictEqual(error.module, "Path")
      strictEqual(error.method, "fromFileUrl")
      assertTrue(error.cause instanceof URIError)
    }).pipe(Effect.provide(Path.layer)))

  it.effect("resolve normalizes Windows cwd to POSIX paths while preserving backslashes in inputs", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => vi.spyOn(globalThis.process, "cwd")),
      (spy) =>
        Effect.gen(function*() {
          const path = yield* Path.Path

          spy.mockReturnValue("C:\\Users\\me\\project")
          strictEqual(path.resolve(), "/Users/me/project")
          strictEqual(path.resolve("foo"), "/Users/me/project/foo")
          strictEqual(path.resolve("../bar"), "/Users/me/bar")
          strictEqual(path.resolve("a\\b"), "/Users/me/project/a\\b")
          strictEqual(path.resolve("/abs/a\\b"), "/abs/a\\b")
          assertTrue(path.isAbsolute(path.resolve("foo")))
          strictEqual((yield* path.toFileUrl("./foo/")).href, "file:///Users/me/project/foo/")

          spy.mockReturnValue("\\\\server\\share\\dir")
          strictEqual(path.resolve("foo"), "/server/share/dir/foo")

          spy.mockReturnValue("/tmp/a\\b")
          strictEqual(path.resolve("foo"), "/tmp/a\\b/foo")
        }),
      (spy) => Effect.sync(() => spy.mockRestore())
    ).pipe(Effect.provide(Path.layer)))

  it.effect("resolve falls back to / when process.cwd is unavailable", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => Object.getOwnPropertyDescriptor(globalThis, "process")),
      () =>
        Effect.gen(function*() {
          const path = yield* Path.Path

          Object.defineProperty(globalThis, "process", {
            configurable: true,
            writable: true,
            value: undefined
          })
          strictEqual(path.resolve(), "/")
          strictEqual(path.resolve("foo"), "/foo")
          strictEqual(path.resolve("../bar"), "/bar")
          strictEqual(path.resolve("a\\b"), "/a\\b")
          strictEqual(path.resolve("/abs"), "/abs")
          strictEqual((yield* path.toFileUrl("foo/")).href, "file:///foo/")

          Object.defineProperty(globalThis, "process", {
            configurable: true,
            writable: true,
            value: {}
          })
          strictEqual(path.resolve("foo"), "/foo")
        }),
      (descriptor) =>
        Effect.sync(() => {
          if (descriptor) {
            Object.defineProperty(globalThis, "process", descriptor)
          }
        })
    ).pipe(Effect.provide(Path.layer)))
})
