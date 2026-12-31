import * as NodeWorker from "@effect/platform-node/NodeWorker"
import { assert, describe, it } from "@effect/vitest"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import { TestClock } from "effect/testing"
import * as Worker from "effect/workers/Worker"
import { WorkerError } from "effect/workers/WorkerError"
import * as ChildProcess from "node:child_process"
import { once } from "node:events"
import { Worker as NativeWorker } from "node:worker_threads"

const fixture = new URL("./fixtures/worker-runner.ts", import.meta.url)
const runMainFixture = new URL("./fixtures/worker-runner-main.ts", import.meta.url)
const unresponsive = `require("node:worker_threads").parentPort.postMessage([0]); setInterval(() => {}, 1000)`

const startChild = Effect.fnUntraced(function*(
  script = "process.send([0]); setInterval(() => {}, 1000)",
  timeout = Duration.millis(50)
) {
  const child = ChildProcess.spawn(process.execPath, ["-e", script], {
    stdio: ["ignore", "ignore", "ignore", "ipc"]
  })
  const kill = child.kill.bind(child)
  yield* Effect.addFinalizer(() => Effect.sync(() => kill("SIGKILL")))
  const scope = yield* Scope.fork(yield* Effect.scope)
  const ready = yield* Deferred.make<void>()
  const worker = yield* Worker.WorkerPlatform.use((platform) => platform.spawn(0)).pipe(
    Effect.provide(NodeWorker.layer(() => child))
  )
  yield* worker.run(() => Effect.void, { onSpawn: Deferred.succeed(ready, undefined) }).pipe(
    Effect.provideService(Worker.CloseTimeout, timeout),
    Effect.forkIn(scope)
  )
  yield* Deferred.await(ready)
  return { child, scope, worker }
})

const runChild = Effect.fnUntraced(function*(script: string, disconnected = false) {
  const child = ChildProcess.spawn(process.execPath, ["-e", script], {
    stdio: ["ignore", "ignore", "ignore", "ipc"]
  })
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    })
  )
  if (disconnected) yield* Effect.promise(() => once(child, "disconnect"))
  const error = yield* Worker.WorkerPlatform.use((platform) => platform.spawn(0)).pipe(
    Effect.flatMap((worker) => worker.run(() => Effect.void)),
    Effect.provide(NodeWorker.layer(() => child)),
    Effect.provideService(Worker.CloseTimeout, Duration.seconds(1)),
    Effect.flip,
    Effect.timeout("4 seconds")
  )
  assert.strictEqual(error.reason._tag, "WorkerReceiveError")
  return { child, message: error.message }
})

describe("NodeWorkerRunner", () => {
  it.live("sendUnsafe preserves reply payloads", () =>
    Effect.scoped(
      Effect.gen(function*() {
        const replies = yield* Queue.unbounded<unknown>()
        const ready = yield* Deferred.make<void>()
        const native = new NativeWorker(fixture, { execArgv: [] })
        const worker = yield* Worker.WorkerPlatform.use((platform) => platform.spawn<unknown, void>(0)).pipe(
          Effect.provide(NodeWorker.layer(() => native))
        )
        yield* worker.run((reply) => Queue.offer(replies, reply), {
          onSpawn: Deferred.succeed(ready, undefined)
        }).pipe(Effect.forkScoped)
        yield* Deferred.await(ready)

        yield* worker.send(undefined)

        assert.deepStrictEqual(yield* Queue.take(replies), { value: 42 })
      })
    ), { timeout: 20_000 })

  it.effect("terminates an unresponsive worker at CloseTimeout", () =>
    Effect.gen(function*() {
      const native = new NativeWorker(unresponsive, { eval: true })
      yield* Effect.addFinalizer(() => Effect.promise(() => native.terminate()))
      let terminated = 0
      const terminate = native.terminate.bind(native)
      native.terminate = () => {
        terminated++
        return terminate()
      }
      const scope = yield* Scope.make()
      const ready = yield* Deferred.make<void>()
      yield* Worker.WorkerPlatform.use((platform) => platform.spawn(0)).pipe(
        Effect.flatMap((worker) => worker.run(() => Effect.void, { onSpawn: Deferred.succeed(ready, undefined) })),
        Effect.provide(NodeWorker.layer(() => native)),
        Effect.provideService(Worker.CloseTimeout, Duration.seconds(1)),
        Effect.forkIn(scope)
      )
      yield* Deferred.await(ready)

      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void))
      yield* TestClock.adjust(Duration.millis(999))
      assert.strictEqual(terminated, 0)
      yield* TestClock.adjust(Duration.millis(1))
      yield* Fiber.join(closing)
      assert.strictEqual(terminated, 1)
    }))

  it.live("flushes the close frame before disconnecting a cooperative child", () =>
    Effect.gen(function*() {
      const { child, scope } = yield* startChild(
        `
        let received = false
        process.on("message", ([tag]) => { received = tag === 1 })
        process.on("disconnect", () => process.exit(received ? 0 : 1))
        process.send([0])
      `,
        Duration.seconds(2)
      )
      yield* Scope.close(scope, Exit.void)
      assert.strictEqual(child.exitCode, 0)
      assert.isFalse(child.killed)
    }), { timeout: 20_000 })

  it.effect("rejects late sends and shares one shutdown deadline after disconnect", () =>
    Effect.gen(function*() {
      const { child, scope, worker } = yield* startChild(`
        process.once("message", () => process.disconnect())
        process.send([0])
        setInterval(() => {}, 1000)
      `)
      const disconnected = once(child, "disconnect")
      yield* worker.send("disconnect")
      yield* Effect.promise(() => disconnected)
      const error = yield* Effect.flip(worker.send("late"))
      assert.strictEqual(error.reason._tag, "WorkerSendError")
      let signals = 0
      child.kill = () => {
        signals++
        return true
      }
      yield* TestClock.adjust(Duration.millis(50))
      assert.strictEqual(signals, 1)
      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void))
      yield* TestClock.adjust(Duration.seconds(1))
      assert.strictEqual(signals, 1)
      yield* Fiber.join(closing)
    }), { timeout: 20_000 })

  it.live("waits for a child process to exit after forcing it to stop", () =>
    Effect.gen(function*() {
      const { child, scope } = yield* startChild()
      yield* Scope.close(scope, Exit.void)
      assert.isTrue(child.killed)
      assert.isTrue(child.signalCode !== null || child.exitCode !== null)
    }), { timeout: 20_000 })

  it.effect("bounds the wait when a child accepts the signal but never reports exit", () =>
    Effect.gen(function*() {
      const { child, scope } = yield* startChild()
      let signalled = false
      child.kill = () => {
        signalled = true
        return true
      }
      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void))
      yield* TestClock.adjust(Duration.millis(50))
      assert.isTrue(signalled)
      assert.isUndefined(closing.pollUnsafe())
      yield* TestClock.adjust(Duration.seconds(1))
      yield* Fiber.join(closing)
    }))

  it.live("allows a disconnected child to finish cleanup within CloseTimeout", () =>
    Effect.gen(function*() {
      const { child, message } = yield* runChild(`
        process.send([0], () => {
          process.disconnect()
          setTimeout(() => process.exit(0), 350)
        })
      `)
      assert.strictEqual(child.exitCode, 0)
      assert.include(message, "IPC channel disconnected")
    }))

  it.live("retires a child that disconnected before the spawner returned", () =>
    Effect.gen(function*() {
      const { child, message } = yield* runChild("process.disconnect(); setInterval(() => {}, 1000)", true)
      assert.include(message, "IPC channel disconnected")
      assert.isTrue(child.killed)
    }), { timeout: 10_000 })

  it.live("reports the exit code when a crash closes IPC first", () =>
    Effect.gen(function*() {
      const { message } = yield* runChild("process.exit(42)")
      assert.include(message, "exited with code: 42")
    }))

  it.live.skipIf(process.platform === "win32")(
    "reports the signal when a child is terminated externally",
    () =>
      Effect.gen(function*() {
        const { message } = yield* runChild("process.kill(process.pid, \"SIGTERM\")")
        assert.include(message, "SIGTERM")
      })
  )

  it.live("a child process worker ends when its parent is gone", () =>
    Effect.gen(function*() {
      const child = ChildProcess.fork(runMainFixture, { execArgv: [] })
      yield* Effect.addFinalizer(() => Effect.sync(() => child.kill("SIGKILL")))
      const exited = Deferred.makeUnsafe<readonly [number | null, NodeJS.Signals | null]>()
      child.once("exit", (code, signal) => Deferred.doneUnsafe(exited, Exit.succeed([code, signal] as const)))
      yield* Effect.callback<void>((resume) => {
        child.once("message", () => resume(Effect.void))
      })

      child.send([0, undefined])
      child.disconnect()

      assert.deepStrictEqual(yield* Deferred.await(exited).pipe(Effect.timeout(Duration.seconds(10))), [0, null])
    }), { timeout: 20_000 })

  it.live("fails a worker that cannot be spawned before CloseTimeout", () =>
    Effect.gen(function*() {
      const error = yield* Worker.WorkerPlatform.use((platform) => platform.spawn(0)).pipe(
        Effect.flatMap((worker) => worker.run(() => Effect.void)),
        Effect.provide(NodeWorker.layer(() => ChildProcess.fork(fixture, { execPath: "/nonexistent/node" }))),
        Effect.provideService(Worker.CloseTimeout, Duration.seconds(20)),
        Effect.scoped,
        Effect.timeout(Duration.seconds(5)),
        Effect.flip
      )
      assert.instanceOf(error, WorkerError)
      assert.strictEqual(error.reason._tag, "WorkerReceiveError")
      assert.strictEqual((error.reason.cause as NodeJS.ErrnoException).code, "ENOENT")
    }), { timeout: 30_000 })
})
