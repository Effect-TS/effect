import * as DenoChildProcessSpawner from "@effect/platform-deno/DenoChildProcessSpawner"
import * as DenoPath from "@effect/platform-deno/DenoPath"
import { assert, describe, it } from "@effect/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as PlatformError from "effect/PlatformError"
import * as Predicate from "effect/Predicate"
import { ChildProcess } from "effect/process"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"
import * as ChildProcessSpawnerTest from "../../../effect/test/process/ChildProcessSpawnerTest.ts"

const platformError = (method: string, path: string, cause: unknown) =>
  PlatformError.systemError({
    _tag: Predicate.hasProperty(cause, "name") && cause.name === "NotFound" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
    cause
  })

const fileSystem = FileSystem.layerNoop({
  access: (path) =>
    Effect.tryPromise({
      try: () => Deno.stat(path),
      catch: (cause) => platformError("access", path, cause)
    }).pipe(Effect.asVoid),
  exists: (path) =>
    Effect.tryPromise({
      try: () => Deno.stat(path).then(() => true),
      catch: (cause) => platformError("exists", path, cause)
    }).pipe(Effect.catchTag("PlatformError", (error) =>
      error.reason._tag === "NotFound" ? Effect.succeed(false) : Effect.fail(error))),
  makeTempDirectoryScoped: (options) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => Deno.makeTempDir({ dir: options?.directory, prefix: options?.prefix }),
        catch: (cause) => platformError("makeTempDirectoryScoped", options?.directory ?? "", cause)
      }),
      (path) => Effect.promise(() => Deno.remove(path, { recursive: true })).pipe(Effect.ignore)
    ),
  writeFile: (path, data) =>
    Effect.tryPromise({
      try: () => Deno.writeFile(path, data),
      catch: (cause) => platformError("writeFile", path, cause)
    })
})

const layer = DenoChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(DenoPath.layer, fileSystem))
)

const output = (command: ChildProcess.Command) =>
  Effect.gen(function*() {
    const handle = yield* command
    return yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString)
  }).pipe(Effect.scoped, Effect.provide(layer))

ChildProcessSpawnerTest.suite("DenoChildProcessSpawner", layer, {
  processGroups: false,
  additionalFds: false
})

describe("DenoChildProcessSpawner options", () => {
  it.effect("rejects detached", () =>
    Effect.gen(function*() {
      const error = yield* ChildProcess.make("echo", ["test"], { detached: false }).pipe(Effect.flip)
      assert.deepStrictEqual(
        error.reason,
        new PlatformError.BadArgument({
          module: "ChildProcessSpawner",
          method: "spawn",
          description: "The detached option is unsupported because Deno has no equivalent"
        })
      )
    }).pipe(Effect.provide(layer)))

  it.effect("rejects additionalFds", () =>
    Effect.gen(function*() {
      const error = yield* ChildProcess.make("echo", ["test"], {
        additionalFds: { fd3: { type: "output" } }
      }).pipe(Effect.flip)
      assert.deepStrictEqual(
        error.reason,
        new PlatformError.BadArgument({
          module: "ChildProcessSpawner",
          method: "spawn",
          description: "The additionalFds option is unsupported because Deno has no equivalent"
        })
      )
    }).pipe(Effect.provide(layer)))

  it.effect("rejects additional fd pipe sources", () =>
    Effect.gen(function*() {
      const error = yield* ChildProcess.make("echo", ["test"]).pipe(
        ChildProcess.pipeTo(ChildProcess.make("cat"), { from: "fd3" }),
        Effect.flip
      )
      assert.deepStrictEqual(
        error.reason,
        new PlatformError.BadArgument({
          module: "ChildProcessSpawner",
          method: "spawn",
          description: "The additionalFds option is unsupported because Deno has no equivalent"
        })
      )
    }).pipe(Effect.provide(layer)))

  it.effect("rejects numeric file descriptors", () =>
    Effect.gen(function*() {
      for (const options of [{ stdin: 0 }, { stdout: 1 }, { stderr: 2 }] as const) {
        const error = yield* ChildProcess.make("echo", ["test"], options).pipe(Effect.flip)
        assert.strictEqual(error.reason._tag, "BadArgument")
      }
    }).pipe(Effect.provide(layer)))

  it.effect("kills every process in a pipeline", () =>
    Effect.gen(function*() {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => Deno.makeTempDir()),
        (path) => Effect.promise(() => Deno.remove(path, { recursive: true })).pipe(Effect.ignore)
      )
      const rootHeartbeat = `${directory}/root-heartbeat`
      const childHeartbeat = `${directory}/child-heartbeat`
      const handle = yield* ChildProcess.make(
        "sh",
        ["-c", "while :; do printf x >> \"$1\"; sleep 0.01; done", "pipeline-root", rootHeartbeat]
      ).pipe(
        ChildProcess.pipeTo(
          ChildProcess.make(
            "sh",
            ["-c", "while :; do printf x >> \"$1\"; sleep 0.01; done", "pipeline-child", childHeartbeat]
          )
        )
      )

      yield* TestClock.withLive(Effect.sleep("100 millis"))
      yield* handle.kill({ killSignal: "SIGKILL" })
      const rootSizeAfterKill = (yield* Effect.promise(() => Deno.stat(rootHeartbeat))).size
      const childSizeAfterKill = (yield* Effect.promise(() => Deno.stat(childHeartbeat))).size
      yield* TestClock.withLive(Effect.sleep("100 millis"))
      const rootFinalSize = (yield* Effect.promise(() => Deno.stat(rootHeartbeat))).size
      const childFinalSize = (yield* Effect.promise(() => Deno.stat(childHeartbeat))).size

      assert.strictEqual(rootFinalSize, rootSizeAfterKill)
      assert.strictEqual(childFinalSize, childSizeAfterKill)
    }).pipe(Effect.provide(layer)))

  it.effect("uses a custom shell", () =>
    Effect.gen(function*() {
      const result = yield* output(ChildProcess.make("printf custom-shell", { shell: "/bin/sh" }))
      assert.strictEqual(result, "custom-shell")
    }))
})

describe.skipIf(Deno.build.os === "windows")("DenoChildProcessSpawner stdio", { concurrent: false }, () => {
  const openFds = () => Array.from(Deno.readDirSync("/dev/fd")).length

  it.live("closes unused stdio when the scope closes", () =>
    Effect.gen(function*() {
      const command = ChildProcess.make("sh", ["-c", "echo out; echo err >&2"])
      const run = Effect.scoped(Effect.gen(function*() {
        const handle = yield* command
        assert.strictEqual(yield* handle.exitCode, 0)
      }))
      yield* run
      const before = openFds()
      for (let i = 0; i < 10; i++) {
        yield* run
      }
      while (openFds() > before) yield* Effect.sleep("10 millis")
    }).pipe(Effect.timeout("4 seconds"), Effect.provide(layer)))

  it.live("closes stdin when a writer that outlives the scope finishes", () =>
    Effect.gen(function*() {
      const command = ChildProcess.make("cat", { stdin: { stream: "pipe", endOnDone: false } })
      const run = Effect.gen(function*() {
        const started = yield* Deferred.make<void>()
        const finish = yield* Deferred.make<void>()
        const input = Stream.fromEffectDrain(
          Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(finish))
        )
        const writer = yield* Effect.scoped(Effect.gen(function*() {
          const handle = yield* command
          const writer = yield* Effect.forkDetach(Stream.run(input, handle.stdin))
          yield* Deferred.await(started)
          return writer
        }))
        yield* Deferred.succeed(finish, undefined)
        yield* Fiber.join(writer)
      })
      yield* run
      const before = openFds()
      for (let i = 0; i < 10; i++) {
        yield* run
      }
      while (openFds() > before) yield* Effect.sleep("10 millis")
    }).pipe(Effect.timeout("4 seconds"), Effect.provide(layer)))

  it.live("closes unused stdin before waiting for the child to exit", () =>
    Effect.gen(function*() {
      const script = "trap 'cat; exit 0' TERM; echo ready; while :; do sleep 0.05; done"
      const handle = yield* Effect.scoped(Effect.gen(function*() {
        const handle = yield* ChildProcess.make("sh", ["-c", script], { forceKillAfter: "2 seconds" })
        yield* Stream.runHead(handle.stdout)
        return handle
      }))
      assert.strictEqual(yield* handle.exitCode, 0)
    }).pipe(Effect.provide(layer)))

  it.live("keeps output readable after exit until the scope closes", () =>
    Effect.gen(function*() {
      const handle = yield* Effect.scoped(Effect.gen(function*() {
        const handle = yield* ChildProcess.make("sh", ["-c", "echo out; echo err >&2"])
        assert.strictEqual(yield* handle.exitCode, 0)
        assert.strictEqual(yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString), "out\n")
        return handle
      }))
      const error = yield* Stream.runDrain(handle.stderr).pipe(
        Effect.as("output remained readable after scope close"),
        Effect.flip
      )
      assert.strictEqual(error._tag, "PlatformError")
    }).pipe(Effect.timeout("4 seconds"), Effect.provide(layer)))
})
