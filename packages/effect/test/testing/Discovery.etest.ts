import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, FileSystem, Layer, Path, PathFilter } from "effect"
import { Assert, Test } from "effect/testing"
import { TestDiscovery } from "effect/testing/runner"

export default Test.root({ label: "TestDiscovery", shared: Layer.merge(NodeFileSystem.layer, NodePath.layer) })(
  function*() {
    yield* Test.test("selects files in path order, preserving absolute matches and excluding directories")(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const root = path.join(dir, "project")
      yield* fs.makeDirectory(path.join(root, "a"), { recursive: true })
      const files = [path.join(root, "a.ts"), path.join(root, "a", "z.ts")]
      for (const file of files) yield* fs.writeFileString(file, "")
      const absolute = root.split(path.sep).join("/") + "/**"
      for (const pattern of ["**", "**/*.ts", absolute, PathFilter.select("**")]) {
        const entries = yield* TestDiscovery.files(pattern).discover(root)
        Assert.equals(entries, files.map((file) => ({ file, id: file })))
      }
      const outside = path.join(dir, "other.ts")
      yield* fs.writeFileString(outside, "")
      const error = yield* Effect.flip(TestDiscovery.files(outside.split(path.sep).join("/")).discover(root))
      Assert.strictEquals(error.root, root)
      Assert.includes(error.message, "outside project root")
    })

    yield* Test.test("preserves the root and cause of synchronous throws and typed failures")(function*() {
      const cause = new Error("unreadable directory")
      for (
        const discover of [() => Effect.fail(cause), () => {
          throw cause
        }]
      ) {
        const error = yield* Effect.flip(TestDiscovery.make(discover).discover("/repo/broken"))
        Assert.hasTag(error, "DiscoveryError")
        Assert.strictEquals(error.root, "/repo/broken")
        Assert.strictEquals(error.cause, cause)
        Assert.includes(error.message, "/repo/broken")
      }
    })

    yield* Test.test("reports a glob failure as a DiscoveryError")(function*() {
      const error = yield* Effect.flip(TestDiscovery.files("**/*.test.ts").discover("/repo/missing")).pipe(
        Effect.provide(FileSystem.layerNoop({}))
      )
      Assert.hasTag(error, "DiscoveryError")
      Assert.strictEquals(error.root, "/repo/missing")
    })
  }
)
