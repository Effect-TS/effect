import { describe, it, vi } from "@effect/vitest"
import { assertFalse, assertTrue, deepStrictEqual, strictEqual, throws } from "@effect/vitest/utils"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Option from "effect/Option"
import * as Redactable from "effect/Redactable"
import * as fc from "fast-check"
import { collectGarbage } from "./utils/gc.ts"

interface ContextInternals {
  readonly _flat: unknown
  readonly base: unknown
  readonly overlay: unknown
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
    const Cached = Context.Reference<unknown>("ContextTest/MergeFuzzCached", {
      fiberCached: true,
      defaultValue: () => "default"
    })
    const keys = [...Array.from({ length: 24 }, (_, i) => `ContextTest/MergeFuzz${i}`), Cached.key]

    interface Recipe {
      readonly base: ReadonlyArray<readonly [string, unknown]>
      readonly maxDepth: number
      readonly adds: ReadonlyArray<readonly [string, unknown]>
      readonly warm: boolean
      readonly lookups: number
    }

    const entry = fc.tuple(fc.constantFrom(...keys), fc.oneof(fc.integer(), fc.constantFrom(undefined, 0, -0, NaN)))
    const recipe: fc.Arbitrary<Recipe> = fc.record({
      base: fc.oneof(fc.constant([]), fc.array(entry, { maxLength: 24 })),
      maxDepth: fc.oneof(fc.constant(8), fc.constant(0), fc.integer({ min: 1, max: 12 })),
      adds: fc.array(entry, { maxLength: 12 }),
      // Caches a flattened map (`_flat`) on the context.
      warm: fc.boolean(),
      // Base fall-throughs flatten an overlay context in place.
      lookups: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 30 }))
    })

    const extend = (context: Context.Context<never>, recipe: Recipe): Context.Context<never> => {
      for (const [key, value] of recipe.adds) context = Context.addUnsafe(context, key, value)
      if (recipe.warm) void context.mapUnsafe
      for (let i = 0; i < recipe.lookups; i++) Context.getOption(context, Context.Service(keys[i % keys.length]))
      return context
    }
    const build = (recipe: Recipe) =>
      extend(Context.makeUnsafe(new Map(recipe.base), { maxDepth: recipe.maxDepth }), recipe)
    const model = (recipe: Recipe, map = new Map(recipe.base)) => {
      for (const [key, value] of recipe.adds) map.set(key, value)
      return map
    }

    const assertMerge = (
      self: Context.Context<never>,
      that: Context.Context<never>,
      selfModel: Map<string, unknown>,
      thatModel: Map<string, unknown>
    ) => {
      const expected = new Map(selfModel)
      thatModel.forEach((value, key) => expected.set(key, value))
      const merged = Context.merge(self, that)
      // Read through lookups before materializing, so overlay reads are covered.
      for (const key of keys) {
        const option = Context.getOption(merged, Context.Service(key))
        if (expected.has(key)) deepStrictEqual(option, Option.some(expected.get(key)))
        else if (key === Cached.key) strictEqual(Context.get(merged, Cached), "default")
        else strictEqual(option._tag, "None")
      }
      deepStrictEqual([...merged.mapUnsafe], [...expected])
      deepStrictEqual([...self.mapUnsafe], [...selfModel])
      deepStrictEqual([...that.mapUnsafe], [...thatModel])
      return merged
    }

    it("matches a naive merge of the materialized maps", () => {
      fc.assert(
        fc.property(recipe, recipe, (left, right) => {
          assertMerge(build(left), build(right), model(left), model(right))
        }),
        { numRuns: 2000 }
      )
    })

    it("matches a naive merge when that shares the base of self", () => {
      fc.assert(
        fc.property(recipe, recipe, (left, right) => {
          const self = build({ ...left, adds: [], warm: false, lookups: 0 })
          const that = extend(self, right)
          assertMerge(self, that, model({ ...left, adds: [] }), model(right, new Map(left.base)))
          assertMerge(that, self, model(right, new Map(left.base)), model({ ...left, adds: [] }))
        }),
        { numRuns: 1000 }
      )
    })

    it("matches a naive merge of a context with itself", () => {
      fc.assert(
        fc.property(recipe, (r) => {
          const self = build(r)
          const merged = assertMerge(self, self, model(r), model(r))
          if ((self as any).overlay === undefined) strictEqual(merged, self)
        }),
        { numRuns: 500 }
      )
    })

    const internals = (context: Context.Context<never>) => context as any as ContextInternals
    const large = Context.makeUnsafe<never>(
      new Map(Array.from({ length: 200 }, (_, i) => [`ContextTest/MergeLarge${i}`, i]))
    )
    const largeOther = Context.makeUnsafe<never>(
      new Map(Array.from({ length: 200 }, (_, i) => [`ContextTest/MergeOther${i}`, i]))
    )
    // What a fiber runs with once the large context is provided to it
    const provided = Context.merge(Context.add(Context.empty(), C, 3), large)

    it("returns self for self, empty, and contained merges", () => {
      strictEqual(Context.merge(large, large), large)
      strictEqual(Context.merge(large, Context.empty()), large)
      strictEqual(Context.merge(Context.empty(), large), large)
      strictEqual(Context.merge(provided, large), provided)
    })

    it("shares the map of self for small merges", () => {
      const small = Context.make(A, 1).pipe(Context.add(B, 2))
      const overlayOnly = Context.add(Context.empty(), A, 1)
      // Overlays that shadow base keys do not count twice toward `maxDepth`.
      const shadowed = Array.from({ length: 5 }, (_, i) => Context.Service<number>(`ContextTest/MergeShadow${i}`))
      let shadowing = Context.makeUnsafe<never>(new Map(shadowed.map((key, i) => [key.key, i])))
      for (let i = 0; i < 4; i++) shadowing = Context.add(shadowing, shadowed[i], 10 + i)
      for (const that of [small, overlayOnly, shadowing]) {
        strictEqual(internals(Context.merge(large, that)).base, large.mapUnsafe)
      }
    })

    it("merges an overlaid context with itself through its cached flat map", () => {
      // `Stream.toPull` provides the context it captured on every pull.
      const self = Context.add(large, A, 1)
      const merged = Context.merge(self, self)
      strictEqual(internals(merged).overlay, undefined)
      strictEqual(internals(merged).base, internals(self)._flat)
      strictEqual(internals(Context.merge(self, self)).base, internals(merged).base)
      deepStrictEqual([...merged.mapUnsafe], [...self.mapUnsafe])
      assertTrue(Context.hasSameCache(self, merged))
    })

    it("returns only flat contexts from shortcuts", () => {
      // Lookups that miss walk every overlay and never flatten the chain, so a
      // merge that used to copy must not return an overlay context instead.
      const derived = Context.add(large, A, 1).pipe(Context.add(B, 2))
      for (const [self, that] of [[derived, derived], [large, derived], [derived, large]] as const) {
        const merged = Context.merge(self, that)
        strictEqual(internals(merged).overlay, undefined)
        strictEqual(merged.mapUnsafe.size, 202)
      }
    })

    it("flattens a small that once across merges", () => {
      const that = Context.add(Context.make(A, 1), B, 2)
      Context.merge(large, that)
      const flat = internals(that)._flat
      assertTrue(flat instanceof Map)
      Context.merge(large, that)
      strictEqual(internals(that)._flat, flat)
    })

    it("does not flatten a large overlaid that", () => {
      const cases = [
        [large, Context.add(largeOther, B, 2), 401],
        [Context.add(large, B, 2), Context.add(largeOther, C, 3), 402],
        [large, Context.add(large, A, 1), 201]
      ] as const
      for (const [self, that, size] of cases) {
        const merged = Context.merge(self, that)
        strictEqual(internals(that)._flat, undefined)
        strictEqual(merged.mapUnsafe.size, size)
      }
    })

    it("copies self from the first service of that which differs", () => {
      const changed = Context.makeUnsafe<never>(
        new Map([...large.mapUnsafe].map(([key, value], i) => [key, i === 199 ? -1 : value]))
      )
      const merged = Context.merge(provided, changed)
      strictEqual(merged.mapUnsafe.get("ContextTest/MergeLarge199"), -1)
      strictEqual(merged.mapUnsafe.get(C.key), 3)
      strictEqual(provided.mapUnsafe.get("ContextTest/MergeLarge199"), 199)
      // `-0` is not mistaken for an unchanged `0`.
      const zeros = Context.makeUnsafe<never>(new Map([...large.mapUnsafe].map(([key]) => [key, 0])))
      const negativeZeros = Context.makeUnsafe<never>(new Map([...large.mapUnsafe].map(([key]) => [key, -0])))
      const zeroed = Context.merge(Context.merge(Context.add(Context.empty(), C, 3), zeros), negativeZeros)
      assertTrue(Object.is(zeroed.mapUnsafe.get("ContextTest/MergeLarge0"), -0))
      // An `undefined` service is not mistaken for an absent one.
      const absent = Context.makeUnsafe<never>(new Map([["ContextTest/MergeAbsent", undefined]]))
      const self = Context.merge(large, Context.makeUnsafe<never>(new Map([[C.key, 3]])))
      assertTrue(Context.merge(self, absent).mapUnsafe.has("ContextTest/MergeAbsent"))
    })

    it("keeps the fiber cache of self unless that adds a fiber-cached key", () => {
      const left = Context.make(A, 1)
      assertTrue(Context.hasSameCache(left, Context.merge(left, Context.add(Context.empty(), B, 2))))
      assertFalse(Context.hasSameCache(left, Context.merge(left, Context.add(Context.empty(), Cached, 2))))
      assertFalse(Context.hasSameCache(large, Context.merge(large, Context.add(largeOther, Cached, 2))))
      // A fiber-cached service that `self` already holds unchanged keeps the cache.
      const cached = Context.makeUnsafe<never>(new Map([...large.mapUnsafe, [Cached.key, 7]]))
      assertTrue(Context.hasSameCache(cached, Context.merge(cached, Context.make(Cached, 7))))
      assertFalse(Context.hasSameCache(cached, Context.merge(cached, Context.make(Cached, 8))))
    })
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
