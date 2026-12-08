import * as NodeWorker from "@effect/platform-node/NodeWorker"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Worker from "effect/workers/Worker"
import * as ChildProcess from "node:child_process"

const workerFixture = new URL("./worker-runner-main.ts", import.meta.url)

// Spawns a child process worker, prints its pid once it is running, then
// waits until it is killed.
await Effect.runPromise(
  Effect.gen(function*() {
    const child = ChildProcess.fork(workerFixture, { execArgv: [] })
    const ready = yield* Deferred.make<void>()
    const worker = yield* Worker.WorkerPlatform.use((platform) => platform.spawn(0)).pipe(
      Effect.provide(NodeWorker.layer(() => child))
    )
    yield* worker.run(() => Effect.void, { onSpawn: Deferred.succeed(ready, undefined) }).pipe(Effect.forkScoped)
    yield* Deferred.await(ready)
    process.stdout.write(`${child.pid}\n`)
    return yield* Effect.never
  }).pipe(Effect.scoped)
)
