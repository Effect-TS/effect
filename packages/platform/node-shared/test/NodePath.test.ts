import * as NodePath from "@effect/platform-node-shared/NodePath"
import { it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Path from "effect/Path"
import { Assert } from "effect/testing"

it.layer(NodePath.layerPosix)("POSIX file URLs", (it) => {
  it.effect("uses POSIX conversions", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      Assert.strictEquals(yield* path.fromFileUrl(new URL("file:///tmp/file.txt")), "/tmp/file.txt")
      Assert.strictEquals((yield* path.toFileUrl("/tmp/file.txt")).href, "file:///tmp/file.txt")
    }))
})

it.layer(NodePath.layerWin32)("Windows file URLs", (it) => {
  it.effect("uses Windows conversions", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      Assert.strictEquals(yield* path.fromFileUrl(new URL("file:///C:/Users/me/file.txt")), "C:\\Users\\me\\file.txt")
      Assert.strictEquals(
        (yield* path.toFileUrl("C:\\Users\\me\\file.txt")).href,
        "file:///C:/Users/me/file.txt"
      )
    }))
})

it.layer(NodePath.layerWin32)("Windows resolveWithin", (it) => {
  it.effect("applies Windows root rules", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path

      Assert.some(path.resolveWithin("C:\\srv", "a\\b.txt"), "C:\\srv\\a\\b.txt")
      Assert.some(path.resolveWithin("C:\\Srv", "..\\srv\\b.txt"), "C:\\srv\\b.txt")

      Assert.isNone(path.resolveWithin("C:\\srv", "..\\srv-other\\b.txt"))
      Assert.isNone(path.resolveWithin("C:\\srv", "C:b.txt"))
      Assert.isNone(path.resolveWithin("C:\\srv", "\\Windows"))
      Assert.isNone(path.resolveWithin("C:\\srv", "D:\\b.txt"))
      Assert.isNone(path.resolveWithin("C:\\srv", "\\\\server\\share\\b.txt"))
    }))
})
