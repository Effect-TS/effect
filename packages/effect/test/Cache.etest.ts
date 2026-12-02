import { assert } from "@effect/vitest"

import { Cache, Context, Data, Duration, Effect, Exit, Layer, Schema } from "effect"

import { Test, TestClock } from "effect/testing"

class UserNotFound extends Data.TaggedError("UserNotFound")<{
  readonly id: number
}> {}

// The backend the cache looks users up in. Each test gets one of its own,
// which counts how often it was asked.
class Users extends Context.Service<Users, {
  readonly find: (id: number) => Effect.Effect<string, UserNotFound>
  readonly lookups: Effect.Effect<number>
}>()("Users") {
  static readonly layer = Layer.sync(Users, () => {
    let lookups = 0
    return Users.of({
      find: (id) =>
        Effect.suspend(() => {
          lookups++
          return id < 0 ? Effect.fail(new UserNotFound({ id })) : Effect.succeed(`user ${id}`)
        }),
      lookups: Effect.sync(() => lookups)
    })
  })
}

const lookups = Users.use((users) => users.lookups)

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
  yield* Test.suite("Cache", function*() {
    yield* Test.suite("get", function*() {
      yield* Test.test("looks a key up once, then answers from the cache", function*() {
        const cache = yield* makeCache()
        assert.strictEqual(yield* Cache.get(cache, 1), "user 1")
        assert.strictEqual(yield* Cache.get(cache, 1), "user 1")
        assert.strictEqual(yield* lookups, 1)
      })

      yield* Test.test("concurrent gets of a key share one lookup", function*() {
        const cache = yield* makeCache()
        const names = yield* Effect.all(Array.from({ length: 5 }, () => Cache.get(cache, 7)), {
          concurrency: "unbounded"
        })
        assert.deepStrictEqual(names, Array.from({ length: 5 }, () => "user 7"))
        assert.strictEqual(yield* lookups, 1)
      })

      yield* Test.test("caches a failure as it caches a value", function*() {
        const cache = yield* makeCache()
        const first = yield* Effect.flip(Cache.get(cache, -1))
        const second = yield* Effect.flip(Cache.get(cache, -1))
        assert.deepStrictEqual(first, new UserNotFound({ id: -1 }))
        assert.strictEqual(second, first)
        assert.strictEqual(yield* lookups, 1)
      })

      yield* Test.prop("answers what the lookup answers, for any key", { id: Schema.Int }, function*({ id }) {
        const cache = yield* makeCache()
        const exit = yield* Effect.exit(Cache.get(cache, id))
        return id < 0 ? Exit.isFailure(exit) : Exit.isSuccess(exit) && exit.value === `user ${id}`
      })
    })

    yield* Test.suite("time to live", function*() {
      yield* Test.test("looks a key up again once its value expires", function*() {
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
        { label: "a missing user is looked up again", id: -1, lookups: 2 }
      ]

      for (const example of examples) {
        yield* Test.test(`a time to live per result: ${example.label}`, function*() {
          const cache = yield* Users.use((users) => Cache.makeWith(users.find, { capacity: 100, timeToLive }))
          yield* Effect.exit(Cache.get(cache, example.id))
          yield* Effect.exit(Cache.get(cache, example.id))
          assert.strictEqual(yield* lookups, example.lookups)
        })
      }
    })

    yield* Test.suite("capacity", function*() {
      yield* Test.test("evicts the key used least recently", function*() {
        const cache = yield* makeCache({ capacity: 2 })
        yield* Cache.get(cache, 1)
        yield* Cache.get(cache, 2)
        yield* Cache.get(cache, 1)
        yield* Cache.get(cache, 3)
        assert.deepStrictEqual([...yield* Cache.keys(cache)], [1, 3])
      })
    })

    yield* Test.suite("invalidation", function*() {
      yield* Test.test("invalidate drops a key, so the next get looks it up again", function*() {
        const cache = yield* makeCache()
        yield* Cache.get(cache, 1)
        yield* Cache.invalidate(cache, 1)
        assert.isFalse(yield* Cache.has(cache, 1))
        yield* Cache.get(cache, 1)
        assert.strictEqual(yield* lookups, 2)
      })

      yield* Test.test("invalidateAll empties the cache", function*() {
        const cache = yield* makeCache()
        yield* Effect.forEach([1, 2, 3], (id) => Cache.get(cache, id))
        yield* Cache.invalidateAll(cache)
        assert.strictEqual(yield* Cache.size(cache), 0)
      })
    })
  }).pipe(Test.provide(Users.layer), Test.concurrent(), Test.timeout("5 seconds"))
})
