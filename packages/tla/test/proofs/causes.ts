import { add, type Path, Term } from "#tla/induction"
import type { Env } from "#tla/symbolic"

// Abstract inputs are typed Fail leaves with total, stable equality and hashing.
// On the combine path the left side is a nonempty, arbitrary-length
// sequence of previously retained failures. The right side is a single reason.
// The constructor, filter, causeCombine, dedupeReasons, Hash.hash,
// causeElectDefects and their predicates execute from the checkout.
type Reason = {
  _tag: "Fail"
  error: unknown
  "~effect/Hash": () => number
  "~effect/Equal": (other: Reason) => boolean
}
export function causes(p: Path) {
  const length = new Term("failures")
  const index = new Term("reasonIndex")
  const prior: Array<Reason> = []
  let added: Reason | undefined
  let combined: Array<Reason> | undefined
  let current: Reason | undefined
  const reason = (error: unknown, hash: number): Reason => ({
    _tag: "Fail",
    error,
    "~effect/Hash": () => hash,
    "~effect/Equal": (other) => other.error === error
  })
  let duplicate = false
  let collision = false
  const earlier = reason("earlier", 0)
  const previous = () => {
    p.assume(1, length)
    return { reasons: prior }
  }
  return {
    previous,
    fresh: (value: unknown) => ({ reasons: [reason(value, 1)] }),
    retained(reasons: Array<Reason>, expected: Array<Reason>, extra?: Reason) {
      if (extra && expected === prior) {
        return !!combined && reasons === (duplicate ? prior : combined) && added === extra
      }
      return reasons === expected || (expected !== prior && reasons.length === 1 && reasons[0] === expected[0])
    },
    head(env: Env) {
      const buckets: Map<number, Array<Reason>> = env.read("buckets")
      const out: Array<Reason> = env.read("out")
      if (!combined) {
        p.check("empty dedupe base", out.length === 0 && buckets.size === 0 && env.read("self") === prior)
        combined = out
        p.assume(0, index)
        p.assume(index, add(length, 1))
        const last = p.le(length, index)
        // On exit the aggregate can have retained or deduplicated the
        // new reason. Earlier members are pairwise unequal by induction.
        duplicate = last && p.choose("equal late cause", [false, true])
        if (p.le(add(length, 1), index)) return
        collision = duplicate || (p.le(1, index) && p.choose("hash collision", [false, true]))
        if (collision) {
          const leaf = last ? added! : earlier
          const hash = leaf["~effect/Hash"]()
          // Arbitrary witness for Array.some. In the duplicate case one
          // equal member suffices, otherwise every comparison is false.
          buckets.set(hash, [reason(duplicate ? leaf.error : "distinct", hash)])
        }
        return
      }
      // The source loop touches only the selected bucket. Verify both
      // the bucket update and its corresponding ordered output write.
      const bucket = buckets.get(current!["~effect/Hash"]())
      const appended = duplicate ? 0 : 1
      p.check(
        "update selected bucket",
        buckets.size === 1 && bucket?.length === (collision ? 1 : 0) + appended &&
          (duplicate || bucket.at(-1) === current)
      )
      p.check("retain ordered prefix", out === combined && out.length === appended && (duplicate || out[0] === current))
      p.prove("cause scan decreases", add(index, 1), add(length, 1))
      p.cut()
    },
    read(obj: unknown, key: PropertyKey | Term) {
      if (obj === prior && key === "length") return length
      if (obj === prior && key instanceof Term) return earlier
      if (obj === prior && key === "some") return (f: (reason: Reason) => boolean) => f(earlier)
      if (obj === prior && key === "concat") {
        return (that: Array<Reason>) => {
          p.check("combine one late failure", that.length === 1)
          added = that[0]
          return {
            [Symbol.iterator]() {
              return {
                next() {
                  if (p.le(add(length, 1), index)) return { done: true }
                  current = p.le(length, index) ? added : earlier
                  return { done: false, value: current }
                }
              }
            }
          }
        }
      }
      if (combined && obj === combined) {
        if (key === "length") return duplicate ? length : add(length, 1)
        if (key === "every") {
          return (f: (reason: Reason, i: Term) => boolean) => {
            const i = new Term("member")
            p.assume(0, i)
            p.assume(add(i, 1), length)
            return f(earlier, i)
          }
        }
        if (key === "some") return (predicate: (value: Reason) => boolean) => predicate(earlier) || predicate(added!)
      }
      return undefined
    }
  }
}
