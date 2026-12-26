import { describe, it, vi } from "@effect/vitest"
import { assertFalse, assertTrue, deepStrictEqual, strictEqual, throws } from "@effect/vitest/utils"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Redactable from "effect/Redactable"
import * as Scope from "effect/Scope"
import { collectGarbage } from "./utils/gc.ts"

interface ContextInternals {
  readonly _flat: unknown
  readonly base: unknown
}

describe("Context", () => {
  const A = Context.Service<number>("ContextTest/A")
  const B = Context.Service<number>("ContextTest/B")
  const C = Context.Service<number>("ContextTest/C")

  it("keeps the source immutable across additions", () => {
    const source = Context.make(A, 1)
    const result = Context.add(source, B, 2)

    deepStrictEqual([...source.mapUnsafe], [[A.key, 1]])
    deepStrictEqual([...result.mapUnsafe], [[A.key, 1], [B.key, 2]])
  })

  it("removes a service with addOrOmit", () => {
    const context = Context.make(A, 1).pipe(Context.addOrOmit(A, Option.none()))

    assertTrue(Context.getOption(context, A)._tag === "None")
  })

  it("preserves Map insertion order for replacements and appends", () => {
    const Ref = Context.Reference<number>("ContextTest/OrderRef", { defaultValue: () => 0 })
    const context = Context.empty().pipe(
      Context.add(A, 1),
      Context.add(Ref, 2),
      Context.add(B, 3),
      Context.add(A, 4),
      Context.add(C, 5)
    )

    deepStrictEqual([...context.mapUnsafe], [
      [A.key, 4],
      [Ref.key, 2],
      [B.key, 3],
      [C.key, 5]
    ])
  })

  it("invalidates the fiber cache only for opted-in keys", () => {
    const Cached = Context.Service<number>("ContextTest/Cached", { fiberCached: true })
    class CachedClass extends Context.Service<CachedClass, number>()("ContextTest/CachedClass", {
      fiberCached: true
    }) {}
    const Ref = Context.Reference<number>("ContextTest/Ref", { defaultValue: () => 0 })
    const CachedRef = Context.Reference<number>("ContextTest/CachedRef", {
      fiberCached: true,
      defaultValue: () => 0
    })

    const source = Context.make(A, 1)
    assertTrue(Context.hasSameCache(source, Context.add(source, B, 1)))
    assertTrue(Context.hasSameCache(source, Context.add(source, Ref, 1)))
    assertFalse(Context.hasSameCache(source, Context.add(source, CachedRef, 1)))
    const context = source.pipe(
      Context.add(Cached, 2),
      Context.add(CachedClass, 3)
    )

    strictEqual(Context.get(context, Cached), 2)
    strictEqual(Context.get(context, CachedClass), 3)
    assertTrue(Context.getOption(source, Cached)._tag === "None")

    const replaced = Context.add(context, Cached, 4)
    strictEqual(Context.get(replaced, Cached), 4)
    strictEqual(Context.get(context, Cached), 2)

    deepStrictEqual([...replaced.mapUnsafe], [
      [A.key, 1],
      [Cached.key, 4],
      [CachedClass.key, 3]
    ])
    deepStrictEqual([...Context.omit(Cached)(replaced).mapUnsafe], [
      [A.key, 1],
      [CachedClass.key, 3]
    ])
  })

  it("supports the Redactable fallback context", () => {
    const Cached = Context.Service<number>("ContextTest/RedactableCached", { fiberCached: true })
    const context = Redactable.getRedacted({
      [Redactable.symbolRedactable](context: Context.Context<never>) {
        return context
      }
    }) as Context.Context<never>

    strictEqual(context.mapUnsafe.size, 0)
    assertTrue(Context.getOption(context, Cached)._tag === "None")

    const added = Context.add(context, Cached, 1)
    strictEqual(Context.get(added, Cached), 1)
    strictEqual(context.mapUnsafe.size, 0)
  })

  it("distinguishes an undefined service from an absent service", () => {
    const Undefined = Context.Service<number | undefined>("ContextTest/Undefined", { fiberCached: true })
    const Missing = Context.Service<undefined>("ContextTest/Missing")
    const Ref = Context.Reference<string | undefined>("ContextTest/UndefinedRef", {
      defaultValue: () => "default",
      fiberCached: true
    })
    const context = Context.make(Undefined, 1).pipe(Context.add(Undefined, undefined), Context.add(Ref, undefined))

    assertTrue(Context.getOption(context, Undefined)._tag === "Some")
    assertTrue(Context.getOption(context, Missing)._tag === "None")
    strictEqual(Context.getUnsafe(context, Undefined), undefined)
    strictEqual(Context.getOrElse(context, Undefined, () => 1), undefined)
    deepStrictEqual(Context.getOption(context, Ref), Option.some(undefined))
    deepStrictEqual([...Context.pick(Undefined)(context).mapUnsafe], [[Undefined.key, undefined]])
    deepStrictEqual([...Context.pick(Missing)(context).mapUnsafe], [])
    strictEqual(Context.get(context, Ref), undefined)
  })

  it("exposes the key of a missing service on the thrown defect", () => {
    const Database = Context.Service<{ query: (sql: string) => string }>("Database")

    throws(() => Context.getUnsafe(Context.empty(), Database), (error) => {
      assertTrue(Context.isServiceNotFoundError(error))
      strictEqual(error.key, "Database")
      strictEqual(error.message, "Service not found: Database")
    })
    assertFalse(Context.isServiceNotFoundError(new Error("Service not found: Database")))
  })

  it("reads services and reference defaults from contexts built by another copy of effect", async () => {
    vi.resetModules()
    const OtherContext: typeof Context = await import("effect/Context")
    const Ref = Context.Reference<string>("ContextTest/OtherCopyRef", { defaultValue: () => "default" })
    const context = OtherContext.add(OtherContext.empty(), A, 1)

    strictEqual(Context.get(context, A), 1)
    strictEqual(Context.get(context, Ref), "default")
  })

  it("bounds deep overlay chains without changing values or order", () => {
    const keys = Array.from({ length: 20 }, (_, i) => Context.Service<number>(`ContextTest/Deep${i}`))
    let context = Context.empty()
    for (let i = 0; i < keys.length; i++) {
      context = Context.add(context, keys[i], i)
    }

    strictEqual(context.mapUnsafe.size, 20)
    deepStrictEqual([...context.mapUnsafe.keys()], keys.map((key) => key.key))
    for (let i = 0; i < keys.length; i++) {
      strictEqual(Context.getUnsafe(context, keys[i]), i)
    }
    // Rebasing on ordinary keys must not invalidate fiber caches
    assertTrue(Context.hasSameCache(Context.empty(), context))
  })

  it("rebases a shadowing overlay chain from a cold or warm parent", () => {
    const keys = Array.from({ length: 8 }, (_, i) => Context.Service<number>(`ContextTest/Rebase${i}`))
    const base = Context.make(A, 1).pipe(Context.add(B, 2))
    const flat = Context.makeUnsafe<never>(new Map(base.mapUnsafe))
    // Build a depth-8 chain so the next add rebases.
    let parent = Context.add(flat, A, 10)
    for (let i = 0; i < 7; i++) {
      parent = Context.add(parent, keys[i], i)
    }
    const expected = [[A.key, 10], [B.key, 2], ...keys.slice(0, 7).map((key, i) => [key.key, i]), [C.key, 3]]

    const cold = Context.add(parent, C, 3)
    deepStrictEqual([...cold.mapUnsafe], expected)

    const parentEntries = [...parent.mapUnsafe]
    const warm = Context.add(parent, C, 3)
    deepStrictEqual([...warm.mapUnsafe], expected)
    deepStrictEqual([...parent.mapUnsafe], parentEntries)
    strictEqual(Context.getOption(parent, C)._tag, "None")
  })

  it("rebases a large base without warming the pre-rebase context's flat cache", () => {
    const baseSize = 50
    const baseKeys = Array.from({ length: baseSize }, (_, i) => Context.Service<number>(`ContextTest/Rebase${i}`))
    const base = Context.makeUnsafe(new Map(baseKeys.map((key, i) => [key.key, i])))
    const pushKeys = Array.from({ length: 9 }, (_, i) => Context.Service<number>(`ContextTest/Push${i}`))

    let preRebase: Context.Context<never> = base
    for (let i = 0; i < pushKeys.length - 1; i++) {
      preRebase = Context.add(preRebase, pushKeys[i], i)
    }
    const context = Context.add(preRebase, pushKeys[pushKeys.length - 1], pushKeys.length - 1)

    strictEqual((preRebase as any as ContextInternals)._flat, undefined)

    strictEqual(context.mapUnsafe.size, baseSize + pushKeys.length)
    for (let i = 0; i < baseKeys.length; i++) {
      strictEqual(Context.getUnsafe(context, baseKeys[i]), i)
    }
    for (let i = 0; i < pushKeys.length; i++) {
      strictEqual(Context.getUnsafe(context, pushKeys[i]), i)
    }
  })

  it("inherits maxDepth across additions, rebases, and merge", () => {
    // Depth has no public accessor; inspect rebase boundaries, not policy storage.
    let context = Context.makeUnsafe(new Map(), { maxDepth: 2 })
    for (let cycle = 0; cycle < 2; cycle++) {
      context = Context.add(context, A, 1).pipe(Context.add(B, 2))
      strictEqual((context as unknown as { depth: number }).depth, 2)
      context = Context.add(context, C, 3)
      strictEqual((context as unknown as { depth: number }).depth, 0)
    }

    context = Context.merge(context, Context.make(A, 4)).pipe(
      Context.add(B, 5),
      Context.add(C, 6),
      Context.add(A, 7)
    )
    strictEqual((context as unknown as { depth: number }).depth, 0)
  })

  it("merges a small context without copying the left-hand map", () => {
    const Cached = Context.Reference<number>("ContextTest/MergeCached", { fiberCached: true, defaultValue: () => 0 })
    const base = new Map([[A.key, 1]])
    const left = Context.makeUnsafe<never>(base)

    strictEqual((Context.merge(left, Context.make(B, 2)) as unknown as ContextInternals).base, base)
    const replaced = Context.merge(Context.add(left, B, 2), Context.make(B, 3))
    strictEqual((replaced as unknown as ContextInternals).base, base)
    deepStrictEqual([...replaced.mapUnsafe], [[A.key, 1], [B.key, 3]])
    assertTrue(Context.hasSameCache(left, replaced))
    assertFalse(Context.hasSameCache(left, Context.merge(left, Context.make(Cached, 1))))
    const shallow = Context.makeUnsafe<never>(base, { maxDepth: 1 })
    const overflow = Context.merge(shallow, Context.make(B, 2).pipe(Context.add(Cached, 1)))
    assertFalse(Context.hasSameCache(shallow, overflow))
    const baseHit = Context.merge(left, Context.make(A, 2).pipe(Context.add(Cached, 1)))
    assertFalse(Context.hasSameCache(left, baseHit))
  })

  it("merges a context derived from the left-hand side without copying", () => {
    const Cached = Context.Service<number>("ContextTest/MergeStale", { fiberCached: true })
    const base = new Map([[A.key, 1], [B.key, 2]])
    const left = Context.makeUnsafe<never>(base)
    const same = Context.merge(left, left)
    const extended = Context.merge(left, Context.add(left, A, 2))

    strictEqual((same as unknown as ContextInternals).base, base)
    strictEqual((extended as unknown as ContextInternals).base, base)
    deepStrictEqual([...same.mapUnsafe], [[A.key, 1], [B.key, 2]])
    deepStrictEqual([...extended.mapUnsafe], [[A.key, 2], [B.key, 2]])

    // Older copies use the context as its own root and may not know every fiber-cached key
    const legacy = Context.makeUnsafe<never>(base)
    Object.assign(legacy, { cacheRoot: legacy })
    assertTrue((Context.merge(legacy, legacy) as unknown as ContextInternals).base !== base)

    const stale = Object.assign(Context.add(left, Cached, 2), {
      cacheRoot: (left as unknown as { cacheRoot: unknown }).cacheRoot
    })
    assertFalse(Context.hasSameCache(left, Context.merge(left, stale)))
    assertFalse(Context.hasSameCache(left, Context.merge(stale, stale)))
  })

  it("merges divergent overlays over a shared large base without copying", () => {
    const Cached = Context.Service<number>("ContextTest/MergeSiblingCached", { fiberCached: true })
    const baseKeys = Array.from({ length: 12 }, (_, i) => Context.Service<number>(`ContextTest/SiblingBase${i}`))
    const extraKeys = Array.from({ length: 10 }, (_, i) => Context.Service<number>(`ContextTest/SiblingExtra${i}`))
    const base = new Map(baseKeys.map((key, i) => [key.key, i]))
    const root = Context.makeUnsafe<never>(base)

    // Both sides add distinct services, override a shared extra key, and shadow base keys differently
    const left = root.pipe(
      Context.add(extraKeys[0], 100),
      Context.add(baseKeys[1], 101),
      Context.add(extraKeys[1], 102),
      Context.add(baseKeys[2], 103)
    )
    const right = root.pipe(
      Context.add(extraKeys[2], 200),
      Context.add(extraKeys[0], 201),
      Context.add(baseKeys[2], 202),
      Context.add(baseKeys[3], 203)
    )

    const merged = Context.merge(left, right)
    strictEqual((merged as unknown as ContextInternals).base, base)
    assertFalse(Context.hasSameCache(left, merged))
    assertFalse(Context.hasSameCache(right, merged))

    // Exact key order & value parity with full-map merge:
    // baseKeys[1] reverts to base value (1), baseKeys[2] & baseKeys[3] take right's overrides,
    // extraKeys[0] keeps left's position with right's value, followed by extraKeys[1] then extraKeys[2].
    const expected = new Map(left.mapUnsafe)
    right.mapUnsafe.forEach((value, key) => expected.set(key, value))
    deepStrictEqual([...merged.mapUnsafe], [...expected])

    // When `left` only shadows a base key and `right` is the unshadowed base, overlay empties cleanly
    const reverted = Context.merge(Context.add(root, baseKeys[0], 999), root)
    strictEqual((reverted as unknown as ContextInternals).base, base)
    assertTrue(reverted !== root)
    deepStrictEqual([...reverted.mapUnsafe], [...base])

    // Exceeding maxDepth falls back to copying
    let leftMany = root
    let rightMany = root
    for (let i = 0; i < 5; i++) {
      leftMany = Context.add(leftMany, extraKeys[i], i)
      rightMany = Context.add(rightMany, extraKeys[i + 5], i + 5)
    }
    const overflow = Context.merge(leftMany, rightMany)
    assertTrue((overflow as unknown as ContextInternals).base !== base)
    strictEqual(overflow.mapUnsafe.size, base.size + 10)

    // Legacy contexts on either side fall back to copying
    const legacyLeft = Object.assign(Context.add(root, extraKeys[0], 1), {})
    Object.assign(legacyLeft, { cacheRoot: legacyLeft })
    const normalRight = Context.add(root, extraKeys[1], 2)
    assertTrue((Context.merge(legacyLeft, normalRight) as unknown as ContextInternals).base !== base)

    const legacyRight = Object.assign(Context.add(root, extraKeys[1], 2), {})
    Object.assign(legacyRight, { cacheRoot: legacyRight })
    assertTrue(
      (Context.merge(Context.add(root, extraKeys[0], 1), legacyRight) as unknown as ContextInternals).base !== base
    )

    // Stale fiber cache roots are not reused
    const staleRight = Object.assign(Context.add(root, Cached, 7), {
      cacheRoot: (root as unknown as { cacheRoot: unknown }).cacheRoot
    })
    assertFalse(Context.hasSameCache(root, Context.merge(Context.add(root, extraKeys[0], 1), staleRight)))

    // Small bases (<= maxDepth) keep empty-merge reference identity
    const smallLeft = Context.add(Context.empty(), A, 1)
    strictEqual(Context.merge(smallLeft, Context.empty()), smallLeft)
  })

  it("does not copy a large base map when closing a scope from another fiber", () => {
    const baseKeys = Array.from({ length: 20 }, (_, i) => Context.Service<number>(`ContextTest/ScopeClose${i}`))
    let copies = 0
    class CountingMap extends Map<string, any> {
      override [Symbol.iterator](): MapIterator<[string, any]> {
        copies++
        return super[Symbol.iterator]()
      }
    }
    const base = new CountingMap(baseKeys.map((key, i) => [key.key, i]))
    const services = Context.makeUnsafe<never>(base)
    const run = Effect.runSyncWith(services)
    const resource = Effect.acquireRelease(Effect.void, () => Effect.sync(() => {}))

    const scope = Scope.makeUnsafe()
    run(Scope.provide(resource, scope))
    copies = 0
    run(Scope.close(scope, Exit.void))

    strictEqual(copies, 0)
  })

  it.effect.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
    "merge does not retain a replaced service",
    () =>
      Effect.gen(function*() {
        const S = Context.Service<object>("ContextTest/Replaced")
        const next = {}
        const [ref, merged] = (() => {
          const old = {}
          return [new WeakRef(old), Context.merge(Context.make(S, old), Context.make(S, next))] as const
        })()
        yield* collectGarbage
        strictEqual(ref.deref(), undefined)
        strictEqual(Context.getUnsafe(merged, S), next)
      })
  )

  it("keeps maxDepth when picking zero or one key", () => {
    const source = Context.makeUnsafe(new Map([[A.key, 1]]), { maxDepth: 2 })
    for (let context of [Context.pick()(source), Context.pick(A)(source)]) {
      context = Context.add(context, B, 2).pipe(Context.add(C, 3))
      strictEqual((context as unknown as { depth: number }).depth, 2)
      context = Context.add(context, A, 4)
      strictEqual((context as unknown as { depth: number }).depth, 0)
    }
  })

  it("uses depth 8 by default, for invalid options, and after mergeAll", () => {
    const contexts = [
      Context.makeUnsafe(new Map()),
      ...[NaN, -1, 1.5, Infinity].map((maxDepth) => Context.makeUnsafe(new Map(), { maxDepth })),
      Context.mergeAll(
        Context.makeUnsafe(new Map([[A.key, 1]]), { maxDepth: 2 }),
        Context.makeUnsafe(new Map([[B.key, 2]]), { maxDepth: 32 })
      )
    ]
    for (let context of contexts) {
      for (let i = 0; i < 8; i++) {
        context = Context.add(context, Context.Service<number>(`ContextTest/Depth${i}`), i)
      }
      strictEqual((context as unknown as { depth: number }).depth, 8)
      context = Context.add(context, B, 8)
      strictEqual((context as unknown as { depth: number }).depth, 0)
    }
  })

  it("reuses the overlay slot when an overlaid key is added again", () => {
    const context = Context.makeUnsafe<never>(new Map(), { maxDepth: 1 }).pipe(
      Context.add(A, 1),
      Context.add(A, 2)
    )
    strictEqual((context as unknown as { depth: number }).depth, 1)
  })

  it("flattens after repeated base fall-throughs", () => {
    const context = Context.make(A, 1).pipe(Context.add(B, 2))
    const impl = context as any

    for (let i = 0; i < 7; i++) {
      strictEqual(Context.getUnsafe(context, A), 1)
    }
    strictEqual(impl._flat, undefined)

    strictEqual(Context.getUnsafe(context, A), 1)
    assertTrue(impl._flat instanceof Map)
    strictEqual(impl.overlay, undefined)
    strictEqual(impl.depth, 0)
    // The flattened context reads the former overlay entries from its base
    strictEqual(Context.getUnsafe(context, B), 2)
    assertTrue(Option.isNone(Context.getOption(context, C)))

    const added = Context.add(context, C, 3) as any
    strictEqual(added._flat, undefined)
    strictEqual(added.baseHits, 0)
  })

  it("defers flattening a large base until enough base hits", () => {
    const keys = Array.from({ length: 32 }, (_, i) => Context.Service<number>(`ContextTest/Large${i}`))
    const base = Context.makeUnsafe(new Map(keys.map((key, i) => [key.key, i])))
    const context = Context.add(base, A, -1)
    const impl = context as any

    for (let i = 0; i < 8; i++) {
      strictEqual(Context.getUnsafe(context, keys[0]), 0)
    }
    strictEqual(impl._flat, undefined)
    strictEqual(impl.base, base.mapUnsafe)
    strictEqual(Context.getUnsafe(context, A), -1)
    assertTrue(Option.isNone(Context.getOption(context, B)))
    strictEqual(impl.baseHits, 8)

    for (let i = 8; i < 31; i++) {
      strictEqual(Context.getUnsafe(context, keys[i]), i)
    }
    strictEqual(impl._flat, undefined)
    strictEqual(impl.base, base.mapUnsafe)

    strictEqual(Context.getUnsafe(context, keys[31]), 31)
    assertTrue(impl._flat instanceof Map)
    strictEqual(impl.overlay, undefined)
    strictEqual(impl.baseHits, 32)
    strictEqual(Context.getUnsafe(context, A), -1)
    strictEqual(Context.getUnsafe(context, keys[0]), 0)
  })

  it("supports the ReadonlyMap surface through mapUnsafe", () => {
    const context = Context.make(A, 1).pipe(Context.add(B, 2))
    const visited: Array<[string, number]> = []
    context.mapUnsafe.forEach((value, key) => visited.push([key, value]))

    strictEqual(context.mapUnsafe.size, 2)
    assertTrue(context.mapUnsafe.has(A.key))
    strictEqual(context.mapUnsafe.get(B.key), 2)
    deepStrictEqual([...context.mapUnsafe.keys()], [A.key, B.key])
    deepStrictEqual([...context.mapUnsafe.values()], [1, 2])
    deepStrictEqual([...context.mapUnsafe.entries()], [[A.key, 1], [B.key, 2]])
    deepStrictEqual(visited, [[A.key, 1], [B.key, 2]])
  })

  it("supports equality and JSON materialization", () => {
    const left = Context.make(A, 1).pipe(Context.add(B, 2))
    const right = Context.makeUnsafe(new Map([[A.key, 1], [B.key, 2]]))

    assertTrue(Equal.equals(left, right))
    assertFalse(Equal.equals(left, Context.make(A, 2)))
    deepStrictEqual(left.toJSON(), {
      _id: "Context",
      services: [{ key: A.key, value: 1 }, { key: B.key, value: 2 }]
    })
  })

  it("merges with right bias and preserves empty operand identity", () => {
    const left = Context.make(A, 1).pipe(Context.add(B, 2))
    const right = Context.make(A, 3).pipe(Context.add(C, 4))
    const merged = Context.merge(left, right)

    strictEqual(Context.merge(Context.empty(), left), left)
    strictEqual(Context.merge(left, Context.empty()), left)
    deepStrictEqual([...merged.mapUnsafe], [[A.key, 3], [B.key, 2], [C.key, 4]])
  })

  it("pick and omit preserve services and source ordering", () => {
    const source = Context.make(A, 1).pipe(Context.add(B, 2), Context.add(C, 0), Context.add(C, 3))

    const impl = source as any as ContextInternals
    strictEqual(impl._flat, undefined)
    const empty = Context.pick()(source)
    strictEqual(impl._flat, undefined)
    const picked = Context.pick(C)(source)
    strictEqual(impl._flat, undefined)
    deepStrictEqual([...picked.mapUnsafe], [[C.key, 3]])
    deepStrictEqual([...empty.mapUnsafe], [])
    assertFalse(Context.hasSameCache(source, picked))
    assertFalse(Context.hasSameCache(source, empty))
    deepStrictEqual([...source.mapUnsafe], [[A.key, 1], [B.key, 2], [C.key, 3]])
    deepStrictEqual([...Context.pick(C, A)(source).mapUnsafe], [[A.key, 1], [C.key, 3]])
    deepStrictEqual([...Context.omit(B)(source).mapUnsafe], [[A.key, 1], [C.key, 3]])
  })

  it("resolves reference defaults lazily and caches them", () => {
    let calls = 0
    const Ref = Context.Reference<object>("ContextTest/LazyRef", {
      defaultValue: () => {
        calls++
        return {}
      }
    })
    const context = Context.empty()
    deepStrictEqual([...Context.pick(Ref)(context).mapUnsafe], [])

    strictEqual(calls, 0)
    const first = Context.get(context, Ref)
    strictEqual(calls, 1)
    strictEqual(Context.get(context, Ref), first)
    strictEqual(calls, 1)
  })

  it("retains the makeUnsafe input map", () => {
    const map = new Map([[A.key, 1]])
    const context = Context.makeUnsafe(map)

    strictEqual(context.mapUnsafe, map)
  })
})
