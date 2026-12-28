import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as TestLoader from "effect/testing/runner/TestLoader"
import * as TestRunner from "effect/testing/runner/TestRunner"
import * as WorkerEntry from "../WorkerEntry.ts"
import { plainNode } from "./workerRuntime.ts"

const launchState = () => {
  const env = { ...process.env }
  const keys = Object.keys(env)
  const cwd = process.cwd()
  const execPath = process.execPath
  const args = JSON.stringify(process.execArgv)
  return () =>
    cwd === process.cwd() && execPath === process.execPath && args === JSON.stringify(process.execArgv) &&
    keys.length === Object.keys(process.env).length && keys.every((key) => env[key] === process.env[key])
}

/** @internal */
export const make = <E>(layer: Layer.Layer<TestLoader.Loader, E>) => {
  const key = {}
  const loader = Layer.effect(
    TestLoader.Loader,
    Effect.gen(function*() {
      const acquire = Effect.map(Layer.build(layer), Context.get(TestLoader.Loader))
      // Vite sets NODE_ENV if absent. Avoid a predictably stale fork.
      if (!plainNode() || !process.env.NODE_ENV) return yield* acquire

      // Give the pool one turn to fork before the host starts linking Vite.
      // The layer owns the build, so one file timing out cannot cancel it.
      const build = yield* Effect.forkScoped(Effect.andThen(
        Effect.promise<void>(() => new Promise((resolve) => setImmediate(resolve))),
        // A nested loader may defer configuration beyond Layer.build.
        // Join it once inside the shared fiber before checking the launch state.
        Effect.tap(acquire, (service) => service.ready ?? Effect.void)
      ))
      const ready = Fiber.join(build)
      const configured = (specifier: string) =>
        Effect.mapError(ready, (cause) => new TestLoader.LoadError({ specifier, cause }))
      return TestLoader.Loader.of({
        loadDuringSpawn: true,
        loadDuringSpawnKey: key,
        ready: Effect.asVoid(ready),
        load: (specifier, importer) =>
          Effect.flatMap(configured(specifier), (service) => service.load(specifier, importer)),
        prefetch: (entry, options) =>
          Effect.flatMap(
            configured(entry.url),
            (service) => service.prefetch?.(entry, options) ?? Effect.succeed(entry)
          )
      })
    })
  )

  // The pool keys reuse by service identity. Memoize the wrapper for the run.
  const workers = Layer.effect(
    TestRunner.Workers,
    Effect.map(TestRunner.Workers, (platform) =>
      TestRunner.Workers.of({
        capacity: platform.capacity,
        isolatedOutput: platform.isolatedOutput,
        get loadDuringSpawn() {
          return platform.loadDuringSpawn
        },
        loadDuringSpawnKey: key,
        spawn: Effect.fnUntraced(function*(service, snapshots, options) {
          const spawn = () => platform.spawn(service, snapshots, options)
          if (service.loadDuringSpawnKey !== key || !service.ready) return yield* spawn()

          const unchanged = launchState()
          const scope = yield* Scope.fork(yield* Effect.scope)
          const client = yield* Scope.provide(spawn(), scope)
          // The pool's parallel preparation reports the original configuration
          // failure. It cannot send Run until both branches have succeeded.
          const result = yield* Effect.exit(service.ready)
          if (Exit.isFailure(result) || unchanged()) return client
          yield* Scope.close(scope, Exit.void)
          return yield* spawn()
        })
      }))
  ).pipe(Layer.provide(WorkerEntry.layer()))
  return { loader, workers, isolate: false } as const
}
