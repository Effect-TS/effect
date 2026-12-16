import { describe, it, vi } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Option from "effect/Option"
import * as Redactable from "effect/Redactable"
import { Assert } from "effect/testing"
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

    Assert.equals([...source.mapUnsafe], [[A.key, 1]])
    Assert.equals([...result.mapUnsafe], [[A.key, 1], [B.key, 2]])
  })

  it("removes a service with addOrOmit", () => {
    const context = Context.make(A, 1).pipe(Context.addOrOmit(A, Option.none()))

    Assert.isTrue(Context.getOption(context, A)._tag === "None")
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

    Assert.equals([...context.mapUnsafe], [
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
    Assert.isTrue(Context.hasSameCache(source, Context.add(source, B, 1)))
    Assert.isTrue(Context.hasSameCache(source, Context.add(source, Ref, 1)))
    Assert.isFalse(Context.hasSameCache(source, Context.add(source, CachedRef, 1)))
    const context = source.pipe(
      Context.add(Cached, 2),
      Context.add(CachedClass, 3)
    )

    Assert.strictEquals(Context.get(context, Cached), 2)
    Assert.strictEquals(Context.get(context, CachedClass), 3)
    Assert.isTrue(Context.getOption(source, Cached)._tag === "None")

    const replaced = Context.add(context, Cached, 4)
    Assert.strictEquals(Context.get(replaced, Cached), 4)
    Assert.strictEquals(Context.get(context, Cached), 2)

    Assert.equals([...replaced.mapUnsafe], [
      [A.key, 1],
      [Cached.key, 4],
      [CachedClass.key, 3]
    ])
    Assert.equals([...Context.omit(Cached)(replaced).mapUnsafe], [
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

    Assert.strictEquals(context.mapUnsafe.size, 0)
    Assert.isTrue(Context.getOption(context, Cached)._tag === "None")

    const added = Context.add(context, Cached, 1)
    Assert.strictEquals(Context.get(added, Cached), 1)
    Assert.strictEquals(context.mapUnsafe.size, 0)
  })

  it("distinguishes an undefined service from an absent service", () => {
    const Undefined = Context.Service<number | undefined>("ContextTest/Undefined", { fiberCached: true })
    const Missing = Context.Service<undefined>("ContextTest/Missing")
    const Ref = Context.Reference<string | undefined>("ContextTest/UndefinedRef", {
      defaultValue: () => "default",
      fiberCached: true
    })
    const context = Context.make(Undefined, 1).pipe(Context.add(Undefined, undefined), Context.add(Ref, undefined))

    Assert.isTrue(Context.getOption(context, Undefined)._tag === "Some")
    Assert.isTrue(Context.getOption(context, Missing)._tag === "None")
    Assert.isUndefined(Context.getUnsafe(context, Undefined))
    Assert.isUndefined(Context.getOrElse(context, Undefined, () => 1))
    Assert.some(Context.getOption(context, Ref), undefined)
    Assert.equals([...Context.pick(Undefined)(context).mapUnsafe], [[Undefined.key, undefined]])
    Assert.equals([...Context.pick(Missing)(context).mapUnsafe], [])
    Assert.isUndefined(Context.get(context, Ref))
  })

  it("exposes the key of a missing service on the thrown defect", () => {
    const Database = Context.Service<{ query: (sql: string) => string }>("Database")

    const error = Assert.throws(() => Context.getUnsafe(Context.empty(), Database))
    Assert.isTrue(Context.isServiceNotFoundError(error))
    Assert.strictEquals(error.key, "Database")
    Assert.strictEquals(error.message, "Service not found: Database")
    Assert.isFalse(Context.isServiceNotFoundError(new Error("Service not found: Database")))
  })

  it("reads services and reference defaults from contexts built by another copy of effect", async () => {
    vi.resetModules()
    const OtherContext: typeof Context = await import("effect/Context")
    const Ref = Context.Reference<string>("ContextTest/OtherCopyRef", { defaultValue: () => "default" })
    const context = OtherContext.add(OtherContext.empty(), A, 1)

    Assert.strictEquals(Context.get(context, A), 1)
    Assert.strictEquals(Context.get(context, Ref), "default")
  })

  it("bounds deep overlay chains without changing values or order", () => {
    const keys = Array.from({ length: 20 }, (_, i) => Context.Service<number>(`ContextTest/Deep${i}`))
    let context = Context.empty()
    for (let i = 0; i < keys.length; i++) {
      context = Context.add(context, keys[i], i)
    }

    Assert.strictEquals(context.mapUnsafe.size, 20)
    Assert.equals([...context.mapUnsafe.keys()], keys.map((key) => key.key))
    for (let i = 0; i < keys.length; i++) {
      Assert.strictEquals(Context.getUnsafe(context, keys[i]), i)
    }
    // Rebasing on ordinary keys must not invalidate fiber caches
    Assert.isTrue(Context.hasSameCache(Context.empty(), context))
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
    Assert.equals([...cold.mapUnsafe], expected)

    const parentEntries = [...parent.mapUnsafe]
    const warm = Context.add(parent, C, 3)
    Assert.equals([...warm.mapUnsafe], expected)
    Assert.equals([...parent.mapUnsafe], parentEntries)
    Assert.strictEquals(Context.getOption(parent, C)._tag, "None")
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

    Assert.strictEquals((preRebase as any as ContextInternals)._flat, undefined)

    Assert.strictEquals(context.mapUnsafe.size, baseSize + pushKeys.length)
    for (let i = 0; i < baseKeys.length; i++) {
      Assert.strictEquals(Context.getUnsafe(context, baseKeys[i]), i)
    }
    for (let i = 0; i < pushKeys.length; i++) {
      Assert.strictEquals(Context.getUnsafe(context, pushKeys[i]), i)
    }
  })

  it("inherits maxDepth across additions, rebases, and merge", () => {
    // Depth has no public accessor; inspect rebase boundaries, not policy storage.
    let context = Context.makeUnsafe(new Map(), { maxDepth: 2 })
    for (let cycle = 0; cycle < 2; cycle++) {
      context = Context.add(context, A, 1).pipe(Context.add(B, 2))
      Assert.strictEquals((context as unknown as { depth: number }).depth, 2)
      context = Context.add(context, C, 3)
      Assert.strictEquals((context as unknown as { depth: number }).depth, 0)
    }

    context = Context.merge(context, Context.make(A, 4)).pipe(
      Context.add(B, 5),
      Context.add(C, 6),
      Context.add(A, 7)
    )
    Assert.strictEquals((context as unknown as { depth: number }).depth, 0)
  })

  it("merges a small context without copying the left-hand map", () => {
    const Cached = Context.Reference<number>("ContextTest/MergeCached", { fiberCached: true, defaultValue: () => 0 })
    const base = new Map([[A.key, 1]])
    const left = Context.makeUnsafe<never>(base)

    Assert.strictEquals((Context.merge(left, Context.make(B, 2)) as unknown as ContextInternals).base, base)
    const replaced = Context.merge(Context.add(left, B, 2), Context.make(B, 3))
    Assert.strictEquals((replaced as unknown as ContextInternals).base, base)
    Assert.equals([...replaced.mapUnsafe], [[A.key, 1], [B.key, 3]])
    Assert.isTrue(Context.hasSameCache(left, replaced))
    Assert.isFalse(Context.hasSameCache(left, Context.merge(left, Context.make(Cached, 1))))
    const shallow = Context.makeUnsafe<never>(base, { maxDepth: 1 })
    const overflow = Context.merge(shallow, Context.make(B, 2).pipe(Context.add(Cached, 1)))
    Assert.isFalse(Context.hasSameCache(shallow, overflow))
    const baseHit = Context.merge(left, Context.make(A, 2).pipe(Context.add(Cached, 1)))
    Assert.isFalse(Context.hasSameCache(left, baseHit))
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
        Assert.isUndefined(ref.deref())
        Assert.strictEquals(Context.getUnsafe(merged, S), next)
      })
  )

  it("keeps maxDepth when picking zero or one key", () => {
    const source = Context.makeUnsafe(new Map([[A.key, 1]]), { maxDepth: 2 })
    for (let context of [Context.pick()(source), Context.pick(A)(source)]) {
      context = Context.add(context, B, 2).pipe(Context.add(C, 3))
      Assert.strictEquals((context as unknown as { depth: number }).depth, 2)
      context = Context.add(context, A, 4)
      Assert.strictEquals((context as unknown as { depth: number }).depth, 0)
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
      Assert.strictEquals((context as unknown as { depth: number }).depth, 8)
      context = Context.add(context, B, 8)
      Assert.strictEquals((context as unknown as { depth: number }).depth, 0)
    }
  })

  it("reuses the overlay slot when an overlaid key is added again", () => {
    const context = Context.makeUnsafe<never>(new Map(), { maxDepth: 1 }).pipe(
      Context.add(A, 1),
      Context.add(A, 2)
    )
    Assert.strictEquals((context as unknown as { depth: number }).depth, 1)
  })

  it("flattens after repeated base fall-throughs", () => {
    const context = Context.make(A, 1).pipe(Context.add(B, 2))
    const impl = context as any

    for (let i = 0; i < 7; i++) {
      Assert.strictEquals(Context.getUnsafe(context, A), 1)
    }
    Assert.strictEquals(impl._flat, undefined)

    Assert.strictEquals(Context.getUnsafe(context, A), 1)
    Assert.isTrue(impl._flat instanceof Map)
    Assert.strictEquals(impl.overlay, undefined)
    Assert.strictEquals(impl.depth, 0)
    // The flattened context reads the former overlay entries from its base
    Assert.strictEquals(Context.getUnsafe(context, B), 2)
    Assert.isNone(Context.getOption(context, C))

    const added = Context.add(context, C, 3) as any
    Assert.strictEquals(added._flat, undefined)
    Assert.strictEquals(added.baseHits, 0)
  })

  it("defers flattening a large base until enough base hits", () => {
    const keys = Array.from({ length: 32 }, (_, i) => Context.Service<number>(`ContextTest/Large${i}`))
    const base = Context.makeUnsafe(new Map(keys.map((key, i) => [key.key, i])))
    const context = Context.add(base, A, -1)
    const impl = context as any

    for (let i = 0; i < 8; i++) {
      Assert.strictEquals(Context.getUnsafe(context, keys[0]), 0)
    }
    Assert.strictEquals(impl._flat, undefined)
    Assert.strictEquals(impl.base, base.mapUnsafe)
    Assert.strictEquals(Context.getUnsafe(context, A), -1)
    Assert.isNone(Context.getOption(context, B))
    Assert.strictEquals(impl.baseHits, 8)

    for (let i = 8; i < 31; i++) {
      Assert.strictEquals(Context.getUnsafe(context, keys[i]), i)
    }
    Assert.strictEquals(impl._flat, undefined)
    Assert.strictEquals(impl.base, base.mapUnsafe)

    Assert.strictEquals(Context.getUnsafe(context, keys[31]), 31)
    Assert.isTrue(impl._flat instanceof Map)
    Assert.strictEquals(impl.overlay, undefined)
    Assert.strictEquals(impl.baseHits, 32)
    Assert.strictEquals(Context.getUnsafe(context, A), -1)
    Assert.strictEquals(Context.getUnsafe(context, keys[0]), 0)
  })

  it("supports the ReadonlyMap surface through mapUnsafe", () => {
    const context = Context.make(A, 1).pipe(Context.add(B, 2))
    const visited: Array<[string, number]> = []
    context.mapUnsafe.forEach((value, key) => visited.push([key, value]))

    Assert.strictEquals(context.mapUnsafe.size, 2)
    Assert.isTrue(context.mapUnsafe.has(A.key))
    Assert.strictEquals(context.mapUnsafe.get(B.key), 2)
    Assert.equals([...context.mapUnsafe.keys()], [A.key, B.key])
    Assert.equals([...context.mapUnsafe.values()], [1, 2])
    Assert.equals([...context.mapUnsafe.entries()], [[A.key, 1], [B.key, 2]])
    Assert.equals(visited, [[A.key, 1], [B.key, 2]])
  })

  it("supports equality and JSON materialization", () => {
    const left = Context.make(A, 1).pipe(Context.add(B, 2))
    const right = Context.makeUnsafe(new Map([[A.key, 1], [B.key, 2]]))

    Assert.isTrue(Equal.equals(left, right))
    Assert.isFalse(Equal.equals(left, Context.make(A, 2)))
    Assert.equals(left.toJSON(), {
      _id: "Context",
      services: [{ key: A.key, value: 1 }, { key: B.key, value: 2 }]
    })
  })

  it("merges with right bias and preserves empty operand identity", () => {
    const left = Context.make(A, 1).pipe(Context.add(B, 2))
    const right = Context.make(A, 3).pipe(Context.add(C, 4))
    const merged = Context.merge(left, right)

    Assert.strictEquals(Context.merge(Context.empty(), left), left)
    Assert.strictEquals(Context.merge(left, Context.empty()), left)
    Assert.equals([...merged.mapUnsafe], [[A.key, 3], [B.key, 2], [C.key, 4]])
  })

  it("pick and omit preserve services and source ordering", () => {
    const source = Context.make(A, 1).pipe(Context.add(B, 2), Context.add(C, 0), Context.add(C, 3))

    const impl = source as any as ContextInternals
    Assert.strictEquals(impl._flat, undefined)
    const empty = Context.pick()(source)
    Assert.strictEquals(impl._flat, undefined)
    const picked = Context.pick(C)(source)
    Assert.strictEquals(impl._flat, undefined)
    Assert.equals([...picked.mapUnsafe], [[C.key, 3]])
    Assert.equals([...empty.mapUnsafe], [])
    Assert.isFalse(Context.hasSameCache(source, picked))
    Assert.isFalse(Context.hasSameCache(source, empty))
    Assert.equals([...source.mapUnsafe], [[A.key, 1], [B.key, 2], [C.key, 3]])
    Assert.equals([...Context.pick(C, A)(source).mapUnsafe], [[A.key, 1], [C.key, 3]])
    Assert.equals([...Context.omit(B)(source).mapUnsafe], [[A.key, 1], [C.key, 3]])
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
    Assert.equals([...Context.pick(Ref)(context).mapUnsafe], [])

    Assert.strictEquals(calls, 0)
    const first = Context.get(context, Ref)
    Assert.strictEquals(calls, 1)
    Assert.strictEquals(Context.get(context, Ref), first)
    Assert.strictEquals(calls, 1)
  })

  it("retains the makeUnsafe input map", () => {
    const map = new Map([[A.key, 1]])
    const context = Context.makeUnsafe(map)

    Assert.strictEquals(context.mapUnsafe, map)
  })
})
