import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Fiber, Layer, Option, Queue, Schema, Scope, Stream } from "effect"
import type { Duration } from "effect"
import { KeyValueStore } from "effect/persistence"
import { AsyncResult, Reactivity } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { Query, QueryPersistence } from "effect/ui"
import { TestQuery } from "effect/ui/testing"

const Note = Schema.Struct({ id: Schema.String, title: Schema.String })
type Note = typeof Note.Type
type Seen = AsyncResult.AsyncResult<Note, string>

// A few macrotasks: lets every fiber the cache forked run, and whatever those fork in turn.
const flush = Effect.promise(async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
})
const advance = (duration: Duration.Input) =>
  flush.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(flush))

const show = (result: Seen, patched = false): string =>
  (AsyncResult.isSuccess(result)
    ? result.value.title
    : AsyncResult.isFailure(result)
    ? "Failure(" +
      Option.getOrElse(Cause.findErrorOption(result.cause), () => "?") +
      ")" +
      (Option.isSome(result.previousSuccess) ? " previous" : "")
    : "Initial") +
  (result.waiting ? " waiting" : "") +
  (patched ? " patched" : "")

interface NoteStream {
  readonly id: string
  readonly emit: (title: string) => void
  readonly fail: (error: string) => void
  readonly end: () => void
  readonly reconnect: () => void
  readonly clear: () => void
  closed: boolean
}

const makeNotes = (options: {
  readonly refetchOnInvalidate?: boolean
  readonly refetchOnVisibility?: boolean
  readonly idleTimeToLive?: Duration.Input
  readonly refetchInterval?: Duration.Input
  readonly persist?: boolean
  readonly reactivityKeys?: (
    args: { readonly id: string }
  ) => Reactivity.KeysInput
} = {}) => {
  const streams: Array<NoteStream> = []
  class GetNote extends Query.StreamService<GetNote>()(
    "notes/GetNote",
    // @ts-expect-error: a stream query doesn't poll, even through a variable
    {
      args: { id: Schema.String },
      success: Note,
      error: Schema.String,
      ...options
    }
  ) {
    static readonly layer = this.toLayer(({ id }) =>
      Stream.callback<Note, string>((queue) =>
        Effect.acquireRelease(
          Effect.map(Effect.context<never>(), (context) => {
            const handle: NoteStream = {
              id,
              emit: (title) => {
                Queue.offerUnsafe(queue, { id, title })
              },
              fail: (error) => {
                Queue.failCauseUnsafe(queue, Cause.fail(error))
              },
              end: () => {
                Queue.endUnsafe(queue)
              },
              reconnect: () => {
                Effect.runSyncWith(context)(Query.reconnecting)
              },
              clear: () => {
                Effect.runSyncWith(context)(Query.clearSuccess)
              },
              closed: false
            }
            streams.push(handle)
            return handle
          }),
          (handle) =>
            Effect.sync(() => {
              handle.closed = true
            })
        )
      )
    )
  }
  return {
    streams,
    GetNote,
    provide: Effect.provide(Layer.merge(GetNote.layer, TestQuery.layer()))
  }
}

const watch = Effect.fnUntraced(
  function*<R>(changes: Stream.Stream<Seen, never, R>) {
    const seen: Array<string> = []
    const fiber = yield* Effect.forkScoped(
      Stream.runForEach(
        changes,
        (result) => Effect.sync(() => seen.push(show(result)))
      )
    )
    yield* flush
    return { seen, fiber, stop: Fiber.interrupt(fiber) }
  }
)

// Watches note "1" with its patched view, as a component does, and issues runs that append to its title.
const watchPatched = Effect.fnUntraced(function*(
  GetNote: ReturnType<typeof makeNotes>["GetNote"]
) {
  const cache = Query.internals(yield* Query.Cache)
  const fetcher = (yield* GetNote) as unknown as (
    args: unknown
  ) => Effect.Effect<any, any>
  const seen: Array<string> = []
  const handle = cache.watch(
    Query.defOf(GetNote),
    { id: "1" },
    fetcher,
    (result, patched) => seen.push(show(result, patched)),
    undefined,
    { patched: true }
  )
  yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
  yield* flush
  const edit = (
    suffix: string,
    invalidates: ReadonlyArray<Query.Target> = [],
    afterRefetch = false
  ) =>
    cache.beginRun({
      command: "Edit",
      invalidates,
      afterRefetch,
      optimistic: [
        GetNote.patch({ id: "1" }, (note) => ({
          ...note,
          title: note.title + suffix
        }))
      ]
    })
  return { seen, edit }
})

describe("Stream queries", () => {
  it.effect("two watchers share one stream, stay Initial until the first element, get resolves on it, and edits reach both", () => {
    const { GetNote, provide, streams } = makeNotes()
    return Effect.gen(function*() {
      let fetchEnds = 0
      Query.internals(yield* Query.Cache).onFetchEnd(() => fetchEnds++)
      const a = yield* watch(GetNote.changes({ id: "1" }))
      const b = yield* watch(GetNote.changes({ id: "1" }))
      assert.strictEqual(streams.length, 1)
      assert.deepStrictEqual(a.seen, [])
      assert.deepStrictEqual(
        yield* GetNote.peek({ id: "1" }),
        AsyncResult.initial(true)
      )

      const first = yield* Effect.forkScoped(GetNote.get({ id: "1" }))
      yield* flush
      assert.isUndefined(first.pollUnsafe())

      streams[0].emit("v1")
      yield* flush
      assert.deepStrictEqual(a.seen, ["v1"])
      assert.deepStrictEqual(b.seen, ["v1"])
      assert.deepStrictEqual(yield* Fiber.join(first), {
        id: "1",
        title: "v1"
      })
      // Settled while the stream stays open.
      assert.strictEqual(fetchEnds, 1)
      assert.strictEqual(
        (yield* TestQuery.entry(GetNote, { id: "1" }))?.fetch,
        "none"
      )

      streams[0].emit("v2")
      yield* flush
      assert.deepStrictEqual(a.seen, ["v1", "v2"])
      assert.deepStrictEqual(b.seen, ["v1", "v2"])
      assert.deepStrictEqual(yield* GetNote.get({ id: "1" }), {
        id: "1",
        title: "v2"
      })
      assert.strictEqual(streams.length, 1)
    }).pipe(provide)
  })

  it.effect("reconnecting shows the last value as waiting until the next element, which a get joins", () => {
    const { GetNote, provide, streams } = makeNotes()
    return Effect.gen(function*() {
      const a = yield* watch(GetNote.changes({ id: "1" }))
      // Before the first element it does nothing.
      streams[0].reconnect()
      streams[0].emit("v1")
      yield* flush
      streams[0].reconnect()
      const got = yield* Effect.forkScoped(GetNote.get({ id: "1" }))
      yield* flush
      assert.isUndefined(got.pollUnsafe())
      streams[0].emit("v2")
      yield* flush
      assert.deepStrictEqual(a.seen, ["v1", "v1 waiting", "v2"])
      assert.strictEqual((yield* Fiber.join(got)).title, "v2")
      assert.deepStrictEqual(
        (yield* TestQuery.fetches).map((fetch) => fetch.trigger),
        ["watch", "reconnect"]
      )
    }).pipe(provide)
  })

  it.effect("clearSuccess on an open stream shows Initial until the next element, which a get waits for", () => {
    const { GetNote, provide, streams } = makeNotes()
    return Effect.gen(function*() {
      const { seen } = yield* watch(GetNote.changes({ id: "1" }))
      streams[0].emit("v1")
      yield* flush
      streams[0].reconnect()
      streams[0].clear()
      yield* flush
      assert.deepStrictEqual(seen, ["v1", "v1 waiting", "Initial waiting"])
      const got = yield* Effect.forkScoped(GetNote.get({ id: "1" }))
      yield* flush
      assert.isUndefined(got.pollUnsafe())

      streams[0].emit("v2")
      yield* flush
      assert.strictEqual((yield* Fiber.join(got)).title, "v2")
      assert.deepStrictEqual(seen.slice(3), ["v2"])
      assert.strictEqual(streams.length, 1)

      streams[0].clear()
      streams[0].fail("NoAccess")
      yield* flush
      assert.deepStrictEqual(seen.slice(4), ["Failure(NoAccess)"])
    }).pipe(provide)
  })

  it.effect("a completed stream can opt out of reopening on visibility", () => {
    const { GetNote, provide, streams } = makeNotes({ refetchOnVisibility: false })
    return Effect.gen(function*() {
      yield* watch(GetNote.changes({ id: "1" }))
      streams[0].emit("done")
      streams[0].end()
      yield* flush
      yield* TestQuery.setVisible(false)
      yield* TestQuery.setVisible(true)
      yield* flush
      assert.strictEqual(streams.length, 1)
    }).pipe(provide)
  })

  it.effect("a stream that ends while reconnecting gives a joined get its last value, even if a watcher throws, and the next get reopens it", () => {
    const { GetNote, provide, streams } = makeNotes()
    return Effect.gen(function*() {
      const a = yield* watch(GetNote.changes({ id: "1" }))
      const cache = Query.internals(yield* Query.Cache)
      const fetcher = (yield* GetNote) as unknown as (args: unknown) => Effect.Effect<any, any>
      let armed = false
      const handle = cache.watch(Query.defOf(GetNote), { id: "1" }, fetcher, () => {
        if (!armed) return
        armed = false
        throw new Error("watcher")
      })
      yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
      streams[0].emit("v1")
      yield* flush
      streams[0].reconnect()
      const got = yield* Effect.forkScoped(Effect.gen(function*() {
        const first = yield* GetNote.get({ id: "1" })
        const second = yield* GetNote.get({ id: "1" })
        return [first.title, second.title]
      }))
      yield* flush
      armed = true
      streams[0].end()
      yield* flush
      streams[1].emit("v2")
      yield* flush
      assert.deepStrictEqual(a.seen, ["v1", "v1 waiting", "v1", "v1 waiting", "v2"])
      assert.deepStrictEqual(yield* Fiber.join(got), ["v1", "v2"])
    }).pipe(provide)
  })

  it.effect("an invalidation restarts a reconnecting stream for a joined get, and a get made while its next element notifies waits for the replacement", () => {
    const { GetNote, provide, streams } = makeNotes({ idleTimeToLive: 10 })
    return Effect.gen(function*() {
      // The replacement opens for the joined get and keeps the original idle deadline.
      yield* GetNote.prefetch({ id: "1" })
      yield* flush
      streams[0].emit("v1")
      yield* advance(2)
      streams[0].reconnect()
      const got = yield* Effect.forkScoped(GetNote.get({ id: "1" }))
      yield* flush
      yield* GetNote.invalidate({ id: "1" })
      yield* flush
      assert.isTrue(streams[0].closed)
      streams[1].emit("v2")
      yield* flush
      assert.strictEqual((yield* Fiber.join(got)).title, "v2")
      yield* advance(8)
      assert.isTrue(streams[1].closed)

      const context = yield* Effect.context<Query.Cache | typeof GetNote.Identifier>()
      const cache = Query.internals(yield* Query.Cache)
      const fetcher = (yield* GetNote) as unknown as (args: unknown) => Effect.Effect<any, any>
      let refetched: Fiber.Fiber<Note, string> | undefined
      const handle = cache.watch(Query.defOf(GetNote), { id: "2" }, fetcher, (result) => {
        if (
          refetched !== undefined || !AsyncResult.isSuccess(result) || result.waiting || result.value.title !== "v2"
        ) return
        Effect.runSyncWith(context)(GetNote.invalidate({ id: "2" }))
        refetched = Effect.runForkWith(context)(GetNote.get({ id: "2" }))
      })
      yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
      yield* flush
      streams[2].emit("v1")
      yield* flush
      streams[2].reconnect()
      const joined = yield* Effect.forkScoped(GetNote.get({ id: "2" }))
      yield* flush
      streams[2].emit("v2")
      yield* flush
      assert.strictEqual((yield* Fiber.join(joined)).title, "v2")
      assert.isUndefined(refetched!.pollUnsafe())
      streams[3].emit("v3")
      yield* flush
      assert.strictEqual((yield* Fiber.join(refetched!)).title, "v3")
    }).pipe(provide)
  })

  it.effect("reopens idle streams only until eviction or the service closes", () => {
    const { GetNote, streams } = makeNotes({ refetchOnInvalidate: true, idleTimeToLive: 50 })
    return Effect.gen(function*() {
      const scope = yield* Scope.make()
      const ctx = yield* Layer.buildWithScope(GetNote.layer, scope)
      const first = { id: "1" }
      const second = { id: "2" }
      yield* GetNote.prefetch(first).pipe(Effect.provideContext(ctx))
      yield* flush
      streams[0].emit("old")
      yield* advance(30)
      yield* GetNote.prefetch(second).pipe(Effect.provideContext(ctx))
      yield* flush
      streams[1].emit("other")
      yield* flush
      // A temporary provider's cache hit must leave the original owner in place.
      yield* GetNote.prefetch(second).pipe(Effect.provide(Layer.fresh(GetNote.layer)))
      yield* GetNote.invalidate()
      yield* flush
      assert.isTrue(streams[0].closed && streams[1].closed)
      const reopened = streams.slice(2)
      assert.sameMembers(reopened.map((s) => s.id), ["1", "2"])
      for (const stream of reopened) stream.emit("new " + stream.id)
      yield* advance(20)
      assert.isUndefined(yield* TestQuery.entry(GetNote, first))
      assert.isTrue(reopened.find((s) => s.id === "1")!.closed)
      assert.strictEqual(show(yield* GetNote.peek(second)), "new 2")
      // A settled stream has no outstanding invalidation for the next provider to take over.
      const other = yield* Scope.make()
      const next = yield* Layer.buildWithScope(Layer.fresh(GetNote.layer), other)
      yield* GetNote.prefetch(second).pipe(Effect.provideContext(next))
      yield* Scope.close(scope, Exit.void)
      assert.isTrue(reopened.find((s) => s.id === "2")!.closed)
      yield* flush
      assert.lengthOf(streams, 4)
      yield* GetNote.invalidate()
      yield* flush
      assert.lengthOf(streams, 5)
      assert.strictEqual(streams[4].id, "2")
      yield* Scope.close(other, Exit.void)
      assert.isTrue(streams[4].closed)
      yield* GetNote.invalidate()
      yield* flush
      assert.lengthOf(streams, 5)
    }).pipe(Effect.provide(TestQuery.layer()))
  })

  for (const refetchOnInvalidate of [false, true]) {
    it.effect(`a reconnecting get survives owner closure before a queued edit runs (eager=${refetchOnInvalidate})`, () => {
      const { GetNote, provide, streams } = makeNotes({ refetchOnInvalidate })
      const args = { id: "1" }
      return Effect.gen(function*() {
        const scope = yield* Scope.make()
        const ctx = yield* Layer.buildWithScope(Layer.fresh(GetNote.layer), scope)
        yield* GetNote.prefetch(args).pipe(Effect.provideContext(ctx))
        const { edit, seen } = yield* watchPatched(GetNote)
        streams[0].emit("v1")
        yield* flush
        streams[0].reconnect()
        const read = yield* Effect.forkScoped(GetNote.get(args))
        yield* flush

        // The edit patches immediately but cannot run until the read finishes.
        const queued = edit("!", [GetNote.entry(args)])
        yield* Scope.close(scope, Exit.void)
        yield* flush
        assert.lengthOf(streams, 2)
        streams[1].emit("v2")
        assert.strictEqual((yield* Fiber.join(read)).title, "v2")
        assert.isTrue(streams[1].closed)
        assert.strictEqual(seen.at(-1), "v1! patched")

        yield* queued.run(Effect.void)
        yield* flush
        assert.lengthOf(streams, 3)
        streams[2].emit("confirmed")
        yield* flush
        assert.strictEqual(seen.at(-1), "confirmed")
      }).pipe(provide)
    })
  }

  for (const watched of [false, true]) {
    it.effect(`a stream owner closing during a held invalidation waits for patch release (watched=${watched})`, () => {
      const { GetNote, provide, streams } = makeNotes({ refetchOnInvalidate: true })
      const args = { id: "1" }
      return Effect.gen(function*() {
        const scope = yield* Scope.make()
        const ctx = yield* Layer.buildWithScope(Layer.fresh(GetNote.layer), scope)
        yield* GetNote.prefetch(args).pipe(Effect.provideContext(ctx))
        yield* flush
        streams[0].emit("v1")
        yield* flush
        yield* GetNote.invalidate(args)
        yield* flush
        streams[1].emit("v2")
        yield* flush
        if (watched) yield* watch(GetNote.changes(args))
        else yield* GetNote.prefetch(args)

        const run = Query.internals(yield* Query.Cache).beginRun({
          command: "Edit",
          invalidates: [],
          optimistic: [GetNote.patch(args, (note) => ({ ...note, title: "edited" }))]
        })
        yield* GetNote.invalidate(args)
        yield* Scope.close(scope, Exit.void)
        yield* flush
        assert.isTrue(streams[1].closed)
        assert.lengthOf(streams, 2)
        assert.strictEqual((yield* TestQuery.entry(GetNote, args))?.fetch, "held")

        yield* run.run(Effect.void)
        yield* flush
        assert.lengthOf(streams, 3)
        streams[2].emit("confirmed")
        yield* flush
        assert.strictEqual(show(yield* GetNote.peek(args)), "confirmed")
        assert.isFalse((yield* TestQuery.entry(GetNote, args))!.patched)
      }).pipe(provide)
    })
  }

  it.effect("an idle stream that fails while a patch holds its invalidation still reopens", () => {
    const { GetNote, provide, streams } = makeNotes({ refetchOnInvalidate: true })
    const args = { id: "1" }
    return Effect.gen(function*() {
      yield* GetNote.prefetch(args)
      yield* flush
      streams[0].emit("v1")
      yield* flush
      const run = Query.internals(yield* Query.Cache).beginRun({
        command: "Edit",
        invalidates: [],
        optimistic: [GetNote.patch(args, (note) => note)]
      })
      yield* GetNote.invalidate()
      streams[0].fail("offline")
      yield* flush
      run.finish({ _tag: "Stopped" })
      yield* flush
      assert.lengthOf(streams, 2)
    }).pipe(provide)
  })

  it.effect("ignores polling, and closes the stream after idleTimeToLive, counting from the latest request", () => {
    const { GetNote, provide, streams } = makeNotes({
      idleTimeToLive: "10 seconds",
      refetchInterval: "2 seconds"
    })
    return Effect.gen(function*() {
      // A stream that never emits closes too, and a repeated prefetch renews its deadline.
      yield* GetNote.prefetch({ id: "silent" })
      yield* advance("9 seconds")
      yield* GetNote.prefetch({ id: "silent" })
      yield* advance("9 seconds")
      assert.isFalse(streams[0].closed)
      yield* advance("1 second")
      assert.isTrue(streams[0].closed)
      streams.shift()

      const a = yield* watch(GetNote.changes({ id: "1" }))
      streams[0].emit("v1")
      yield* advance("2 seconds")
      assert.deepStrictEqual(a.seen, ["v1"])
      assert.strictEqual(streams.length, 1)

      yield* a.stop
      yield* advance("5 seconds")
      assert.isFalse(streams[0].closed)
      yield* advance("5 seconds")
      assert.isTrue(streams[0].closed)
      assert.isUndefined(yield* TestQuery.entry(GetNote, { id: "1" }))

      yield* watch(GetNote.changes({ id: "1" }))
      assert.strictEqual(streams.length, 2)
    }).pipe(provide)
  })

  it.effect("pushes update the base value under optimistic patches, the next push confirms a run's patch without a restart or an afterRefetch wait, and invalidate restarts the stream in its own trace", () => {
    const { GetNote, provide, streams } = makeNotes()
    return Effect.gen(function*() {
      const cache = Query.internals(yield* Query.Cache)
      const parents: Array<string | undefined> = []
      const off = cache.onFetch((event) => parents.push(event.parentSpanId))
      const { edit, seen } = yield* watchPatched(GetNote)
      yield* Effect.addFinalizer(() => Effect.sync(off))
      streams[0].emit("v1")
      yield* flush

      const a = edit("!")
      assert.deepStrictEqual(seen, ["v1", "v1! patched"])
      streams[0].emit("v2")
      yield* flush
      assert.deepStrictEqual(seen, ["v1", "v1! patched", "v2! patched"])
      const server = yield* GetNote.peek({ id: "1" })
      assert.isTrue(
        AsyncResult.isSuccess(server) && server.value.title === "v2"
      )

      // A has succeeded and B is live: the next push confirms A's patch and keeps B's.
      const b = edit("?", [], true)
      yield* a.run(Effect.void)
      streams[0].emit("v3")
      yield* flush
      assert.strictEqual(seen.at(-1), "v3? patched")

      // B ends: the quiet stream isn't restarted or awaited, and its next push confirms B's patch.
      yield* b.run(Effect.void)
      yield* flush
      assert.deepStrictEqual(b.awaited(), [])
      assert.strictEqual(streams.length, 1)
      assert.strictEqual(seen.at(-1), "v3? patched")
      streams[0].emit("v4")
      yield* flush
      assert.strictEqual(seen.at(-1), "v4")

      // An invalidation under a span reopens the stream without it: a stream's span lasts as long as the stream.
      yield* Effect.withSpan(GetNote.invalidate({ id: "1" }), "edit")
      yield* flush
      assert.isTrue(streams[0].closed)
      assert.strictEqual(seen.at(-1), "v4 waiting")
      streams[1].emit("v5")
      yield* flush
      assert.strictEqual(seen.at(-1), "v5")
      assert.deepStrictEqual(parents, [undefined, undefined])
    }).pipe(provide)
  })

  it.effect("a failed run drops its patch without a restart, a stream that ends under a held patch reopens, and an explicit target restarts it", () => {
    const { GetNote, provide, streams } = makeNotes()
    return Effect.gen(function*() {
      const { edit, seen } = yield* watchPatched(GetNote)
      streams[0].emit("v1")
      yield* flush

      yield* Effect.exit(edit("#").run(Effect.fail("down")))
      yield* flush
      assert.strictEqual(seen.at(-1), "v1")
      assert.strictEqual(streams.length, 1)

      yield* edit("!").run(Effect.void)
      yield* flush
      assert.strictEqual(seen.at(-1), "v1! patched")
      streams[0].end()
      yield* flush
      assert.strictEqual(streams.length, 2)
      assert.strictEqual(seen.at(-1), "v1! waiting patched")
      streams[1].emit("v2!")
      yield* flush
      assert.strictEqual(seen.at(-1), "v2!")

      yield* edit("?", [GetNote.entry({ id: "1" })]).run(Effect.void)
      yield* flush
      assert.isTrue(streams[1].closed)
      assert.strictEqual(streams.length, 3)
    }).pipe(provide)
  })

  it.effect("an empty stream dies instead of hanging get and watchers, and a typed failure exposes the error without retrying", () => {
    const { GetNote, provide, streams } = makeNotes()
    return Effect.gen(function*() {
      const watcher = yield* watch(GetNote.changes({ id: "empty" }))
      const got = yield* Effect.forkScoped(GetNote.get({ id: "empty" }))
      yield* flush
      streams[0].end()
      yield* flush
      const getExit = yield* Fiber.await(got)
      const defect = Exit.isFailure(getExit)
        ? Cause.squash(getExit.cause)
        : undefined
      assert.isTrue(
        defect instanceof Error &&
          defect.message.includes("ended before its first element")
      )
      const watchExit = yield* Fiber.await(watcher.fiber)
      assert.isTrue(Exit.isFailure(watchExit) && Cause.hasDies(watchExit.cause))
      assert.strictEqual(streams.length, 1)

      const failing = yield* watch(GetNote.changes({ id: "err" }))
      streams[1].emit("v1")
      yield* flush
      streams[1].fail("boom")
      yield* flush
      assert.deepStrictEqual(failing.seen, ["v1", "Failure(boom) previous"])
      assert.strictEqual(streams.length, 2)
      assert.isTrue((yield* TestQuery.entry(GetNote, { id: "err" }))?.stale)
    }).pipe(provide)
  })

  it.effect("reactivityKeys restarts a watched stream and closes an unwatched one, also once a patch stops holding it", () => {
    const { GetNote, provide, streams } = makeNotes({
      reactivityKeys: ({ id }) => [`notes:${id}`]
    })
    return Effect.gen(function*() {
      const watched = yield* watch(GetNote.changes({ id: "1" }))
      yield* GetNote.prefetch({ id: "2" })
      yield* flush
      streams[0].emit("v1")
      streams[1].emit("u1")
      yield* flush

      // Watched entry: closes the old stream, marks waiting, and opens a new one.
      yield* Reactivity.invalidate(["notes:1"])
      yield* flush
      assert.isTrue(streams[0].closed)
      assert.isFalse(streams[1].closed)
      assert.deepStrictEqual(watched.seen, ["v1", "v1 waiting"])
      streams[2].emit("v2")
      yield* flush
      assert.deepStrictEqual(watched.seen, ["v1", "v1 waiting", "v2"])

      // Unwatched entry: closes and stays closed until asked for again, after a live patch it waited for.
      const run = Query.internals(yield* Query.Cache).beginRun({
        command: "Edit",
        invalidates: [],
        optimistic: [GetNote.patch({ id: "2" }, (note) => note)]
      })
      yield* Reactivity.invalidate(["notes:2"])
      yield* flush
      assert.isFalse(streams[1].closed)
      yield* run.run(Effect.void)
      yield* flush
      assert.isTrue(streams[1].closed)
      assert.strictEqual(streams.length, 3)
      assert.isTrue((yield* TestQuery.entry(GetNote, { id: "2" }))?.stale)
    }).pipe(provide, Effect.provide(Reactivity.layer))
  })

  it.effect("persist restores the latest raw value, not a patched one, stale until the reopened stream emits", () => {
    const { GetNote, streams } = makeNotes({ persist: true })
    const session = Layer.merge(GetNote.layer, TestQuery.layer()).pipe(
      Layer.provide(
        QueryPersistence.layerKvs({ prefix: "notes", maxAge: "7 days" })
      )
    )
    return Effect.gen(function*() {
      yield* Effect.gen(function*() {
        const { edit, seen } = yield* watchPatched(GetNote)
        streams[0].emit("v1")
        yield* flush
        edit("!")
        streams[0].emit("v2")
        yield* flush
        assert.deepStrictEqual(seen, ["v1", "v1! patched", "v2! patched"])
      }).pipe(Effect.scoped, Effect.provide(session))

      yield* Effect.gen(function*() {
        const watched = yield* watch(GetNote.changes({ id: "1" }))
        assert.deepStrictEqual(watched.seen, ["v2 waiting"])
        assert.isTrue((yield* TestQuery.entry(GetNote, { id: "1" }))?.stale)

        streams[1].emit("v3")
        yield* flush
        assert.deepStrictEqual(watched.seen, ["v2 waiting", "v3"])
      }).pipe(Effect.scoped, Effect.provide(session))
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  })
})
