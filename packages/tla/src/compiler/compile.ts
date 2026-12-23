// Compiles a function into what each of its steps does.
//
// Every path of the function is run and cut into pieces (run.ts). A piece
// becomes a step: a relation between the activity it starts from (a), the
// program state before (v) and after (w), the activities it leaves (b) and the
// calls of unknown code it logs (e). A step says which fields it changes and
// what it depends on, and nothing else.
//
// A piece that starts after a call or at a loop head is reached through a
// continuation that saves the values the rest of the path needs. A call whose
// continuation only hands the callee's outcome back is a tail call: the
// callee's step replaces the caller's, and no continuation is kept.
import { type Bound, explore, type Integer } from "./paths.ts"
import { type End, type Entry, type Piece, type Point, Run, type World } from "./run.ts"
import * as T from "./term.ts"
import type { Sym, Tla } from "./term.ts"

export interface Step {
  // The kind of the activity it starts from, and of the one that runs next.
  readonly from: string
  readonly to: string
  readonly names: ReadonlyArray<string>
  // What holds of the activity the step starts from, and what else it needs.
  // The alternatives are different ways to come to do the same.
  readonly start: ReadonlyArray<string>
  readonly conditions: ReadonlyArray<string>
  readonly alternatives: ReadonlyArray<ReadonlyArray<string>>
  readonly leaves: string
  readonly changes: string
  readonly events: string
}

export interface Compiled {
  readonly unit: string
  readonly steps: ReadonlyArray<Step>
  // What holds of the state whenever a step starts.
  readonly state: ReadonlyArray<string>
  // The source text of every function the steps ran, by name.
  readonly code: ReadonlyMap<string, string>
  // The functions replaced by their contracts, by name.
  readonly substituted: ReadonlyArray<string>
  // What no execution does, because of the integers it compares: a claim each. The
  // steps cover everything else.
  readonly impossible: ReadonlyArray<string>
}

// One path: its pieces, and for every value the order it was made in and the
// piece it was made in.
interface Recorded {
  readonly pieces: ReadonlyArray<Piece>
  readonly order: ReadonlyMap<Sym, number>
  readonly created: ReadonlyMap<Sym, number>
  // The arguments that are one known value on this path.
  readonly known: ReadonlyArray<Tla>
}

// A step whose values and points are not named yet.
interface Draft {
  readonly from: Point | undefined
  readonly kinds: readonly [from: string, to: string]
  readonly start: ReadonlyArray<Tla>
  readonly conditions: ReadonlyArray<Tla>
  readonly leaves: Tla
  readonly changes: Tla
  readonly events: Tla
}

const outcome = (out: { readonly ret: Tla } | { readonly thrown: Tla }) => "ret" in out ? out.ret : out.thrown
const constantOf = (fact: Tla) =>
  fact.k === "op" && fact.op === "=" && fact.a.k === "sym" && fact.b.k === "lit"
    ? [fact.a.s, fact.b] as const
    : undefined

function symbolsOf(p: Piece): Set<Sym> {
  const all = new Set<Sym>()
  const add = (t: Tla) => T.symbols(t, all)
  if (p.start.kind === "enter") [p.start.fn, p.start.self, ...p.start.args].forEach(add)
  else if (p.start.kind === "resume") add(outcome(p.start.out))
  else p.start.values.forEach(add)
  if (p.end.kind === "done") add(outcome(p.end.out))
  else if (p.end.kind === "call") [p.end.fn, p.end.self, ...p.end.args].forEach(add)
  else p.end.values.forEach(add)
  ;[p.viewIn, p.viewOut, ...p.facts, ...p.events].forEach(add)
  return all
}

export function compile(world: World, unit: string, make: (run: Run) => Entry): Compiled {
  const runs: Array<Recorded> = []
  const code = new Map<string, string>()
  const substituted = new Set<string>()
  const ruledOut = explore((path) => {
    const run = new Run(world, path, unit)
    try {
      run.enter(make)
    } finally {
      for (const name of run.substituted) substituted.add(name)
      // A loop head cuts the path after recording its last piece. A path that
      // contradicts itself finishes nothing and is dropped.
      if (run.finished) {
        const start = run.pieces[0]!.start
        const known = start.kind === "enter" ? start.args.filter((a) => a.k === "lit") : []
        runs.push({ pieces: run.pieces, order: run.order, created: run.created, known })
      }
    }
  })
  const saved = savedValues(runs)
  const tails = tailCalls(runs)
  const drafts: Array<Draft> = []
  for (const r of runs) {
    r.pieces.forEach((p, i) => {
      for (const [name, text] of p.code) code.set(name, text)
      if (p.start.kind === "resume" && tails.has(pointKey(p.start.point))) return
      drafts.push(draft(unit, r, i, saved, tails, world.names ?? []))
    })
  }
  if (!drafts.length) throw new Error("No step of " + unit + " was recorded")
  noDeadEnds(unit, runs, tails)
  const view = runs[0]!.pieces[0]!.viewIn
  return {
    unit,
    steps: group(drafts, points(drafts)),
    state: stateOf(view),
    impossible: [...new Set(ruledOut.map(contradiction))],
    code,
    substituted: [...substituted].sort()
  }
}

// The value a constructor returns, over its arguments. A constructor has one
// path, on which it changes nothing and calls no unknown code.
export function construct(world: World, name: string, make: (run: Run) => Entry): Omit<T.Named, "name"> {
  const results: Array<Omit<T.Named, "name">> = []
  explore((path) => {
    const run = new Run(world, path, name)
    run.enter(make)
    const [p] = run.pieces
    // What it is given, in order: the unknown values in its receiver and arguments.
    const args: Array<Tla> = []
    if (p!.start.kind === "enter") {
      T.replace(T.seq([p!.start.self, ...p!.start.args]), (s) => {
        if (!args.some((a) => a.k === "sym" && a.s === s)) args.push(T.sym(s))
        return undefined
      })
    }
    if (
      run.pieces.length !== 1 || p!.end.kind !== "done" || !("ret" in p!.end.out) || p!.events.length ||
      !T.same(p!.viewIn, p!.viewOut)
    ) throw new Error(name + " does more than return a value")
    const value = p!.end.out.ret
    results.push({
      arity: args.length,
      value: (...given) =>
        T.replace(value, (s) => {
          const i = args.findIndex((a) => a.k === "sym" && a.s === s)
          return i < 0 ? undefined : given[i]
        })
    })
  })
  if (results.length !== 1) throw new Error(name + " returns different values on different paths")
  return results[0]!
}

// Whatever a step leaves waiting or about to turn goes on: some step starts there, for
// a value and for an error where the call may throw.
function noDeadEnds(unit: string, runs: ReadonlyArray<Recorded>, tails: ReadonlySet<string>) {
  const starts = new Set<string>()
  for (const p of runs.flatMap((r) => r.pieces)) {
    if (p.start.kind !== "enter") starts.add(pointKey(p.start.point))
  }
  for (const p of runs.flatMap((r) => r.pieces)) {
    if (p.end.kind !== "done" && !tails.has(pointKey(p.end.point)) && !starts.has(pointKey(p.end.point))) {
      throw new Error("No step of " + unit + " goes on from " + p.end.point.site)
    }
  }
}

// That no integers satisfy the bounds.
function contradiction(bounds: ReadonlyArray<Bound>): string {
  const names = new Map<string, string>()
  const show = (x: Integer) => {
    if (typeof x === "number") return String(x)
    if (!names.has(x.name)) names.set(x.name, "i" + (names.size + 1))
    return names.get(x.name) + " + " + x.offset
  }
  const all = bounds.map(([a, b]) => "(" + show(a) + ") <= (" + show(b) + ")").join(" /\\ ")
  return (names.size ? "\\A " + [...names.values()].join(", ") + " \\in Int : " : "") + "~(" + all + ")"
}

const fieldsOf = (t: Tla) => {
  if (t.k !== "rec") throw new Error("The program state is not a record")
  return t.fields.map(([k, x]) => [T.field(k), x] as const)
}

// The fields of the state, and the ones that always hold one value.
const stateOf = (view: Tla) => {
  const fields = fieldsOf(view)
  return [
    "DOMAIN v = {" + fields.map(([k]) => JSON.stringify(k)).join(", ") + "}",
    ...fields.filter(([, x]) => x.k === "lit").map(([k, x]) => "v." + k + " = " + T.show(x, String))
  ]
}

// Values that are named by how they were read.
const reading = ["Get", "Front", "Last"]

const pointKey = (p: Point) => p.site + "|" + p.prefix

// The values each continuation saves, by the order they were made in: those
// made before it and used after it. A loop head also saves what its next
// arrival uses. What one saves, those before it on the same path save too, or it
// would not be known when the path gets there.
function savedValues(runs: ReadonlyArray<Recorded>): Map<string, Set<number>> {
  const saved = new Map<string, Set<number>>()
  for (const r of runs) {
    const used = r.pieces.map(symbolsOf)
    r.pieces.forEach((p, i) => {
      if (p.end.kind === "done") return
      const key = pointKey(p.end.point)
      const set = saved.get(key) ?? new Set()
      saved.set(key, set)
      for (const later of used.slice(i + 1)) {
        for (const s of later) if (r.created.get(s)! <= i) set.add(r.order.get(s)!)
      }
      if (p.end.kind !== "head") return
      if (i === r.pieces.length - 1) { for (const s of used[i]!) if (r.created.get(s)! < i) set.add(r.order.get(s)!) }
    })
  }
  for (let grew = true; grew;) {
    grew = false
    for (const r of runs) {
      const created = new Map([...r.order].map(([s, i]) => [i, r.created.get(s)!]))
      const points = r.pieces.map((p) => p.end.kind === "done" ? undefined : saved.get(pointKey(p.end.point))!)
      points.forEach((later, k) => {
        if (!later) return
        for (let i = 0; i < k; i++) {
          for (const x of later) {
            if (created.get(x)! > i || points[i]!.has(x)) continue
            points[i]!.add(x)
            grew = true
          }
        }
      })
    }
  }
  return saved
}

// The calls whose every continuation returns the callee's outcome unchanged,
// with the state unchanged and nothing logged.
function tailCalls(runs: ReadonlyArray<Recorded>): Set<string> {
  const identity = new Map<string, boolean>()
  for (const p of runs.flatMap((r) => r.pieces)) {
    if (p.start.kind !== "resume") continue
    const key = pointKey(p.start.point)
    identity.set(key, (identity.get(key) ?? true) && handsBack(p))
  }
  return new Set([...identity].filter(([, yes]) => yes).map(([key]) => key))
}

function handsBack(p: Piece): boolean {
  if (p.start.kind !== "resume" || p.end.kind !== "done" || p.events.length) return false
  const ids = new Map<Sym, number>()
  const constants = new Map(p.facts.flatMap((f) => {
    const c = constantOf(f)
    return c ? [[c[0], T.show(c[1], String)] as const] : []
  }))
  const same = (a: Tla, b: Tla) =>
    T.key(a, ids) === T.key(b, ids) || (a.k === "sym" && b.k === "lit" && constants.get(a.s) === b.t)
  return "ret" in p.start.out === "ret" in p.end.out && same(outcome(p.start.out), outcome(p.end.out)) &&
    same(p.viewIn, p.viewOut)
}

function draft(
  unit: string,
  r: Recorded,
  index: number,
  saved: ReadonlyMap<string, ReadonlySet<number>>,
  tails: ReadonlySet<string>,
  names: ReadonlyArray<T.Named>
): Draft {
  const p = r.pieces[index]!
  const byOrder = new Map([...r.order].map(([s, i]) => [i, s]))
  const savedAt = (point: Point) =>
    [...saved.get(pointKey(point)) ?? []].sort((a, b) => a - b).map((i) => T.sym(byOrder.get(i)!))
  // A loop still has the arguments: those with a known value are not in any
  // condition of its steps, so they are listed.
  const savedByLoop = (point: Point) => [...savedAt(point), ...r.known]
  const at = (x: string) => T.app("Get", T.lit("a"), T.str(x))
  const out = (o: { readonly ret: Tla } | { readonly thrown: Tla }) =>
    T.rec(["ret" in o ? ["ret", o.ret] : ["thrown", o.thrown]])
  const { end, start } = p

  const from: Array<Tla> = [T.eq(at("k"), T.str(start.kind))]
  if (start.kind === "enter") {
    // A missing argument is undefined and an extra one is ignored.
    from.push(
      T.eq(at("fn"), start.fn),
      T.eq(at("self"), start.self),
      ...start.args.map((x, i) => T.eq(T.app("Arg", at("args"), T.int(i + 1)), x))
    )
  } else {
    from.push(
      T.eq(at("at"), T.point(start.point)),
      T.eq(at("saved"), T.seq(start.kind === "head" ? savedByLoop(start.point) : savedAt(start.point)))
    )
    if (start.kind === "head") from.push(T.eq(at("values"), T.seq(start.values)))
    else from.push(T.eq(at("out"), out(start.out)))
  }

  const enter = end.kind === "call"
    ? T.rec([["k", T.str("enter")], ["fn", end.fn], ["self", end.self], ["args", T.seq(end.args)]])
    : undefined
  const waits = (end: End & { kind: "call" }) =>
    T.rec([["k", T.str("wait")], ["of", T.str(unit)], ["at", T.point(end.point)], ["saved", T.seq(savedAt(end.point))]])
  const leaves = end.kind === "done"
    ? [T.rec([["k", T.str("done")], ["out", out(end.out)]])]
    : end.kind === "call"
    ? tails.has(pointKey(end.point)) ? [enter!] : [waits(end), enter!]
    : [
      T.rec([["k", T.str("head")], ["of", T.str(unit)], ["at", T.point(end.point)], ["values", T.seq(end.values)], [
        "saved",
        T.seq(savedByLoop(end.point))
      ]])
    ]

  // A value read from a field is written as the field.
  const reads = new Map<Sym, Tla>()
  const before = fieldsOf(p.viewIn)
  for (const [k, x] of before) if (x.k === "sym" && !reads.has(x.s)) reads.set(x.s, T.lit("v." + k))
  const facts = p.facts.filter((f) => {
    if (f.k !== "op" || f.op !== "=" || f.a.k !== "app" || !reading.includes(f.a.op) || f.b.k !== "sym") return true
    if (reads.has(f.b.s) || T.symbols(f.a).has(f.b.s)) return true
    reads.set(f.b.s, f.a)
    return false
  })
  const inline = (t: Tla): Tla => T.replace(t, (s) => reads.has(s) ? inline(reads.get(s)!) : undefined)
  const resolve = (t: Tla) => T.name(inline(t), names)
  // A state is written as what it changes of the one before.
  const changes = (view: Tla): Tla => {
    const fields = fieldsOf(view).flatMap(([k, x], i) => {
      const old = before[i]![1]
      if (T.same(old, x)) return []
      if (old.k === "lit") {
        throw new Error(
          "A step of " + unit + " changes the state field " + k + ", described as always " + old.t +
            ". Describe the values it can hold: otherwise no step accepts the new state."
        )
      }
      return [[k, x] as const]
    })
    return fields.length ? T.except("v", fields) : T.lit("v")
  }
  const keys = before.map(([k]) => k).join()
  const states = (t: Tla) =>
    T.rewrite(t, (x) => {
      if (x.k !== "rec" || fieldsOf(x).map(([k]) => k).join() !== keys) return x
      return T.same(x, p.viewOut) ? T.lit("w") : changes(x)
    })

  return {
    from: start.kind === "enter" ? undefined : start.point,
    kinds: [start.kind, end.kind === "call" ? "enter" : end.kind],
    start: from.map(resolve),
    conditions: facts.map(states).map(resolve),
    leaves: T.seq(leaves.map(resolve)),
    changes: resolve(changes(p.viewOut)),
    events: T.seq(p.events.map(resolve))
  }
}

type PointName = (p: Point) => string

// Prints a step. Values are named by first appearance, so that equal steps of
// different paths print the same.
function print(d: Draft, point: PointName) {
  const names = new Map<Sym, string>()
  const name = (s: Sym) => {
    if (!names.has(s)) names.set(s, "x" + (names.size + 1))
    return names.get(s)!
  }
  const show = (t: Tla) => T.show(t, name, point)
  const start = d.start.map(show)
  const leaves = show(d.leaves)
  const changes = show(d.changes)
  const events = show(d.events)
  return { kinds: d.kinds, start, leaves, changes, events, conditions: [...new Set(d.conditions.map(show))], names }
}

// Names for the points. Points of one place in the source are the same point
// when they have the same steps, up to the points those lead to, which are then
// the same too. Points may lead back to each other, as a loop head and the call
// in its body do, so all points of a place start together and are split while
// their steps differ.
function points(drafts: ReadonlyArray<Draft>): PointName {
  const all = new Map<string, Array<Draft>>()
  const site = new Map<string, string>()
  for (const d of drafts) {
    if (!d.from) continue
    const key = pointKey(d.from)
    site.set(key, d.from.site)
    all.set(key, [...all.get(key) ?? [], d])
  }
  let block = new Map(site)
  for (let size = new Set(block.values()).size;;) {
    const current = block
    const label: PointName = (p) => JSON.stringify(current.get(pointKey(p)) ?? pointKey(p))
    const ids = new Map<string, string>()
    const next = new Map<string, string>()
    for (const [key, steps] of all) {
      const texts = steps.map((d) => {
        const { names: _, ...text } = print(d, label)
        return JSON.stringify(text)
      })
      const signature = current.get(key)! + "\n" + [...new Set(texts)].sort().join("\n")
      if (!ids.has(signature)) ids.set(signature, String(ids.size))
      next.set(key, ids.get(signature)!)
    }
    block = next
    if (ids.size === size) break
    size = ids.size
  }
  // A place is named by its site, numbered when it stands for several points.
  const names = new Map<string, string>()
  const perSite = new Map<string, number>()
  for (const [key, id] of block) {
    if (names.has(id)) continue
    const n = (perSite.get(site.get(key)!) ?? 0) + 1
    perSite.set(site.get(key)!, n)
    names.set(id, site.get(key)! + (n > 1 ? "/" + n : ""))
  }
  return (p) => JSON.stringify(names.get(block.get(pointKey(p)) ?? "") ?? p.site)
}

// Steps that start alike, leave the same and differ only in the choices that
// led there are one step.
function group(drafts: ReadonlyArray<Draft>, point: PointName): Array<Step> {
  const groups = new Map<string, Array<ReturnType<typeof print>>>()
  for (const d of drafts) {
    const p = print(d, point)
    const key = [...p.start, p.leaves, p.changes, p.events].join("\n")
    groups.set(key, [...groups.get(key) ?? [], p])
  }
  return [...groups.values()].map((list) => {
    const first = list[0]!
    const conditions = first.conditions.filter((c) => list.every((p) => p.conditions.includes(c)))
    const rest = list.map((p) => p.conditions.filter((c) => !conditions.includes(c)))
    const alternatives = rest.some((r) => !r.length) ? [] : [...new Map(rest.map((r) => [r.join("\n"), r])).values()]
    const names = Math.max(...list.map((p) => p.names.size))
    return {
      from: first.kinds[0],
      to: first.kinds[1],
      names: Array.from({ length: names }, (_, i) => "x" + (i + 1)),
      start: first.start,
      conditions,
      alternatives,
      leaves: first.leaves,
      changes: first.changes,
      events: first.events
    }
  })
}
