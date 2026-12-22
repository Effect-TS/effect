import * as DenoFileSystem from "@effect/platform-deno/DenoFileSystem"
import * as DenoPath from "@effect/platform-deno/DenoPath"
import { assert, it } from "@effect/vitest"
import { Effect, Path } from "effect"
import * as MigratorFileSystem from "effect/sql/MigratorFileSystem"

const cwdFileUrl = (relativePath: string): string => {
  const segments = Deno.cwd().replaceAll("\\", "/").split("/").filter((s) => s.length > 0)
  const encoded = segments.map((s, i) => (i === 0 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s)))
  const base = encoded.length === 0 ? "file:///" : `file:///${encoded.join("/")}/`
  return new URL(relativePath, base).href
}

it.layer(DenoPath.layer)("Integration", (it) => {
  it.effect("runs the demo program", () =>
    Effect.gen(function*() {
      // Access the Path service
      const path = yield* Path.Path

      // Join parts of a path to create a complete file path
      const tmpPath = path.join("tmp", "file.txt")

      assert.strictEqual(tmpPath, "tmp/file.txt")
    }))

  it.effect("resolves relative paths to file URLs preserving trailing slashes", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      assert.strictEqual(
        (yield* path.toFileUrl("repro-migrations/1_init.ts")).href,
        cwdFileUrl("repro-migrations/1_init.ts")
      )
      assert.strictEqual(
        (yield* path.toFileUrl("./repro-migrations/")).href,
        cwdFileUrl("repro-migrations/")
      )
    }))

  it.effect("loads migrations from a relative directory", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path
      const fixtureDir = yield* path.fromFileUrl(new URL("../../../effect/test/fixtures/migrator", import.meta.url))
      const relativeDir = path.relative(Deno.cwd(), fixtureDir)
      assert.isFalse(path.isAbsolute(relativeDir))

      const migrations = yield* MigratorFileSystem.fromFileSystem(relativeDir)
      assert.strictEqual(migrations.length, 1)

      const load = migrations[0]![2] as Effect.Effect<unknown, unknown>
      const imported = yield* load
      assert.strictEqual((imported as { readonly marker: string }).marker, "loaded")
    }).pipe(Effect.provide(DenoFileSystem.layer)))
})

it.layer(DenoPath.layerPosix)("POSIX file URLs", (it) => {
  it.effect("uses POSIX conversions", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      assert.strictEqual(yield* path.fromFileUrl(new URL("file:///tmp/file.txt")), "/tmp/file.txt")
      assert.strictEqual((yield* path.toFileUrl("/tmp/file.txt")).href, "file:///tmp/file.txt")
    }))

  it.effect("resolves relative paths to file URLs preserving trailing slashes", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      assert.strictEqual(
        (yield* path.toFileUrl("repro-migrations/1_init.ts")).href,
        cwdFileUrl("repro-migrations/1_init.ts")
      )
      assert.strictEqual(
        (yield* path.toFileUrl("./repro-migrations/")).href,
        cwdFileUrl("repro-migrations/")
      )
    }))
})

it.layer(DenoPath.layerWin32)("Windows file URLs", (it) => {
  it.effect("uses Windows conversions", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      assert.strictEqual(yield* path.fromFileUrl(new URL("file:///C:/Users/me/file.txt")), "C:\\Users\\me\\file.txt")
      assert.strictEqual(
        (yield* path.toFileUrl("C:\\Users\\me\\file.txt")).href,
        "file:///C:/Users/me/file.txt"
      )
    }))

  it.effect("resolves relative paths to file URLs preserving trailing slashes", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      assert.strictEqual(
        (yield* path.toFileUrl("repro-migrations\\1_init.ts")).href,
        cwdFileUrl("repro-migrations/1_init.ts")
      )
      assert.strictEqual(
        (yield* path.toFileUrl(".\\repro-migrations\\")).href,
        cwdFileUrl("repro-migrations/")
      )
      assert.strictEqual(
        (yield* path.toFileUrl("./repro-migrations/")).href,
        cwdFileUrl("repro-migrations/")
      )
    }))
})
