import { describe, it } from "@effect/vitest"
import { Cause, Effect, Layer, Schema } from "effect"
import { AsyncResult, Atom, AtomRegistry, Hydration } from "effect/reactivity"
import { Assert } from "effect/testing"

describe("Hydration", () => {
  it.each([false, true])("runs a hydrated waiting seed with skipInitialRun (refresh before mount: %s)", (refresh) => {
    const options = { key: "count", schema: AsyncResult.Schema({ success: Schema.Number }), skipInitialRun: true }
    const server = AtomRegistry.make()
    const client = AtomRegistry.make()
    try {
      const seed = Atom.make<AsyncResult.AsyncResult<number>>(AsyncResult.success(10, { waiting: true }))
      server.mount(seed.pipe(Atom.serializable(options)))
      Hydration.hydrate(client, Hydration.dehydrate(server))
      const atom = Atom.make(Effect.succeed(20)).pipe(Atom.serializable(options))
      if (refresh) client.refresh(atom)
      client.mount(atom)
      const result = client.get(atom)
      Assert.ok(AsyncResult.isSuccess(result))
      Assert.strictEquals(result.value, 20)
      Assert.isFalse(result.waiting)
    } finally {
      server.dispose()
      client.dispose()
    }
  })

  it("keeps a seeded success while a pre-mount refresh waits for the runtime", async () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    const runtime = Atom.runtime(Layer.effectDiscard(Effect.promise(() => promise)))
    const atom = runtime.atom(Effect.succeed(20))
    const client = AtomRegistry.make({
      initialValues: [Atom.initialValue(atom, AsyncResult.success(10), { skipInitialRun: true })]
    })
    try {
      client.refresh(atom)
      client.mount(atom)

      const pending = client.get(atom)
      Assert.ok(AsyncResult.isSuccess(pending))
      Assert.strictEquals(pending.value, 10)
      Assert.isTrue(pending.waiting)

      resolve()
      Assert.strictEquals(await Effect.runPromise(AtomRegistry.getResult(client, atom, { suspendOnWaiting: true })), 20)
    } finally {
      client.dispose()
    }
  })

  it("publishes runtime acquisition failure over a waiting seed", () => {
    const runtime = Atom.runtime(Layer.effectDiscard(Effect.fail("offline")))
    const atom = runtime.atom(Effect.succeed(20))
    const registry = AtomRegistry.make({
      initialValues: [Atom.initialValue(atom, AsyncResult.success(10, { waiting: true }), { skipInitialRun: true })]
    })
    try {
      registry.mount(atom)
      const result = registry.get(atom)
      Assert.ok(AsyncResult.isFailure(result))
      Assert.equals(result.cause, Cause.fail("offline"))
      Assert.isFalse(result.waiting)
    } finally {
      registry.dispose()
    }
  })

  it("runs a plain hydrated effect atom on mount and tracks factory dependencies", () => {
    const dependency = Atom.make(1)
    let runs = 0
    const atom = Atom.make((get) => {
      const value = get(dependency)
      return Effect.sync(() => {
        runs++
        return value
      })
    }).pipe(
      Atom.serializable({ key: "count", schema: AsyncResult.Schema({ success: Schema.Number }) })
    )
    const server = AtomRegistry.make()
    const client = AtomRegistry.make()
    try {
      const serverAtom = Atom.make<AsyncResult.AsyncResult<number>>(AsyncResult.success(10)).pipe(
        Atom.serializable({ key: "count", schema: AsyncResult.Schema({ success: Schema.Number }) })
      )
      server.mount(serverAtom)
      Hydration.hydrate(client, Hydration.dehydrate(server))
      client.mount(atom)

      Assert.strictEquals(runs, 1)

      client.set(dependency, 2)
      const result = client.get(atom)
      Assert.ok(AsyncResult.isSuccess(result))
      Assert.strictEquals(result.value, 2)
      Assert.strictEquals(runs, 2)
    } finally {
      server.dispose()
      client.dispose()
    }
  })

  it("skipInitialRun keeps a hydrated effect seed until a factory dependency changes", () => {
    const dependency = Atom.make(1)
    let runs = 0
    const atom = Atom.make((get) => {
      const value = get(dependency)
      return Effect.sync(() => {
        runs++
        return value
      })
    }).pipe(
      Atom.serializable({
        key: "count",
        schema: AsyncResult.Schema({ success: Schema.Number }),
        skipInitialRun: true
      })
    )
    const server = AtomRegistry.make()
    const client = AtomRegistry.make()
    try {
      const serverAtom = Atom.make<AsyncResult.AsyncResult<number>>(AsyncResult.success(10)).pipe(
        Atom.serializable({ key: "count", schema: AsyncResult.Schema({ success: Schema.Number }) })
      )
      server.mount(serverAtom)
      Hydration.hydrate(client, Hydration.dehydrate(server))
      client.mount(atom)

      let result = client.get(atom)
      Assert.ok(AsyncResult.isSuccess(result))
      Assert.strictEquals(result.value, 10)
      Assert.strictEquals(runs, 0)

      client.set(dependency, 2)
      result = client.get(atom)
      Assert.ok(AsyncResult.isSuccess(result))
      Assert.strictEquals(result.value, 2)
      Assert.strictEquals(runs, 1)
    } finally {
      server.dispose()
      client.dispose()
    }
  })

  it("notifies subscribers of an atom the registry already holds", () => {
    const atom = Atom.make(0).pipe(Atom.serializable({ key: "existing-count", schema: Schema.Number }))
    const doubled = Atom.map(atom, (n) => n * 2)
    const registry = AtomRegistry.make()
    try {
      registry.mount(doubled)
      const heard: Array<number> = []
      registry.subscribe(atom, (n) => heard.push(n))

      const state: Array<Hydration.DehydratedAtomValue> = [{
        "~effect/reactivity/Hydration/DehydratedAtom": true,
        key: "existing-count",
        value: 5,
        dehydratedAt: 0
      }]
      Hydration.hydrate(registry, state)

      Assert.equals(heard, [5])
      Assert.strictEquals(registry.get(doubled), 10)
    } finally {
      registry.dispose()
    }
  })

  it("falls back on the first read of invalid immediate hydration", () => {
    const atom = Atom.make(0).pipe(Atom.serializable({ key: "count", schema: Schema.Number }))
    const registry = AtomRegistry.make()
    try {
      const state: Array<Hydration.DehydratedAtomValue> = [{
        "~effect/reactivity/Hydration/DehydratedAtom": true,
        key: "count",
        value: "invalid",
        dehydratedAt: 0
      }]
      Hydration.hydrate(registry, state)

      Assert.strictEquals(registry.get(atom), 0)
    } finally {
      registry.dispose()
    }
  })

  it.each(["invalid", "skipped"] as const)("releases %s streamed hydration", async (kind) => {
    const { promise, resolve } = Promise.withResolvers<number>()
    const serverAtom = Atom.make(Effect.promise(() => promise)).pipe(
      Atom.serializable({
        key: "count",
        schema: AsyncResult.Schema({ success: kind === "invalid" ? Schema.Number : Schema.Int })
      })
    )
    const source = Atom.make(Effect.succeed(0))
    const clientAtom = (kind === "invalid"
      ? source.pipe(Atom.mapResult((n) => n + 1))
      : source.pipe(Atom.withRefresh("1 hour"))).pipe(
        Atom.serializable({ key: "count", schema: AsyncResult.Schema({ success: Schema.Int }) })
      )
    const server = AtomRegistry.make()
    const client = AtomRegistry.make()
    try {
      server.mount(serverAtom)
      const state = Hydration.toValues(Hydration.dehydrate(server, { encodeInitialAs: "promise" }))
      Hydration.hydrate(client, state)
      client.mount(clientAtom)
      Assert.equals(client.get(clientAtom), AsyncResult.initial(true))

      resolve(0.5)
      await state[0].resultPromise
      await Effect.runPromise(Effect.yieldNow)

      const result = client.get(clientAtom)
      Assert.ok(AsyncResult.isSuccess(result))
      Assert.strictEquals(result.value, kind === "invalid" ? 1 : 0)
      Assert.strictEquals(result.waiting, false)
    } finally {
      server.dispose()
      client.dispose()
    }
  })

  it("preserves client state when a superseded stream cannot be encoded", async () => {
    const atom = Atom.make<AsyncResult.AsyncResult<number>>(AsyncResult.initial()).pipe(
      Atom.serializable({ key: "count", schema: AsyncResult.Schema({ success: Schema.Int }) })
    )
    const server = AtomRegistry.make()
    const client = AtomRegistry.make()
    try {
      server.mount(atom)
      const state = Hydration.dehydrate(server, { encodeInitialAs: "promise" })
      Hydration.hydrate(client, state)
      const result = AsyncResult.success(42)
      client.set(atom, result)

      server.set(atom, AsyncResult.success(0.5))
      await Hydration.toValues(state)[0].resultPromise

      Assert.equals(client.get(atom), result)
    } finally {
      server.dispose()
      client.dispose()
    }
  })

  const atom = Atom.make<AsyncResult.AsyncResult<string>>(AsyncResult.initial()).pipe(
    Atom.serializable({ key: "profile", schema: AsyncResult.Schema({ success: Schema.String }) })
  )

  it.each([
    { serverTimestamp: 1000, expected: "client", expectedTimestamp: 2000 },
    { serverTimestamp: 3000, expected: "server", expectedTimestamp: 3000 }
  ])("compares result freshness on the next read (server timestamp: $serverTimestamp)", ({
    expected,
    expectedTimestamp,
    serverTimestamp
  }) => {
    const server = AtomRegistry.make()
    const client = AtomRegistry.make()
    try {
      server.set(atom, AsyncResult.success("server", { timestamp: serverTimestamp }))
      const state = JSON.parse(JSON.stringify(Hydration.dehydrate(server)))
      client.set(atom, AsyncResult.success("client", { timestamp: 2000 }))

      Hydration.hydrate(client, state)

      Assert.equals(client.get(atom), AsyncResult.success(expected, { timestamp: expectedTimestamp }))
    } finally {
      server.dispose()
      client.dispose()
    }
  })

  it("ignores a streamed result older than the client value at resolution", async () => {
    const server = AtomRegistry.make()
    const client = AtomRegistry.make()
    try {
      server.mount(atom)
      const state = Hydration.dehydrate(server, { encodeInitialAs: "promise" })
      Hydration.hydrate(client, state)

      // The client finishes after hydration starts but before the server result arrives.
      client.set(atom, AsyncResult.success("client", { timestamp: 2000 }))
      server.set(atom, AsyncResult.success("server", { timestamp: 1000 }))
      await Hydration.toValues(state)[0].resultPromise

      Assert.equals(client.get(atom), AsyncResult.success("client", { timestamp: 2000 }))
    } finally {
      server.dispose()
      client.dispose()
    }
  })

  it("withServerValue can check registry.has without evaluating missing atoms", () => {
    const schema = AsyncResult.Schema({ success: Schema.String })
    let runs = 0
    const query = (key: string) =>
      Atom.make(Effect.sync(() => {
        runs++
        return key
      })).pipe(
        Atom.serializable({ key, schema, skipInitialRun: true }),
        Atom.withServerValue((get, self) => {
          if (!get.registry.has(self)) throw new Error(`Not hydrated: ${key}`)
          return get(self)
        })
      )
    const read = (atom: Atom.Atom<AsyncResult.AsyncResult<string>>) => {
      const result = Atom.getServerValue(atom, render)
      Assert.ok(AsyncResult.isSuccess(result))
      return result.value
    }

    const server = AtomRegistry.make()
    const render = AtomRegistry.make()
    try {
      server.get(query("item:1"))
      Hydration.hydrate(render, Hydration.dehydrate(server))

      const hydrated = query("item:1")
      Assert.isTrue(render.has("item:1"))
      Assert.strictEquals(render.getNodes().size, 0)
      Assert.strictEquals(read(hydrated), "item:1")
      Assert.strictEquals(read(hydrated), "item:1")

      const missing = query("item:2")
      Assert.includes(Assert.throws(() => Atom.getServerValue(missing, render), Error).message, "Not hydrated: item:2")
      Assert.isFalse(render.getNodes().has("item:2"))
      render.ensureNode(missing)
      Assert.isFalse(render.has(missing))
      Assert.strictEquals(runs, 1)
    } finally {
      server.dispose()
      render.dispose()
    }
  })

  it("has follows wrapped serializable atoms", () => {
    const makeCount = () =>
      Atom.make(0).pipe(
        Atom.withRefresh("1 hour"),
        Atom.serializable({ key: "count", schema: Schema.Number })
      )
    const first = makeCount()
    const debounced = first.pipe(Atom.debounce("1 second"))
    const registry = AtomRegistry.make()
    try {
      registry.setSerializable("count", 42)
      Assert.isTrue(registry.has(debounced))
      Assert.strictEquals(registry.getNodes().size, 0)

      registry.ensureNode(first)
      const second = makeCount()
      Assert.isTrue(registry.has(second))
      Assert.strictEquals(registry.get(second), 42)
    } finally {
      registry.dispose()
    }
  })
})
