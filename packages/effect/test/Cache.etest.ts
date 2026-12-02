import { assert } from "@effect/vitest"

import { Cache, Config, Context, Data, Duration, Effect, Exit, Fiber, Layer, LogLevel, Option, Schema } from "effect"

import { Test, TestClock, TestLogger } from "effect/testing"

class UserNotFound extends Data.TaggedError("UserNotFound")<{
  readonly id: number
}> {}

// The backend the cache looks users up in: an in-memory store that counts
// how often it was asked. Each test gets one of its own (`Test.provide`).
class Users extends Context.Service<Users, {
  readonly find: (id: number) => Effect.Effect<string, UserNotFound>
  readonly save: (id: number, name: string) => Effect.Effect<void>
  readonly lookups: Effect.Effect<number>
}>()("Users") {
  static readonly layer = Layer.sync(Users, () => {
    const store = new Map<number, string>()
    let lookups = 0
    return Users.of({
      find: (id) =>
        Effect.suspend(() => {
          lookups++
          const name = store.get(id)
          return name === undefined ? Effect.fail(new UserNotFound({ id })) : Effect.succeed(name)
        }),
      save: (id, name) => Effect.sync(() => void store.set(id, name)),
      lookups: Effect.sync(() => lookups)
    })
  })
}

const fixtures: ReadonlyMap<number, string> = new Map([[1, "ada"], [2, "grace"], [3, "linus"]])

const lookups = Users.use((users) => users.lookups)

const rename = (id: number, name: string) => Users.use((users) => users.save(id, name))

// Many keys: only when asked for
const notStressing = Effect.map(
  Effect.gen(function*() {
    return yield* Config.Boolean("CACHE_STRESS").pipe(Config.withDefault(false))
  }),
  (stress) => !stress
)

// A cache of users, looked up in `Users`
const makeCache = (options: {
  readonly capacity?: number
  readonly timeToLive?: Duration.Input
} = {}) =>
  Users.use((users) =>
    Cache.make({
      lookup: users.find,
      capacity: options.capacity ?? 100,
      timeToLive: options.timeToLive
    })
  )

export default Test.register(function*() {
  yield* Test.suite({
    label: "Cache",
    layer: Users.layer,
    tags: ["unit"],
    concurrency: "unbounded",
    timeout: "5 seconds"
  })(function*() {
    // every test starts with the fixtures in its store
    yield* Test.beforeEach(Effect.gen(function*() {
      const users = yield* Users
      for (const [id, name] of fixtures) yield* users.save(id, name)
    }))

    // what each test asked the backend, in its output
    yield* Test.afterEach(Effect.gen(function*() {
      yield* Effect.logDebug(`${yield* lookups} lookups`)
    }))

    // no test may log a warning or worse
    yield* Test.afterEach(Effect.gen(function*() {
      const entries = yield* TestLogger.entries
      const warning = entries.find((entry) => LogLevel.isGreaterThanOrEqualTo(entry.level as LogLevel.LogLevel, "Warn"))
      if (warning !== undefined) return yield* Effect.fail(`logged: ${warning.message}`)
    }))

    yield* Test.suite("get")(function*() {
      yield* Test.test("looks a key up once, then answers from the cache")(function*() {
        const cache = yield* makeCache()
        assert.strictEqual(yield* Cache.get(cache, 1), "ada")
        assert.strictEqual(yield* Cache.get(cache, 1), "ada")
        assert.strictEqual(yield* lookups, 1)
      })

      yield* Test.test("concurrent gets of a key share one lookup")(function*() {
        const cache = yield* makeCache()
        const names = yield* Effect.all(Array.from({ length: 5 }, () => Cache.get(cache, 2)), {
          concurrency: "unbounded"
        })
        assert.deepStrictEqual(names, Array.from({ length: 5 }, () => "grace"))
        assert.strictEqual(yield* lookups, 1)
      })

      yield* Test.test("caches a failure as it caches a value")(function*() {
        const cache = yield* makeCache()
        const first = yield* Effect.flip(Cache.get(cache, 404))
        const second = yield* Effect.flip(Cache.get(cache, 404))
        assert.deepStrictEqual(first, new UserNotFound({ id: 404 }))
        assert.strictEqual(second, first)
        assert.strictEqual(yield* lookups, 1)
      })

      yield* Test.test("a lookup interrupted by its only caller is not cached")(function*() {
        let calls = 0
        const cache = yield* Cache.make({
          capacity: 10,
          lookup: (id: number) => Effect.suspend(() => ++calls === 1 ? Effect.never : Effect.succeed(id))
        })
        const fiber = yield* Effect.forkChild(Cache.get(cache, 1))
        yield* Effect.yieldNow
        yield* Fiber.interrupt(fiber)
        assert.strictEqual(yield* Cache.get(cache, 1), 1)
        assert.strictEqual(calls, 2)
      })

      yield* Test.prop("answers what the lookup answers, for any key")({ id: Schema.Int }, function*({ id }) {
        const cache = yield* makeCache()
        const exit = yield* Effect.exit(Cache.get(cache, id))
        const expected = fixtures.get(id)
        return expected === undefined
          ? Exit.isFailure(exit)
          : Exit.isSuccess(exit) && exit.value === expected
      })
    })

    yield* Test.suite("reading and writing without a lookup")(function*() {
      yield* Test.test("getOption answers only what is cached, without looking it up")(function*() {
        const cache = yield* makeCache()
        assert.deepStrictEqual(yield* Cache.getOption(cache, 1), Option.none())
        yield* Cache.get(cache, 1)
        assert.deepStrictEqual(yield* Cache.getOption(cache, 1), Option.some("ada"))
        assert.strictEqual(yield* lookups, 1)
      })

      yield* Test.test("set caches a value the lookup is never asked for")(function*() {
        const cache = yield* makeCache()
        yield* Cache.set(cache, 7, "margaret")
        assert.strictEqual(yield* Cache.get(cache, 7), "margaret")
        assert.isTrue(yield* Cache.has(cache, 7))
        assert.strictEqual(yield* lookups, 0)
      })
    })

    yield* Test.suite("time to live")(function*() {
      yield* Test.test("looks a key up again once its value expires")(function*() {
        const cache = yield* makeCache({ timeToLive: "1 minute" })
        yield* Cache.get(cache, 1)
        yield* TestClock.adjust("59 seconds")
        yield* Cache.get(cache, 1)
        assert.strictEqual(yield* lookups, 1)
        yield* TestClock.adjust("1 second")
        yield* Cache.get(cache, 1)
        assert.strictEqual(yield* lookups, 2)
      })

      // users are kept for an hour, and a user that is not found is asked for again
      const timeToLive = (exit: Exit.Exit<string, UserNotFound>) => Exit.isSuccess(exit) ? "1 hour" : Duration.zero
      const examples = [
        { label: "a user is kept", id: 1, lookups: 1 },
        { label: "a missing user is looked up again", id: 404, lookups: 2 }
      ]

      for (const example of examples) {
        yield* Test.test(`a time to live per result: ${example.label}`)(function*() {
          const cache = yield* Users.use((users) => Cache.makeWith(users.find, { capacity: 100, timeToLive }))
          yield* Effect.exit(Cache.get(cache, example.id))
          yield* Effect.exit(Cache.get(cache, example.id))
          assert.strictEqual(yield* lookups, example.lookups)
        })
      }

      // on the live clock, so it can be late: retried before it fails
      yield* Test.test({ label: "expires in real time too", live: true, retries: 2 })(function*() {
        const cache = yield* makeCache({ timeToLive: "20 millis" })
        yield* Cache.get(cache, 1)
        yield* Effect.sleep("40 millis")
        yield* Cache.get(cache, 1)
        assert.strictEqual(yield* lookups, 2)
      })

      // the cache has no sliding expiration: a get does not extend the time to live
      yield* Test.test({ label: "a get extends the time to live", failing: true })(function*() {
        const cache = yield* makeCache({ timeToLive: "1 minute" })
        yield* Cache.get(cache, 1)
        yield* TestClock.adjust("50 seconds")
        yield* Cache.get(cache, 1)
        yield* TestClock.adjust("20 seconds")
        yield* Cache.get(cache, 1)
        assert.strictEqual(yield* lookups, 1)
      })
    })

    yield* Test.suite("capacity")(function*() {
      yield* Test.test("evicts the key used least recently")(function*() {
        const cache = yield* makeCache({ capacity: 2 })
        yield* Cache.get(cache, 1)
        yield* Cache.get(cache, 2)
        yield* Cache.get(cache, 1)
        yield* Cache.get(cache, 3)
        assert.deepStrictEqual([...yield* Cache.keys(cache)], [1, 3])
      })

      yield* Test.prop({ label: "never holds more keys than its capacity", runs: 50 })({
        capacity: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
        ids: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })))
      }, function*({ capacity, ids }) {
        const cache = yield* makeCache({ capacity })
        yield* Effect.forEach(ids, (id) => Cache.get(cache, id), { discard: true })
        return (yield* Cache.size(cache)) <= capacity
      })

      yield* Test.test({ label: "keeps the most recent keys under load", tags: ["slow"], ignore: notStressing })(
        function*() {
          const cache = yield* makeCache({ capacity: 2 })
          for (let round = 0; round < 1_000; round++) {
            yield* Effect.forEach([1, 2, 3], (id) => Cache.get(cache, id), { discard: true })
          }
          assert.deepStrictEqual([...yield* Cache.keys(cache)], [2, 3])
        }
      )
    })

    yield* Test.suite("invalidation and refresh")(function*() {
      yield* Test.test("invalidate drops a key, so the next get looks it up again")(function*() {
        const cache = yield* makeCache()
        yield* Cache.get(cache, 1)
        yield* Cache.invalidate(cache, 1)
        assert.isFalse(yield* Cache.has(cache, 1))
        yield* Cache.get(cache, 1)
        assert.strictEqual(yield* lookups, 2)
      })

      const conditional = [
        { label: "drops a key when its value matches", matches: true, cached: false },
        { label: "keeps a key when its value does not match", matches: false, cached: true }
      ]

      for (const example of conditional) {
        yield* Test.test(`invalidateWhen ${example.label}`)(function*() {
          const cache = yield* makeCache()
          yield* Cache.get(cache, 1)
          yield* Cache.invalidateWhen(cache, 1, (name) => example.matches === (name === "ada"))
          assert.strictEqual(yield* Cache.has(cache, 1), example.cached)
        })
      }

      yield* Test.test("invalidateAll empties the cache")(function*() {
        const cache = yield* makeCache()
        yield* Effect.forEach([1, 2, 3], (id) => Cache.get(cache, id))
        yield* Cache.invalidateAll(cache)
        assert.strictEqual(yield* Cache.size(cache), 0)
      })

      yield* Test.test("a cached value goes stale until refreshed")(function*() {
        const cache = yield* makeCache()
        yield* Cache.get(cache, 1)
        yield* rename(1, "augusta")
        assert.strictEqual(yield* Cache.get(cache, 1), "ada")
        assert.strictEqual(yield* Cache.refresh(cache, 1), "augusta")
        assert.strictEqual(yield* Cache.get(cache, 1), "augusta")
        assert.strictEqual(yield* lookups, 2)
      })
    })
  })
})
