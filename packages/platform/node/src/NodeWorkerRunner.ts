/**
 * Node.js runtime support for workers that serve Effect worker requests.
 *
 * `NodeWorkerRunner` supplies the Node implementation of the Effect worker
 * runner platform. The exported `layer` runs inside a `node:worker_threads`
 * worker through `parentPort`, or inside a child process through
 * `process.send`. It listens for parent messages, runs handlers registered with
 * `WorkerRunner`, sends replies over the same channel, and closes when the
 * parent sends the close message or, for a child process, when the parent
 * process is gone.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { WorkerError, WorkerReceiveError, WorkerSpawnError } from "effect/workers/WorkerError"
import * as WorkerRunner from "effect/workers/WorkerRunner"
import * as WorkerThreads from "node:worker_threads"

const isChannelClosedError = (error: NodeJS.ErrnoException): boolean =>
  error.code === "ERR_IPC_CHANNEL_CLOSED" ||
  error.code === "EPIPE" ||
  error.code === "ECONNRESET"

/**
 * Provides the `WorkerRunnerPlatform` for code running inside a Node worker
 * thread or child process, routing parent messages to the registered handler
 * and sending responses back through the parent channel.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer: Layer.Layer<WorkerRunner.WorkerRunnerPlatform> = Layer.succeed(WorkerRunner.WorkerRunnerPlatform)({
  start<O = unknown, I = unknown>() {
    return Effect.gen(function*() {
      const parentPort = WorkerThreads.parentPort
      if (!parentPort && !process.send) {
        return yield* new WorkerError({
          reason: new WorkerSpawnError({ message: "not in a worker" })
        })
      }

      const sendRaw = parentPort
        ? (_portId: number, message: any, transfers?: any) => parentPort.postMessage(message, transfers)
        : (_portId: number, message: any, _transfers?: any) => {
          if (process.connected) {
            process.send!(message, (error) => {
              if (error && !isChannelClosedError(error)) {
                process.emit("error", error)
              }
            })
          }
        }
      const sendUnsafe = (_portId: number, message: O, transfers?: ReadonlyArray<unknown>) =>
        sendRaw(_portId, [1, message], transfers)
      const send = (_portId: number, message: O, transfers?: ReadonlyArray<unknown>) =>
        Effect.sync(() => sendUnsafe(_portId, message, transfers))

      const run = <A, E, R>(
        handler: (portId: number, message: I) => Effect.Effect<A, E, R> | void
      ): Effect.Effect<void, WorkerError, R> =>
        Effect.scopedWith(Effect.fnUntraced(function*(scope) {
          if (!parentPort && !process.connected) {
            return
          }
          const closeLatch = Deferred.makeUnsafe<void, WorkerError>()
          const trackFiber = Fiber.runIn(scope)
          const services = yield* Effect.context<R>()
          const runFork = Effect.runForkWith(services)
          const onExit = (exit: Exit.Exit<any, E>) => {
            if (exit._tag === "Failure" && !Cause.hasInterruptsOnly(exit.cause)) {
              runFork(Effect.logError("unhandled error in worker", exit.cause))
            }
          }
          const port = parentPort ?? process
          function onMessage(message: WorkerRunner.PlatformMessage<I>) {
            if (message[0] === 0) {
              const result = handler(0, message[1])
              if (Effect.isEffect(result)) {
                const fiber = runFork(result)
                fiber.addObserver(onExit)
                trackFiber(fiber)
              }
            } else {
              if (parentPort) {
                // Deno implements parentPort without close. The close latch still releases the worker scope.
                parentPort.close?.()
              } else {
                process.channel?.unref()
              }
              Deferred.doneUnsafe(closeLatch, Exit.void)
            }
          }
          port.on("message", onMessage)

          function onMessageError(cause: unknown) {
            Deferred.doneUnsafe(
              closeLatch,
              new WorkerError({
                reason: new WorkerReceiveError({
                  message: "received messageerror event",
                  cause
                })
              })
            )
          }
          function onError(cause: unknown) {
            Deferred.doneUnsafe(
              closeLatch,
              new WorkerError({
                reason: new WorkerReceiveError({
                  message: "received error event",
                  cause
                })
              })
            )
          }
          function onDisconnect() {
            Deferred.doneUnsafe(closeLatch, Exit.void)
          }
          if (parentPort) {
            parentPort.on("messageerror", onMessageError)
            parentPort.on("error", onError)
          } else {
            process.on("disconnect", onDisconnect)
          }

          yield* Scope.addFinalizer(
            scope,
            Effect.sync(() => {
              port.off("message", onMessage)
              if (parentPort) {
                parentPort.off("messageerror", onMessageError)
                parentPort.off("error", onError)
              } else {
                process.off("disconnect", onDisconnect)
              }
            })
          )

          sendRaw(0, [0])

          return yield* Deferred.await(closeLatch)
        }))

      return { run, send, sendUnsafe }
    })
  }
})
