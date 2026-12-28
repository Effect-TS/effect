/**
 * Parent-side Node.js support for Effect workers.
 *
 * `layerPlatform` installs the `WorkerPlatform` used by a Node program that
 * owns workers. It supports both `node:worker_threads` workers and IPC-enabled
 * child processes, routing messages through Effect's worker protocol. `layer`
 * combines that platform with a `Spawner` callback, and the platform asks
 * workers to close on scope finalization before forcefully terminating them on
 * timeout.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Worker from "effect/workers/Worker"
import { WorkerError, WorkerReceiveError } from "effect/workers/WorkerError"
import type * as ChildProcess from "node:child_process"
import type * as WorkerThreads from "node:worker_threads"
import { Shutdown } from "./internal/worker.ts"

/**
 * Provides the Node `WorkerPlatform` for `worker_threads` workers and child
 * process workers, wiring messages, errors, and exits into Effect workers and
 * terminating the worker if it has not exited within `Worker.CloseTimeout`
 * after being asked to close.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerPlatform: Layer.Layer<Worker.WorkerPlatform> = Layer.succeed(Worker.WorkerPlatform)(
  Worker.makePlatform<WorkerThreads.Worker | ChildProcess.ChildProcess>()({
    setup({ scope, worker }) {
      return Effect.gen(function*() {
        const exited = Deferred.makeUnsafe<void>()
        const closeTimeout = yield* Worker.CloseTimeout
        const shutdown = yield* Shutdown
        const disconnectTimeout = shutdown ? Duration.min(closeTimeout, shutdown.disconnectTimeout) : closeTimeout
        let forced = false
        const port = "postMessage" in worker ?
          {
            postMessage: worker.postMessage.bind(worker),
            requestClose: () => worker.postMessage([1]),
            kill: () => Effect.asVoid(Effect.promise(() => worker.terminate()))
          } :
          {
            postMessage(message: any) {
              if (worker.connected) worker.send(message)
            },
            requestClose() {
              if (!worker.connected) return
              // Flush the last frame before disconnecting the host's end of IPC.
              worker.send([1], () => {
                if (worker.connected) worker.disconnect()
              })
            },
            kill: () => {
              forced = worker.kill("SIGKILL")
              return forced
                ? Deferred.await(exited).pipe(Effect.timeoutOption("1 second"), Effect.asVoid)
                : Effect.void
            }
          }
        const onExit = () => Deferred.doneUnsafe(exited, Exit.void)
        worker.once("exit", onExit)
        if (
          !("postMessage" in worker) &&
          (worker.pid === undefined || worker.exitCode != null || worker.signalCode != null)
        ) {
          onExit()
        }
        // A disconnect can race scope finalization. Share the same shutdown
        // deadline and forced-exit wait, including when the request is interrupted.
        const stop = Effect.uninterruptible(
          Effect.suspend(() => {
            if (Deferred.isDoneUnsafe(exited)) return Effect.void
            const timeout = "postMessage" in worker || worker.connected ? closeTimeout : disconnectTimeout
            port.requestClose()
            return Deferred.await(exited).pipe(Effect.timeout(timeout))
          }).pipe(Effect.catchCause(() => port.kill()))
        )
        const close = yield* Effect.cached(shutdown ? Effect.provideService(stop, Clock.Clock, shutdown.clock) : stop)
        yield* Scope.addFinalizer(scope, close)
        return { worker, postMessage: port.postMessage, close, wasForced: () => forced }
      })
    },
    listen({ deferred, emit, port }) {
      port.worker.on("message", (message) => {
        emit(message)
      })
      port.worker.on("messageerror", (cause) => {
        Deferred.doneUnsafe(
          deferred,
          new WorkerError({
            reason: new WorkerReceiveError({
              message: "A messageerror event was emitted",
              cause
            })
          })
        )
      })
      port.worker.on("error", (cause) => {
        Deferred.doneUnsafe(
          deferred,
          new WorkerError({
            reason: new WorkerReceiveError({
              message: "An error event was emitted",
              cause
            })
          })
        )
      })
      const worker = port.worker
      const exitError = (code: number | null, signal?: string | null) =>
        new WorkerError({
          reason: new WorkerReceiveError({
            message: signal ? "The worker exited with signal: " + signal : "The worker has exited with code: " + code
          })
        })
      if ("postMessage" in worker) {
        worker.once("exit", (code) => Deferred.doneUnsafe(deferred, exitError(code)))
        return Effect.void
      }
      worker.once("exit", (code, signal) => Deferred.doneUnsafe(deferred, exitError(code, signal)))
      if (worker.pid !== undefined) {
        // Node can close IPC before delivering the exit status of a crash.
        const disconnected = () =>
          Deferred.doneUnsafe(
            deferred,
            Effect.andThen(port.close, () =>
              !port.wasForced() && (worker.signalCode != null || (worker.exitCode != null && worker.exitCode !== 0))
                ? exitError(worker.exitCode, worker.signalCode)
                : new WorkerError({
                  reason: new WorkerReceiveError({ message: "The worker IPC channel disconnected" })
                }))
          )
        worker.once("disconnect", disconnected)
        if (!worker.connected) disconnected()
      }
      return Effect.void
    }
  })
)

/**
 * Provides the Node `WorkerPlatform` together with a `Worker.Spawner` created
 * from the supplied worker or child-process spawning function.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer = (
  spawn: (id: number) => WorkerThreads.Worker | ChildProcess.ChildProcess
): Layer.Layer<Worker.WorkerPlatform | Worker.Spawner> =>
  Layer.merge(
    Worker.layerSpawner(spawn),
    layerPlatform
  )
