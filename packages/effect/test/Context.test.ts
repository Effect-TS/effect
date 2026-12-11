import { describe, it, vi } from "@effect/vitest"
import { assertFalse, assertTrue, deepStrictEqual, strictEqual, throws } from "@effect/vitest/utils"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Option from "effect/Option"
import * as Redactable from "effect/Redactable"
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

  describe("merge", () => {
    const Cached = Context.Reference<number>("ContextTest/MergeCachedOpt", {
      fiberCached: true,
      defaultValue: () => 0
    })
    const largeKeys = Array.from({ length: 12 }, (_, i) => Context.Service<number>(`ContextTest/MergeLarge${i}`))
    const otherKeys = Array.from({ length: 12 }, (_, i) => Context.Service<number>(`ContextTest/MergeOther${i}`))
    const large = Context.makeUnsafe<never>(new Map(largeKeys.map((key, i) => [key.key, i])))
    const largeOther = Context.makeUnsafe<never>(new Map(otherKeys.map((key, i) => [key.key, i])))
    const provided = Context.merge(Context.add(Context.empty(), C, 3), large)
    // Shaped like a context from Effect before 4.2, which uses itself as the
    // cache root and, before 4.1, has no `maxDepth`.
    const legacyContext = (
      entries: ReadonlyArray<[string, unknown]>,
      overlays: ReadonlyArray<[string, unknown]> = [],
      maxDepth?: number
    ): Context.Context<never> => {
      const base = new Map(entries)
      const ctx: any = {
        "~effect/Context": { _Services: (x: never) => x },
        base,
        overlay: overlays.reduce<any>((parent, [key, value]) => ({ key, value, parent }), undefined),
        depth: overlays.length,
        _flat: undefined,
        baseHits: 0,
        maxDepth,
        mapUnsafe: new Map([...entries, ...overlays])
      }
      ctx.cacheRoot = ctx
      return ctx
    }

    it("shares storage on self and contained merges with distinct identity, and handles -0 and undefined", () => {
      const overlaid = Context.add(large, A, 1)
      for (
        const [left, right] of [
          [large, large],
          [overlaid, overlaid],
          [provided, large],
          [overlaid, large]
        ] as const
      ) {
        const merged = Context.merge(left, right)
        assertFalse(merged === left)
        const leftInternals = left as unknown as ContextInternals
        strictEqual((merged as unknown as ContextInternals).base, leftInternals._flat ?? leftInternals.base)
        assertTrue(Context.hasSameCache(left, merged))
        deepStrictEqual([...merged.mapUnsafe], [...left.mapUnsafe])
      }

      const changed = Context.makeUnsafe<never>(
        new Map(largeKeys.map((key, i) => [key.key, i === largeKeys.length - 1 ? -1 : i]))
      )
      const merged = Context.merge(provided, changed)
      deepStrictEqual([...merged.mapUnsafe], [
        [C.key, 3],
        ...largeKeys.map((key, i) => [key.key, i === largeKeys.length - 1 ? -1 : i])
      ])
      strictEqual(Context.getUnsafe(provided, largeKeys[largeKeys.length - 1]), largeKeys.length - 1)

      const zeroBase = Context.makeUnsafe<never>(new Map(largeKeys.map((key) => [key.key, 0])))
      const negZeroBase = Context.makeUnsafe<never>(new Map(largeKeys.map((key) => [key.key, -0])))
      const withNegZero = Context.merge(Context.merge(Context.make(C, 3), zeroBase), negZeroBase)
      assertTrue(Object.is(Context.getUnsafe(withNegZero, largeKeys[0]), -0))

      const Undef = Context.Service<number | undefined>("ContextTest/MergeUndef")
      const withUndef = Context.merge(provided, Context.make(Undef, undefined))
      deepStrictEqual(Context.getOption(withUndef, Undef), Option.some(undefined))
    })

    it("preserves right-hand precedence, key order, and maxDepth for shared-base and overlaid merges", () => {
      // Shadowing left overlay must be overridden by right-hand base value in its original key slot.
      const shadowedLeft = Context.add(large, largeKeys[0], -1).pipe(Context.add(A, 1))
      deepStrictEqual([...Context.merge(shadowedLeft, large).mapUnsafe], [
        ...largeKeys.map((key, i) => [key.key, i]),
        [A.key, 1]
      ])

      // Shared base with overlays on right or both sides.
      const rightOverlay = Context.add(large, A, 1).pipe(Context.add(B, 2))
      deepStrictEqual([...Context.merge(large, rightOverlay).mapUnsafe], [
        ...largeKeys.map((key, i) => [key.key, i]),
        [A.key, 1],
        [B.key, 2]
      ])
      deepStrictEqual([...Context.merge(Context.add(large, A, 99), rightOverlay).mapUnsafe], [
        ...largeKeys.map((key, i) => [key.key, i]),
        [A.key, 1],
        [B.key, 2]
      ])
      deepStrictEqual(
        [...Context.merge(large, Context.add(large, largeKeys[1], -2)).mapUnsafe],
        largeKeys.map((key, i) => [key.key, i === 1 ? -2 : i])
      )

      // Large overlaid `that` (both contained and unrelated bases) keeps right overlay precedence and key order.
      const unrelatedOverlaid = Context.add(largeOther, largeKeys[0], -10).pipe(
        Context.add(otherKeys[0], -20),
        Context.add(A, 1)
      )
      deepStrictEqual([...Context.merge(large, unrelatedOverlaid).mapUnsafe], [
        [largeKeys[0].key, -10],
        ...largeKeys.slice(1).map((key, i) => [key.key, i + 1]),
        [otherKeys[0].key, -20],
        ...otherKeys.slice(1).map((key, i) => [key.key, i + 1]),
        [A.key, 1]
      ])
      deepStrictEqual([...Context.merge(provided, Context.add(large, A, 1)).mapUnsafe], [
        [C.key, 3],
        ...largeKeys.map((key, i) => [key.key, i]),
        [A.key, 1]
      ])

      // Overlay depth limit is respected for shared-base merges.
      const zeroDepth = Context.makeUnsafe<never>(large.mapUnsafe, { maxDepth: 0 })
      const mergedZero = Context.merge(zeroDepth, rightOverlay)
      strictEqual((mergedZero as unknown as { depth: number }).depth, 0)
      deepStrictEqual([...mergedZero.mapUnsafe], [...rightOverlay.mapUnsafe])

      const shallow = Context.makeUnsafe<never>(large.mapUnsafe, { maxDepth: 2 })
      const overflow = Context.merge(Context.add(shallow, C, 3), rightOverlay)
      strictEqual((overflow as unknown as { depth: number }).depth, 0)
      deepStrictEqual([...overflow.mapUnsafe], [
        ...largeKeys.map((key, i) => [key.key, i]),
        [C.key, 3],
        [A.key, 1],
        [B.key, 2]
      ])
    })

    it("invalidates the fiber cache only when a fiber-cached key is added or changed", () => {
      const cached = Context.makeUnsafe<never>(new Map([...large.mapUnsafe, [Cached.key, 7]]))
      assertTrue(Context.hasSameCache(cached, Context.merge(cached, Context.make(Cached, 7))))
      assertFalse(Context.hasSameCache(cached, Context.merge(cached, Context.make(Cached, 8))))
      assertTrue(Context.hasSameCache(large, Context.merge(large, Context.add(large, A, 1))))
      assertFalse(Context.hasSameCache(large, Context.merge(large, Context.add(large, Cached, 1))))
      assertFalse(Context.hasSameCache(large, Context.merge(large, Context.add(largeOther, Cached, 1))))
      const cachedOther = Context.makeUnsafe<never>(new Map([...largeOther.mapUnsafe, [Cached.key, 1]]))
      assertFalse(Context.hasSameCache(large, Context.merge(large, Context.add(cachedOther, A, 1))))
    })

    it.effect.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
      "supports pre-4.2 contexts and allows overwritten services to be collected",
      () =>
        Effect.gen(function*() {
          const S = Context.Service<object>("ContextTest/MergeGc")
          const next = {}
          const [
            refPre42,
            refShared,
            refShadowedSelf,
            refLegacyOverlay,
            mergedPre42,
            mergedShared,
            mergedShadowedSelf,
            mergedLegacyOverlay
          ] = (() => {
            const oldPre42 = {}
            const oldLegacyOverlay = {}
            const oldShared = {}
            const oldShadowed = {}
            const pre42 = legacyContext([[S.key, oldPre42], [A.key, 1]])
            const sharedBase = Context.makeUnsafe<never>(
              new Map<string, unknown>([[S.key, oldShared], ...large.mapUnsafe])
            )
            const shadowed = Context.add(Context.makeUnsafe(new Map([[S.key, oldShadowed], [A.key, 1]])), S, next)
            // Before 4.2, adding a key again pushed another overlay node for it.
            const overlays: Array<[string, unknown]> = [[S.key, oldLegacyOverlay], [S.key, next]]
            const v407 = legacyContext([[A.key, 1]], overlays)
            const v41 = legacyContext([[A.key, 1]], overlays, 8)
            return [
              new WeakRef(oldPre42),
              new WeakRef(oldShared),
              new WeakRef(oldShadowed),
              new WeakRef(oldLegacyOverlay),
              Context.merge(pre42, Context.make(S, next)),
              Context.merge(sharedBase, Context.add(sharedBase, S, next)),
              [
                Context.merge(shadowed, shadowed),
                Context.merge(shadowed, Context.make(S, next)),
                Context.merge(shadowed, Context.make(A, 1))
              ],
              [
                Context.merge(v407, v407),
                Context.merge(v41, v41),
                Context.merge(v407, Context.makeUnsafe((v407 as unknown as ContextInternals).base as any)),
                Context.merge(
                  v41,
                  Context.add(Context.makeUnsafe((v41 as unknown as ContextInternals).base as any), B, 2)
                )
              ]
            ] as const
          })()

          yield* collectGarbage
          strictEqual(refPre42.deref(), undefined)
          strictEqual(refShared.deref(), undefined)
          strictEqual(refShadowedSelf.deref(), undefined)
          strictEqual(Context.getUnsafe(mergedPre42, S), next)
          strictEqual(Context.getUnsafe(mergedPre42, A), 1)
          strictEqual(Context.getUnsafe(mergedShared, S), next)
          for (const merged of mergedShadowedSelf) strictEqual(Context.getUnsafe(merged, S), next)
          strictEqual(refLegacyOverlay.deref(), undefined)
          for (const merged of mergedLegacyOverlay) {
            strictEqual(Context.getUnsafe(merged, S), next)
            strictEqual(Context.getUnsafe(merged, A), 1)
          }
          strictEqual(Context.getUnsafe(mergedLegacyOverlay[3], B), 2)

          // Contexts derived from or reusing a pre-4.2 context without maxDepth still rebase at the default limit (8).
          const legacy = legacyContext([[A.key, 1]])
          // Before 4.0 left beta, a context held only `mapUnsafe`, and a draft
          // from `mutate` was updated in place.
          const draft = new Map([[B.key, 2]])
          const beta: Context.Context<never> = {
            "~effect/Context": { _Services: (x: never) => x },
            mapUnsafe: draft,
            mutable: true
          } as any
          const merged = [
            Context.merge(Context.make(A, 1), beta),
            Context.merge(beta, Context.make(A, 1)),
            Context.merge(beta, Context.empty()),
            Context.merge(Context.empty(), beta)
          ]
          draft.set(B.key, 3)
          deepStrictEqual(merged.map((ctx) => Context.getUnsafe(ctx, B)), [2, 2, 2, 2])
          deepStrictEqual([...merged[0].mapUnsafe], [[A.key, 1], [B.key, 2]])
          deepStrictEqual([...merged[1].mapUnsafe], [[B.key, 2], [A.key, 1]])
          // Empty merges return the operand, so `Effect.updateContext` keeps
          // services added to it in an enclosing scope.
          strictEqual(Context.merge(Context.empty(), legacy), legacy)
          strictEqual(Context.merge(legacy, Context.empty()), legacy)
          for (
            const start of [
              mergedPre42,
              Context.merge(legacy, legacy),
              Context.merge(legacy, Context.make(A, 1)),
              Context.merge(legacy, Context.empty())
            ]
          ) {
            let derived: Context.Context<never> = start
            for (let i = 0; i < 9; i++) {
              derived = Context.add(derived, Context.Service<number>(`ContextTest/Pre42Depth${i}`), i)
            }
            strictEqual((derived as unknown as { depth: number }).depth, 0)
          }
        })
    )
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
