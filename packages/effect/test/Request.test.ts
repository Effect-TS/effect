import { describe, it } from "@effect/vitest"
import { Array, Context, Data, Deferred, Equal, Fiber, Hash, Schema } from "effect"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { flow, pipe } from "effect/Function"
import { Persistable, Persistence } from "effect/persistence"
import * as Request from "effect/Request"
import * as Resolver from "effect/RequestResolver"
import { Assert, TestClock } from "effect/testing"
import { collectGarbage } from "./utils/gc.ts"
import { withIgnoredProperties } from "./utils/structFields.ts"

class Counter extends Context.Service<Counter, { count: number }>()("Counter") {}
class Requests extends Context.Service<Requests, { count: number }>()("Requests") {}
class Interrupts extends Context.Reference("Interrupts", {
  defaultValue: () => ({ interrupts: 0 })
}) {}
class RequestService extends Context.Reference("RequestService", {
  defaultValue: () => ({ value: "default" })
}) {}
const delay = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.andThen(
    Effect.promise(() => new Promise((r) => setTimeout(() => r(0), 0))),
    self
  )

const userIds: ReadonlyArray<number> = Array.range(1, 26)

const userNames: ReadonlyMap<number, string> = new Map(
  Array.zipWith(
    userIds,
    Array.map(Array.range(97, 122), (a) => String.fromCharCode(a)),
    (a, b) => [a, b] as const
  )
)

type UserRequest = GetAllIds | GetNameById

interface GetAllIds extends Request.Request<ReadonlyArray<number>> {
  readonly _tag: "GetAllIds"
}
const GetAllIds = Request.tagged<GetAllIds>("GetAllIds")

interface GetRequestService extends Request.Request<string> {
  readonly _tag: "GetRequestService"
}
const GetRequestService = Request.tagged<GetRequestService>("GetRequestService")

class GetNameById extends Request.TaggedClass("GetNameById")<
  {
    readonly id: number
  },
  string,
  string
> {}

const makeUserResolver = Effect.gen(function*() {
  const counter = yield* Counter
  const requests_ = yield* Requests

  const resolver = Resolver.make<UserRequest>(Effect.fnUntraced(function*(entries) {
    counter.count++
    requests_.count += entries.length
    for (const entry of entries) {
      yield* delay(processRequest(entry))
    }
  })).pipe(Resolver.batchN(15))

  const getIds = Effect.request(GetAllIds(), resolver)
  const getNameById = (id: number) => Effect.request(new GetNameById({ id }), resolver)
  const getNameByIdPiped = (id: number) => pipe(new GetNameById({ id }), Effect.request(resolver))
  const getNames = getIds.pipe(
    Effect.flatMap(Effect.forEach(getNameById, { concurrency: "unbounded" })),
    Effect.onInterrupt(() =>
      Effect.tap(Interrupts, (i) => {
        i.interrupts++
        return Effect.void
      })
    )
  )

  return { getNames, getIds, getNameById, getNameByIdPiped } as const
})

const makeUserResolverTagged = Effect.gen(function*() {
  const counter = yield* Counter
  const requests = yield* Requests

  const resolver = Resolver.fromEffectTagged<UserRequest>()({
    GetAllIds: Effect.fnUntraced(function*(reqs) {
      counter.count++
      requests.count += reqs.length
      return reqs.map(() => userIds)
    }),
    GetNameById: Effect.fnUntraced(function*(reqs) {
      counter.count++
      requests.count += reqs.length

      const names: Array<string> = []
      for (let i = 0; i < reqs.length; i++) {
        const req = reqs[i]
        if (!userNames.has(req.request.id)) return yield* Effect.fail("Not Found")
        names.push(userNames.get(req.request.id)!)
      }
      return names
    })
  }).pipe(Resolver.batchN(15))

  const getIds = Effect.request(GetAllIds(), resolver)
  const getNameById = (id: number) => Effect.request(new GetNameById({ id }), resolver)
  const allNames = getIds.pipe(
    Effect.flatMap(Effect.forEach(getNameById, { concurrency: "unbounded" }))
  )

  return { allNames, getIds, getNameById } as const
})

const processRequest = (entry: Request.Entry<UserRequest>): Effect.Effect<void> => {
  switch (entry.request._tag) {
    case "GetAllIds": {
      return Request.complete(entry, Exit.succeed(userIds))
    }
    case "GetNameById": {
      if (userNames.has(entry.request.id)) {
        const userName = userNames.get(entry.request.id)!
        return Request.complete(entry, Exit.succeed(userName))
      }
      return Request.completeEffect(entry, Exit.fail("Not Found"))
    }
  }
}

const provideEnv = flow(
  Effect.provideServiceEffect(Counter, Effect.sync(() => ({ count: 0 }))),
  Effect.provideServiceEffect(Requests, Effect.sync(() => ({ count: 0 })))
)

describe("Request", { concurrent: false }, () => {
  it("preserves __proto__ as an own constructor property", () => {
    interface ProtoRequest extends Request.Request<void> {
      readonly "__proto__": { readonly polluted: boolean }
    }
    const make = Request.of<ProtoRequest>()
    const value = { polluted: true }
    const request = make({ ["__proto__"]: value })

    Assert.isTrue(Request.isRequest(request))
    Assert.isTrue(Object.hasOwn(request, "__proto__"))
    Assert.strictEquals(request["__proto__"], value)
  })

  it("copies enumerable symbol properties in Class", () => {
    const key = Symbol()
    class SymbolRequest extends Request.Class<{ readonly [key]: string }, void> {}

    Assert.strictEquals(new SymbolRequest({ [key]: "value" })[key], "value")
  })

  it("equality and hashing use only enumerable own string and symbol fields", () => {
    const key = Symbol("key")
    class Lookup extends Request.Class<{ readonly id: number; readonly [key]: number }, string> {}
    const first = withIgnoredProperties(new Lookup({ id: 1, [key]: 2 }))
    const same = new Lookup({ id: 1, [key]: 2 })
    const different = new Lookup({ id: 1, [key]: 3 })

    Assert.isTrue(Equal.equals(first, same))
    Assert.strictEquals(Hash.hash(first), Hash.hash(same))
    Assert.isFalse(Equal.equals(first, different))
    Assert.notStrictEquals(Hash.hash(first), Hash.hash(different))
  })

  it("compares StructuralProto values when hashes collide", () => {
    class Req extends Request.Class<{ id: string; account: string }, string> {}

    const a = new Req({ id: "id-8", account: "acct-1975" })
    const b = new Req({ id: "id-18", account: "acct-433" })

    Assert.strictEquals(Hash.hash(a), Hash.hash(b))
    Assert.isFalse(Equal.equals(a, b))
  })

  it("compares StructuralProto values regardless of key order", () => {
    const make = Request.of<Request.Request<void> & { readonly a: number; readonly b: number }>()
    const a = make({ a: 1, b: 2 })
    const b = make({ b: 2, a: 1 })

    Assert.strictEquals(Hash.hash(a), Hash.hash(b))
    Assert.isTrue(Equal.equals(a, b))
  })

  it.effect(
    "requests are executed correctly",
    Effect.fnUntraced(function*() {
      const { getNames } = yield* makeUserResolver
      const names = yield* getNames
      const counter = yield* Counter
      const requests = yield* Requests
      Assert.strictEquals(counter.count, 3)
      Assert.strictEquals(requests.count, userIds.length + 1)
      Assert.equals(names, userIds.map((id) => userNames.get(id)))
    }, provideEnv)
  )

  it.effect(
    "requests with dual syntax are executed correctly",
    Effect.fnUntraced(function*() {
      const names = yield* (yield* makeUserResolver).getNames
      const counter = yield* Counter
      const requests = yield* Requests
      Assert.strictEquals(counter.count, 3)
      Assert.strictEquals(requests.count, userIds.length + 1)
      Assert.equals(names, userIds.map((id) => userNames.get(id)))
    }, provideEnv)
  )

  it.effect(
    "requests are executed correctly with fromEffectTagged",
    Effect.fnUntraced(function*() {
      const { allNames } = yield* makeUserResolverTagged
      const names = yield* allNames
      const count = yield* Counter
      Assert.equals(count.count, 3)
      Assert.greaterThan(names.length, 2)
      Assert.equals(names, userIds.map((id) => userNames.get(id)))
    }, provideEnv)
  )

  it.effect("fromEffectTagged preserves typed errors", () =>
    Effect.gen(function*() {
      const resolver = Resolver.fromEffectTagged<GetNameById>()({
        GetNameById: () => Effect.fail("missing")
      })
      const error = yield* Effect.flip(Effect.request(new GetNameById({ id: 1 }), resolver))

      Assert.strictEquals(error, "missing")
    }))

  it.effect("fromEffectTagged preserves defects", () =>
    Effect.gen(function*() {
      const defect = new Error("boom")
      const resolver = Resolver.fromEffectTagged<GetNameById>()({
        GetNameById: () => Effect.die(defect)
      })
      const exit = yield* Effect.exit(Effect.request(new GetNameById({ id: 1 }), resolver))

      Assert.isExitFailure(exit)
      if (Exit.isFailure(exit)) {
        Assert.strictEquals(exit.cause.reasons.length, 1)
        const reason = exit.cause.reasons[0]
        Assert.isTrue(Cause.isDieReason(reason))
        if (Cause.isDieReason(reason)) {
          Assert.strictEquals(reason.defect, defect)
        }
      }
    }))

  it.effect("fromEffectTagged preserves interrupts", () =>
    Effect.gen(function*() {
      const resolver = Resolver.fromEffectTagged<GetNameById>()({
        GetNameById: () => Effect.interrupt
      })
      const exit = yield* Effect.exit(Effect.request(new GetNameById({ id: 1 }), resolver))

      Assert.isTrue(Exit.hasInterrupts(exit))
    }))

  it.effect.each([
    { name: "array", make: (values: Array<string>) => values },
    { name: "array iterator", make: (values: Array<string>) => values.values() },
    {
      name: "generator",
      make: (values: Array<string>) =>
        (function*() {
          yield* values
        })()
    }
  ])("fromEffectTagged resolves requests from $name results", ({ make }) =>
    Effect.gen(function*() {
      const resolver = Resolver.fromEffectTagged<GetNameById>()({
        GetNameById: (requests) => Effect.succeed(make(requests.map(({ request }) => String(request.id))))
      })
      const names = yield* Effect.forEach(
        [1, 2, 3],
        (id) => Effect.request(new GetNameById({ id }), resolver),
        { concurrency: "unbounded" }
      )

      Assert.equals(names, ["1", "2", "3"])
    }))

  it.effect(
    "requests don't break interruption",
    Effect.fnUntraced(
      function*() {
        const { getNames } = yield* makeUserResolver
        const fiber = yield* Effect.forkChild(getNames)
        yield* Effect.yieldNow
        yield* Fiber.interrupt(fiber)
        const exit = yield* Fiber.await(fiber)
        Assert.equals(exit._tag, "Failure")
        if (exit._tag === "Failure") {
          Assert.isTrue(Cause.hasInterruptsOnly(exit.cause))
        }
        Assert.equals(yield* Counter, { count: 0 })
        Assert.equals(yield* Interrupts, { interrupts: 1 })
      },
      provideEnv,
      Effect.provideService(Interrupts, { interrupts: 0 })
    )
  )

  it.effect(
    "requests work with uninterruptible",
    Effect.fnUntraced(
      function*() {
        const { getNames } = yield* makeUserResolver
        const fiber = yield* Effect.forkChild(Effect.uninterruptible(getNames))
        yield* Effect.yieldNow
        yield* Fiber.interrupt(fiber)
        const exit = yield* Fiber.await(fiber)
        Assert.equals(exit._tag, "Failure")
        if (exit._tag === "Failure") {
          Assert.isTrue(Cause.hasInterruptsOnly(exit.cause))
        }
        Assert.equals(yield* Counter, { count: 3 })
        Assert.equals(yield* Interrupts, { interrupts: 0 })
      },
      provideEnv,
      Effect.provideService(Interrupts, { interrupts: 0 })
    )
  )

  it.effect(
    "grouped requests can be interrupted before execution",
    Effect.fnUntraced(function*() {
      let resolverExecuted = false

      const resolver = Resolver.make<GetNameById>(Effect.fnUntraced(function*(entries) {
        resolverExecuted = true
        for (const entry of entries) {
          entry.completeUnsafe(Exit.succeed(userNames.get(entry.request.id)!))
        }
      })).pipe(
        Resolver.grouped(({ request }) => request.id),
        Resolver.setDelayEffect(Effect.never)
      )

      const fiber = yield* Effect.forkChild(Effect.request(new GetNameById({ id: userIds[0] }), resolver))
      yield* Effect.yieldNow
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)

      Assert.strictEquals(exit._tag, "Failure")
      if (exit._tag === "Failure") {
        Assert.isTrue(Cause.hasInterruptsOnly(exit.cause))
      }
      Assert.strictEquals(resolverExecuted, false)
    })
  )

  for (const cached of [false, true]) {
    it.effect(`repro: cancelling a pending batch does not poison ${cached ? "cached" : "uncached"} requests`, () =>
      Effect.gen(function*() {
        const gate = yield* Deferred.make<void>()
        const base = Resolver.make<GetNameById>((entries) =>
          Effect.sync(() => {
            for (const entry of entries) entry.completeUnsafe(Exit.succeed("Alice"))
          })
        ).pipe(Resolver.setDelayEffect(Deferred.await(gate)))
        const resolver = cached ? yield* Resolver.withCache(base, { capacity: 10 }) : base
        const request = new GetNameById({ id: 1 })

        const first = yield* Effect.request(request, resolver).pipe(Effect.forkChild({ startImmediately: true }))
        yield* Fiber.interrupt(first)
        const next = yield* Effect.request(request, resolver).pipe(Effect.forkChild({ startImmediately: true }))

        // Allow execution only after cancelling the first batch and retrying.
        yield* Deferred.succeed(gate, undefined)
        yield* Effect.yieldNow
        const exit = next.pollUnsafe()
        yield* Fiber.interrupt(next)

        Assert.equals(exit, Exit.succeed("Alice"))
      }))
  }

  it.effect("withCache removes cancelled entries from a surviving batch", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      const batches: Array<Array<number>> = []
      const resolver = yield* Resolver.make<GetNameById>((entries) =>
        Effect.sync(() => {
          batches.push(entries.map((entry) => entry.request.id))
          for (const entry of entries) entry.completeUnsafe(Exit.succeed(String(entry.request.id)))
        })
      ).pipe(
        Resolver.setDelayEffect(Effect.andThen(Effect.yieldNow, Deferred.await(gate))),
        Resolver.withCache({ capacity: 10 })
      )
      const first = yield* Effect.request(new GetNameById({ id: 1 }), resolver).pipe(
        Effect.forkChild({ startImmediately: true })
      )
      const other = yield* Effect.request(new GetNameById({ id: 2 }), resolver).pipe(
        Effect.forkChild({ startImmediately: true })
      )
      yield* Fiber.interrupt(first)
      yield* Deferred.succeed(gate, undefined)
      yield* Effect.yieldNow
      Assert.exitSuccess(other.pollUnsafe(), "2")
      Assert.equals(batches, [[2]])

      const retry = yield* Effect.request(new GetNameById({ id: 1 }), resolver).pipe(
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.yieldNow
      Assert.exitSuccess(retry.pollUnsafe(), "1")
      Assert.equals(batches, [[2], [1]])
    }))

  for (const cancelFirst of [false, true]) {
    it.effect(`withCache preserves coalesced requests when the ${cancelFirst ? "first" : "second"} caller cancels`, () =>
      Effect.gen(function*() {
        const gate = yield* Deferred.make<void>()
        const batches: Array<number> = []
        const resolver = yield* Resolver.make<GetNameById>((entries) =>
          Effect.sync(() => {
            batches.push(entries.length)
            for (const entry of entries) entry.completeUnsafe(Exit.succeed("Alice"))
          })
        ).pipe(Resolver.setDelayEffect(Deferred.await(gate)), Resolver.withCache({ capacity: 10 }))
        const first = yield* Effect.request(new GetNameById({ id: 1 }), resolver).pipe(
          Effect.forkChild({ startImmediately: true })
        )
        const second = yield* Effect.request(new GetNameById({ id: 1 }), resolver).pipe(
          Effect.forkChild({ startImmediately: true })
        )
        const cancelled = cancelFirst ? first : second
        const remaining = cancelFirst ? second : first
        yield* Fiber.interrupt(cancelled)
        Assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(cancelled)))
        Assert.equals(batches, [])
        yield* Deferred.succeed(gate, undefined)
        yield* Effect.yieldNow

        Assert.exitSuccess(remaining.pollUnsafe(), "Alice")
        Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 1 }), resolver), "Alice")
        Assert.equals(batches, [1])
      }))
  }

  it.effect("withCache completes many coalesced requests for one cache entry", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      const batches: Array<number> = []
      const resolver = yield* Resolver.make<GetNameById>((entries) =>
        Effect.sync(() => {
          batches.push(entries.length)
          for (const entry of entries) entry.completeUnsafe(Exit.succeed("Alice"))
        })
      ).pipe(Resolver.setDelayEffect(Deferred.await(gate)), Resolver.withCache({ capacity: 1 }))
      const fibers = yield* Effect.forEach(
        Array.range(1, 20_000),
        () => Effect.request(new GetNameById({ id: 1 }), resolver).pipe(Effect.forkChild({ startImmediately: true }))
      )
      yield* Deferred.succeed(gate, undefined)
      yield* Effect.yieldNow

      Assert.equals(batches, [1])
      for (const fiber of fibers) {
        Assert.exitSuccess(fiber.pollUnsafe(), "Alice")
      }
    }))

  it.effect("withCache still caches completed failures", () =>
    Effect.gen(function*() {
      let calls = 0
      const resolver = yield* Resolver.make<GetNameById>((entries) =>
        Effect.sync(() => {
          calls++
          for (const entry of entries) entry.completeUnsafe(Exit.fail("Not Found"))
        })
      ).pipe(Resolver.withCache({ capacity: 10 }))

      for (let i = 0; i < 2; i++) {
        Assert.equals(
          yield* Effect.exit(Effect.request(new GetNameById({ id: 1 }), resolver)),
          Exit.fail("Not Found")
        )
      }
      Assert.strictEquals(calls, 1)
    }))

  it.effect("withCache keeps the wrapped resolver's preCheck", () =>
    Effect.gen(function*() {
      let prechecked = "Alice"
      const batched: Array<number> = []
      const resolver = yield* Resolver.makeWith<GetNameById>({
        batchKey: () => "batch",
        delay: Effect.yieldNow,
        collectWhile: () => true,
        preCheck(entry) {
          if (entry.request.id !== 1) return true
          entry.completeUnsafe(Exit.succeed(prechecked))
          return false
        },
        runAll: (entries) =>
          Effect.sync(() => {
            for (const entry of entries) {
              batched.push(entry.request.id)
              entry.completeUnsafe(Exit.succeed("Bob"))
            }
          })
      }).pipe(Resolver.withCache({ capacity: 10 }))

      Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 1 }), resolver), "Alice")
      prechecked = "Carol"
      Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 1 }), resolver), "Carol")
      Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 2 }), resolver), "Bob")
      Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 2 }), resolver), "Bob")
      Assert.equals(batched, [2])
    }))

  it.effect("withCache delegates pending and completed requests to the inner cache", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      let calls = 0
      const inner = yield* Resolver.make<GetNameById>((entries) =>
        Effect.sync(() => {
          calls++
          for (const entry of entries) entry.completeUnsafe(Exit.succeed("Alice"))
        })
      ).pipe(Resolver.setDelayEffect(Deferred.await(gate)), Resolver.withCache({ capacity: 10 }))
      const outer = yield* Resolver.withCache(inner, { capacity: 10 })
      const request = new GetNameById({ id: 1 })
      const first = yield* Effect.request(request, inner).pipe(Effect.forkChild({ startImmediately: true }))
      const second = yield* Effect.request(request, outer).pipe(Effect.forkChild({ startImmediately: true }))

      yield* Deferred.succeed(gate, undefined)
      Assert.strictEquals(yield* Fiber.join(first), "Alice")
      Assert.strictEquals(yield* Fiber.join(second), "Alice")
      Assert.strictEquals(yield* Effect.request(request, outer), "Alice")
      Assert.strictEquals(calls, 1)
    }))

  it.effect("withCache does not cache interrupted resolver results", () =>
    Effect.gen(function*() {
      let calls = 0
      const resolver = yield* Resolver.make<GetNameById>((entries) =>
        Effect.sync(() => {
          calls++
          for (const entry of entries) {
            entry.completeUnsafe(calls === 1 ? Exit.interrupt() : Exit.succeed("Alice"))
          }
        })
      ).pipe(Resolver.withCache({ capacity: 10 }))

      Assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(Effect.request(new GetNameById({ id: 1 }), resolver))))
      Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 1 }), resolver), "Alice")
      Assert.strictEquals(calls, 2)
    }))

  it.effect("withCache cancellation does not evict a replacement entry", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      const batches: Array<Array<number>> = []
      let delays = 0
      const resolver = yield* Resolver.make<GetNameById>((entries) =>
        Effect.sync(() => {
          batches.push(entries.map((entry) => entry.request.id))
          for (const entry of entries) entry.completeUnsafe(Exit.succeed("Alice"))
        })
      ).pipe(
        Resolver.grouped(({ request }) => request.id),
        Resolver.setDelayEffect(Effect.suspend(() => ++delays === 1 ? Deferred.await(gate) : Effect.yieldNow)),
        Resolver.withCache({ capacity: 1 })
      )
      const first = yield* Effect.request(new GetNameById({ id: 1 }), resolver).pipe(
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.yieldNow
      // Completing another group evicts the first entry while its batch is still pending.
      yield* Effect.request(new GetNameById({ id: 2 }), resolver)
      yield* Effect.yieldNow
      const replacement = yield* Effect.request(new GetNameById({ id: 1 }), resolver).pipe(
        Effect.forkChild({ startImmediately: true })
      )
      yield* Fiber.interrupt(first)
      const coalesced = yield* Effect.request(new GetNameById({ id: 1 }), resolver).pipe(
        Effect.forkChild({ startImmediately: true })
      )
      yield* Deferred.succeed(gate, undefined)
      yield* Effect.yieldNow

      Assert.exitSuccess(replacement.pollUnsafe(), "Alice")
      Assert.exitSuccess(coalesced.pollUnsafe(), "Alice")
      Assert.equals(batches, [[2], [1]])
    }))

  it.effect("withCache allows an equal retry from the cancelled delay's finalizer", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      const context = yield* Effect.context<never>()
      const results: Array<Request.Result<GetNameById>> = []
      const batches: Array<number> = []
      let cancelledCallbacks = 0
      let finalizers = 0
      const resolver = yield* Resolver.make<GetNameById>((entries) =>
        Effect.sync(() => {
          batches.push(entries.length)
          for (const entry of entries) entry.completeUnsafe(Exit.succeed("Alice"))
        })
      ).pipe(
        Resolver.setDelayEffect(
          Deferred.await(gate).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                finalizers++
                Effect.requestUnsafe(new GetNameById({ id: 1 }), {
                  resolver,
                  context,
                  onExit: (exit) => results.push(exit)
                })
              })
            )
          )
        ),
        Resolver.withCache({ capacity: 10 })
      )
      const cancel = Effect.requestUnsafe(new GetNameById({ id: 1 }), {
        resolver,
        context,
        onExit: () => cancelledCallbacks++
      })
      cancel()
      Assert.strictEquals(finalizers, 1)
      Assert.equals(results, [])
      cancel()
      yield* Deferred.succeed(gate, undefined)
      yield* Effect.yieldNow

      Assert.strictEquals(cancelledCallbacks, 0)
      Assert.strictEquals(finalizers, 1)
      Assert.equals(results, [Exit.succeed("Alice")])
      Assert.equals(batches, [1])
    }))

  it.effect("withCache preserves the race winner when the losing resolver is interrupted", () =>
    Effect.gen(function*() {
      const finished = yield* Deferred.make<void>()
      let calls = 0
      let interruptions = 0
      const fast = Resolver.fromEffect<GetNameById>(() =>
        Effect.andThen(
          Effect.yieldNow,
          Effect.sync(() => {
            calls++
            return "Alice"
          })
        )
      )
      const slow = Resolver.fromEffect<GetNameById>(() =>
        Effect.never.pipe(Effect.onInterrupt(() =>
          Effect.sync(() => {
            interruptions++
          })
        ))
      )
      const resolver = yield* Resolver.race(fast, slow).pipe(
        Resolver.around(() => Effect.void, () => Deferred.succeed(finished, undefined)),
        Resolver.withCache({ capacity: 10 })
      )

      Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 1 }), resolver), "Alice")
      // Wait for the losing resolver's interruption before reading the cache again.
      yield* Deferred.await(finished)
      Assert.strictEquals(interruptions, 1)
      Assert.equals(
        yield* Effect.exit(Effect.request(new GetNameById({ id: 1 }), resolver)),
        Exit.succeed("Alice")
      )
      Assert.strictEquals(calls, 1)
    }))

  it.effect("withCache accepts refreshed results from stale-while-revalidate", () =>
    Effect.gen(function*() {
      class GetName extends Persistable.Class()("GetName", {
        primaryKey: () => "name",
        success: Schema.String
      }) {}
      const store = yield* (yield* Persistence.Persistence).make({ storeId: "names" })
      yield* store.set(new GetName(), Exit.succeed("Alice"))
      const finished = yield* Deferred.make<void>()
      let calls = 0
      const persisted = yield* Resolver.fromFunction<GetName>(() => {
        calls++
        return "Bob"
      }).pipe(Resolver.persisted({ storeId: "names", staleWhileRevalidate: () => true }))
      const resolver = yield* persisted.pipe(
        Resolver.around(() => Effect.void, () => Deferred.succeed(finished, undefined)),
        Resolver.withCache({ capacity: 10 })
      )

      Assert.strictEquals(yield* Effect.request(new GetName(), resolver), "Alice")
      yield* Deferred.await(finished)
      Assert.strictEquals(yield* Effect.request(new GetName(), resolver), "Bob")
      Assert.strictEquals(calls, 1)
    }).pipe(Effect.provide(Persistence.layerMemory)))

  for (const refresh of ["per-entry failure", "whole-batch failure", "no completions"] as const) {
    it.effect(`persisted stale-while-revalidate persists only refresh results: ${refresh}`, () =>
      Effect.gen(function*() {
        class GetValue extends Persistable.Class()("StaleValue", {
          primaryKey: () => "value",
          success: Schema.String,
          error: Persistence.PersistenceError
        }) {}
        const request = new GetValue()
        const error = new Persistence.PersistenceError({ message: "backend failed" })
        const options = { storeId: "stale-refresh", timeToLive: () => "1 second" as const }
        const store = yield* (yield* Persistence.Persistence).make(options)
        yield* store.set(request, Exit.succeed("Alice"))
        const finished = yield* Deferred.make<void>()
        const resolver = yield* Resolver.make<GetValue>((entries) => {
          switch (refresh) {
            case "whole-batch failure":
              return Effect.fail(error)
            case "per-entry failure":
              return Effect.sync(() => {
                for (const entry of entries) entry.completeUnsafe(Exit.fail(error))
              })
            case "no completions":
              return Effect.void
          }
        }).pipe(Resolver.persisted({ ...options, staleWhileRevalidate: () => true }))
        const persisted = resolver.pipe(
          Resolver.around(() => Effect.void, () => Deferred.succeed(finished, undefined))
        )

        yield* TestClock.adjust("500 millis")
        Assert.strictEquals(yield* Effect.request(request, persisted), "Alice")
        yield* Deferred.await(finished)
        // Past the original expiry, but within the TTL of any refreshed result.
        yield* TestClock.adjust("600 millis")
        Assert.equals(yield* store.get(request), refresh === "no completions" ? undefined : Exit.fail(error))
      }).pipe(Effect.provide(Persistence.layerMemory)))
  }

  it.effect("persisted propagates failures to unfinished requests", () =>
    Effect.gen(function*() {
      class GetValue extends Persistable.Class<{ payload: { id: number } }>()("GetValue", {
        primaryKey: ({ id }) => String(id),
        success: Schema.String,
        error: Persistence.PersistenceError
      }) {}
      const request = new GetValue({ id: 1 })
      const error = new Persistence.PersistenceError({ message: "backend failed" })
      const resolver = Resolver.make<GetValue>((entries) => {
        entries[0].completeUnsafe(Exit.succeed("first"))
        return Effect.fail(error)
      })
      const persisted = yield* Resolver.persisted(resolver, { storeId: "resolver-failure" })

      Assert.equals(
        yield* Effect.forEach(
          [request, request, new GetValue({ id: 2 })],
          (request) => Effect.exit(Effect.request(request, persisted)),
          { concurrency: "unbounded" }
        ),
        [Exit.succeed("first"), Exit.fail(error), Exit.fail(error)]
      )
    }).pipe(Effect.provide(Persistence.layerMemory)))

  it.effect("persisted stores synchronous resolver failures", () =>
    Effect.gen(function*() {
      class GetValue extends Persistable.Class()("ThrowingValue", {
        primaryKey: () => "value",
        success: Schema.String
      }) {}
      let calls = 0
      const resolver = Resolver.make<GetValue>(() => {
        calls++
        throw "backend defect"
      })
      const persisted = yield* Resolver.persisted(resolver, { storeId: "resolver-throw" })
      const request = new GetValue()

      Assert.equals(yield* Effect.exit(Effect.request(request, persisted)), Exit.die("backend defect"))
      Assert.equals(yield* Effect.exit(Effect.request(request, persisted)), Exit.die("backend defect"))
      Assert.strictEquals(calls, 1)
    }).pipe(Effect.provide(Persistence.layerMemory)))

  it.effect(
    "batching preserves individual & identical requests",
    Effect.fnUntraced(function*() {
      const { getNameById } = yield* makeUserResolver
      yield* Effect.all([getNameById(userIds[0]), getNameById(userIds[0])], {
        concurrency: "unbounded",
        discard: true
      })
      const requests = yield* Requests
      const invocations = yield* Counter
      Assert.equals(requests.count, 2)
      Assert.equals(invocations.count, 1)
    }, provideEnv)
  )

  it.effect(
    "grouped requests + batchN",
    Effect.fnUntraced(function*() {
      let count = 0
      let requestsCount = 0

      class Key extends Data.Class<{ id: number }> {}

      const resolver = Resolver.make<GetNameById>(Effect.fnUntraced(function*(entries) {
        count++
        requestsCount += entries.length
        for (const entry of entries) {
          entry.completeUnsafe(Exit.succeed(userNames.get(entry.request.id)!))
        }
      })).pipe(
        Resolver.batchN(5),
        Resolver.grouped(({ request }) => new Key({ id: request.id % 2 }))
      )

      yield* Effect.forEach(userIds, (id) => Effect.request(new GetNameById({ id }), resolver), {
        concurrency: "unbounded"
      })

      Assert.equals(count, 6)
      Assert.equals(requestsCount, 26)
    })
  )

  it.effect("batchN normalizes the maximum batch size", () =>
    Effect.gen(function*() {
      const sizes = yield* Effect.forEach([Number.NaN, -1, 0, 0.5, 1.9, 2.9], (n) =>
        Effect.gen(function*() {
          const batchSizes: Array<number> = []
          const resolver = Resolver.make<GetNameById>((entries) =>
            Effect.sync(() => {
              batchSizes.push(entries.length)
              for (const entry of entries) {
                entry.completeUnsafe(Exit.succeed(String(entry.request.id)))
              }
            })
          ).pipe(Resolver.batchN(n))

          yield* Effect.forEach([1, 2, 3], (id) => Effect.request(new GetNameById({ id }), resolver), {
            concurrency: "unbounded"
          })
          return batchSizes
        }))

      Assert.equals(sizes, [
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1],
        [2, 1]
      ])
    }))

  it.effect(
    "batch fibers use request services for runAll",
    Effect.fnUntraced(function*() {
      const resolver = Resolver.make<GetRequestService>(Effect.fnUntraced(function*(entries) {
        const value = (yield* RequestService).value
        for (const entry of entries) {
          entry.completeUnsafe(Exit.succeed(value))
        }
      })).pipe(Resolver.batchN(1))

      const value = yield* Effect.request(GetRequestService(), resolver).pipe(
        Effect.provideService(RequestService, { value: "provided" })
      )

      Assert.strictEquals(value, "provided")
    })
  )

  it.effect(
    "batch fibers use request services for delay effects",
    Effect.fnUntraced(function*() {
      let delayServiceValue = ""

      const resolver = Resolver.make<GetRequestService>((entries) =>
        Effect.sync(() => {
          for (const entry of entries) {
            entry.completeUnsafe(Exit.succeed("ok"))
          }
        })
      ).pipe(
        Resolver.setDelayEffect(
          Effect.andThen(
            Effect.yieldNow,
            Effect.gen(function*() {
              delayServiceValue = (yield* RequestService).value
            })
          )
        )
      )

      yield* Effect.request(GetRequestService(), resolver).pipe(
        Effect.provideService(RequestService, { value: "provided" })
      )

      Assert.strictEquals(delayServiceValue, "provided")
    })
  )

  it.effect("setDelay(0) registers the request before running the batch", () =>
    Effect.gen(function*() {
      const batches: Array<Array<number>> = []
      const resolver = Resolver.makeGrouped<GetNameById, string>({
        key: () => "all",
        resolver: (entries) =>
          Effect.sync(() => {
            batches.push(entries.map(({ request }) => request.id))
            for (const entry of entries) entry.completeUnsafe(Exit.succeed(String(entry.request.id)))
          })
      }).pipe(Resolver.setDelay(0), Resolver.batchN(2))

      yield* Effect.promise(() => Promise.resolve())
      Assert.strictEquals(yield* Effect.request(new GetNameById({ id: 1 }), resolver), "1")
      Assert.equals(batches, [[1]])
    }))

  // Bun does not expose `gc` through V8 flags.
  it.effect.skipIf(process.versions.bun !== undefined)(
    "batches do not retain completed requests",
    () =>
      Effect.gen(function*() {
        let reference!: WeakRef<GetNameById>
        yield* Effect.request(
          new GetNameById({ id: 0 }),
          Resolver.make<GetNameById>((entries) =>
            Effect.sync(() => {
              reference = new WeakRef(entries[0].request)
              entries[0].completeUnsafe(Exit.succeed(""))
            })
          )
        )
        yield* collectGarbage
        Assert.isUndefined(reference.deref())
      })
  )
})
