// Every path of a run.
//
// A run asks for a choice wherever an unknown value could go either way. It is
// repeated until each combination of choices has been taken once. Comparisons of
// unknown integers are choices too, unless what is known already decides them.
//
// An unknown integer plus a known offset.
export class Term {
  readonly name: string
  readonly offset: number
  constructor(name: string, offset = 0) {
    this.name = name
    this.offset = offset
  }
  toString(): string {
    throw new Error("An unknown integer was read as a string: " + this.name)
  }
}
export type Integer = Term | number

export const add = (x: Integer, k: number): Integer => {
  if (!Number.isSafeInteger(k)) throw new Error("Expected an integer offset")
  return x instanceof Term ? new Term(x.name, x.offset + k) : x + k
}

// [a, b] states a <= b.
export type Bound = readonly [Integer, Integer]
const negate = ([a, b]: Bound): Bound => [add(b, 1), a]

// Whether some integers satisfy every bound: a graph with an edge per bound has
// no negative cycle (Bellman-Ford, starting everywhere at zero).
function satisfiable(bounds: ReadonlyArray<Bound>): boolean {
  const split = (x: Integer) => x instanceof Term ? x : new Term("", x)
  const edges = bounds.map(([a, b]) => ({
    from: split(b).name,
    to: split(a).name,
    cost: split(b).offset - split(a).offset
  }))
  const distance = new Map<string, number>()
  for (const { from, to } of edges) distance.set(from, 0).set(to, 0)
  for (let i = 0; i <= distance.size; i++) {
    let changed = false
    for (const { cost, from, to } of edges) {
      const next = distance.get(from)! + cost
      if (next < distance.get(to)!) {
        distance.set(to, next)
        changed = true
      }
    }
    if (!changed) return true
  }
  return false
}

// The choices contradict each other: no execution takes this path.
const infeasible = Symbol("infeasible")
// The rest of the path was covered elsewhere.
const cut = Symbol("cut")

export class Path {
  // What the choices so far say about unknown integers.
  readonly bounds: Array<Bound> = []
  // The choices so far, in words.
  readonly trace: Array<string> = []
  private readonly taken: Array<number> = []
  private readonly plan: ReadonlyArray<number>
  private readonly todo: Array<ReadonlyArray<number>>
  // What was left out because no integers satisfy it.
  private readonly ruledOut: Array<ReadonlyArray<Bound>>
  constructor(
    plan: ReadonlyArray<number>,
    todo: Array<ReadonlyArray<number>>,
    ruledOut: Array<ReadonlyArray<Bound>>
  ) {
    this.plan = plan
    this.todo = todo
    this.ruledOut = ruledOut
  }
  private possible(bounds: ReadonlyArray<Bound>): boolean {
    if (satisfiable(bounds)) return true
    this.ruledOut.push([...bounds])
    return false
  }

  choose<A>(label: string, options: ReadonlyArray<A>): A {
    if (!options.length) throw new Error("Nothing to choose for " + label)
    const i = this.taken.length
    if (i >= this.plan.length) {
      for (let n = options.length - 1; n > 0; n--) this.todo.push([...this.taken, n])
    }
    const n = this.plan[i] ?? 0
    this.taken.push(n)
    this.trace.push(label + "=" + n)
    return options[n]!
  }

  assume(a: Integer, b: Integer) {
    this.bounds.push([a, b])
    if (!this.possible(this.bounds)) throw infeasible
  }

  le(a: Integer, b: Integer): boolean {
    if (typeof a === "number" && typeof b === "number") return a <= b
    const yes: Bound = [a, b]
    const no = negate(yes)
    if (!this.possible([...this.bounds, no])) return true
    if (!this.possible([...this.bounds, yes])) return false
    const answer = this.choose("comparison", [true, false])
    this.bounds.push(answer ? yes : no)
    return answer
  }

  cut(): never {
    throw cut
  }
}

// Takes every path. What it returns was left out: comparisons of integers that no
// integers satisfy.
export function explore(run: (path: Path) => void): ReadonlyArray<ReadonlyArray<Bound>> {
  const ruledOut: Array<ReadonlyArray<Bound>> = []
  const todo: Array<ReadonlyArray<number>> = [[]]
  while (todo.length) {
    try {
      run(new Path(todo.pop()!, todo, ruledOut))
    } catch (error) {
      if (error !== infeasible && error !== cut) throw error
    }
  }
  return ruledOut
}
