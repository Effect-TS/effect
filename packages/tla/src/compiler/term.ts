// TLA+ expressions built while a program runs.
//
// Values are trees whose free symbols are objects, not names. Names are chosen
// only when a step is printed, because the same value is an input of one step
// and a new value of another.
export class Sym {
  readonly hint: string
  constructor(hint: string) {
    this.hint = hint
  }
}

// A place in the program where a step can start.
export interface Point {
  readonly site: string
  readonly prefix: string
}

export type Tla =
  | { readonly k: "sym"; readonly s: Sym }
  | { readonly k: "lit"; readonly t: string }
  | { readonly k: "int"; readonly s: Sym | undefined; readonly n: number }
  | { readonly k: "app"; readonly op: string; readonly args: ReadonlyArray<Tla> }
  | { readonly k: "rec"; readonly fields: ReadonlyArray<readonly [string, Tla]> }
  | { readonly k: "except"; readonly of: string; readonly fields: ReadonlyArray<readonly [string, Tla]> }
  | { readonly k: "seq"; readonly items: ReadonlyArray<Tla> }
  | { readonly k: "cat"; readonly parts: ReadonlyArray<Tla> }
  | { readonly k: "op"; readonly op: string; readonly a: Tla; readonly b: Tla }
  | { readonly k: "not"; readonly a: Tla }
  | { readonly k: "point"; readonly p: Point }

export const sym = (s: Sym): Tla => ({ k: "sym", s })
export const lit = (t: string): Tla => ({ k: "lit", t })
export const int = (n: number, s?: Sym): Tla => ({ k: "int", s, n })
export const str = (s: string): Tla => lit(JSON.stringify(s))
export const app = (op: string, ...args: ReadonlyArray<Tla>): Tla => ({ k: "app", op, args })
export const rec = (fields: ReadonlyArray<readonly [string, Tla]>): Tla => ({ k: "rec", fields })
export const except = (of: string, fields: ReadonlyArray<readonly [string, Tla]>): Tla => ({ k: "except", of, fields })
export const seq = (items: ReadonlyArray<Tla>): Tla => ({ k: "seq", items })
export const cat = (parts: ReadonlyArray<Tla>): Tla => parts.length === 1 ? parts[0]! : { k: "cat", parts }
export const op = (o: string, a: Tla, b: Tla): Tla => ({ k: "op", op: o, a, b })
export const eq = (a: Tla, b: Tla): Tla => op("=", a, b)
export const neq = (a: Tla, b: Tla): Tla => op("#", a, b)
export const not = (a: Tla): Tla => ({ k: "not", a })
export const point = (p: Point): Tla => ({ k: "point", p })
export const TRUE = lit("TRUE")
export const FALSE = lit("FALSE")
export const UNDEFINED = lit("Undefined")
export const NULL = lit("Null")

// Record field names are identifiers. Property keys of the program are
// arbitrary strings, so they are mapped one to one to identifiers.
export function field(key: string): string {
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(key) && !reserved.has(key)) return key
  let out = "k_"
  for (const c of key) out += /[A-Za-z0-9]/.test(c) ? c : "_" + c.codePointAt(0)!.toString(16) + "_"
  return out
}
const reserved = new Set(
  ("ASSUME ASSUMPTION AXIOM BOOLEAN CASE CHOOSE CONSTANT CONSTANTS DOMAIN ELSE ENABLED EXCEPT EXTENDS IF IN INSTANCE LET LOCAL MODULE OTHER SF_ STRING SUBSET THEN THEOREM UNCHANGED UNION VARIABLE VARIABLES WF_ WITH TRUE FALSE LEMMA PROOF BY DEF QED OBVIOUS OMITTED USE HIDE NEW PICK HAVE TAKE WITNESS SUFFICES ACTION STATE TEMPORAL Nat Int Seq Len Head Tail Append SubSeq Get Has Undefined Null")
    .split(" ")
)

function children(t: Tla): ReadonlyArray<Tla> {
  switch (t.k) {
    case "app":
      return t.args
    case "rec":
    case "except":
      return t.fields.map(([, x]) => x)
    case "seq":
      return t.items
    case "cat":
      return t.parts
    case "op":
      return [t.a, t.b]
    case "not":
      return [t.a]
    default:
      return []
  }
}

// The same node with other children.
function fill(t: Tla, by: ReadonlyArray<Tla>): Tla {
  switch (t.k) {
    case "app":
      return { ...t, args: by }
    case "rec":
    case "except":
      return { ...t, fields: t.fields.map(([k], i) => [k, by[i]!] as const) }
    case "seq":
      return { ...t, items: by }
    case "cat":
      return { ...t, parts: by }
    case "op":
      return { ...t, a: by[0]!, b: by[1]! }
    case "not":
      return { ...t, a: by[0]! }
    default:
      return t
  }
}

export function symbols(t: Tla, into: Set<Sym> = new Set()): Set<Sym> {
  if ((t.k === "sym" || t.k === "int") && t.s) into.add(t.s)
  for (const x of children(t)) symbols(x, into)
  return into
}

// The expression with every part replaced by what the function makes of it, from
// the inside out.
export const rewrite = (t: Tla, by: (t: Tla) => Tla): Tla => {
  const inner = children(t)
  return by(inner.length ? fill(t, inner.map((x) => rewrite(x, by))) : t)
}

// The expression with some symbols replaced.
export function replace(t: Tla, by: (s: Sym) => Tla | undefined): Tla {
  if (t.k === "sym") return by(t.s) ?? t
  if (t.k === "int") {
    const x = t.s && by(t.s)
    if (!x) return t
    return t.n === 0 ? x : op(t.n > 0 ? "+" : "-", x, int(Math.abs(t.n)))
  }
  return fill(t, children(t).map((x) => replace(x, by)))
}

export function show(
  t: Tla,
  name: (s: Sym) => string,
  at: (p: Point) => string = (p) => JSON.stringify(p.site)
): string {
  const go = (t: Tla): string => {
    switch (t.k) {
      case "sym":
        return name(t.s)
      case "lit":
        return t.t
      case "int":
        if (!t.s) return t.n < 0 ? "(" + t.n + ")" : String(t.n)
        return t.n === 0 ? name(t.s) : "(" + name(t.s) + (t.n > 0 ? " + " : " - ") + Math.abs(t.n) + ")"
      case "app":
        return t.args.length === 0 ? t.op : t.op + "(" + t.args.map(go).join(", ") + ")"
      case "rec":
        return t.fields.length === 0
          ? "EmptyObject"
          : "[" + t.fields.map(([k, v]) => field(k) + " |-> " + go(v)).join(", ") + "]"
      case "except":
        return "[" + t.of + " EXCEPT " + t.fields.map(([k, v]) => "!." + k + " = " + go(v)).join(", ") + "]"
      case "seq":
        return "<<" + t.items.map(go).join(", ") + ">>"
      case "cat":
        return "(" + t.parts.map(go).join(" \\o ") + ")"
      case "op":
        return "(" + go(t.a) + " " + t.op + " " + go(t.b) + ")"
      case "not":
        return "~(" + go(t.a) + ")"
      case "point":
        return at(t.p)
    }
  }
  return go(t)
}

// A textual key, equal for expressions that are the same up to the identity of
// their symbols, which are numbered as they appear.
export function key(t: Tla, ids: Map<Sym, number>): string {
  return show(t, (s) => {
    let id = ids.get(s)
    if (id === undefined) ids.set(s, id = ids.size)
    return "$" + id
  })
}

// Whether two expressions are the same, symbols included.
export function same(a: Tla, b: Tla): boolean {
  const ids = new Map<Sym, number>()
  return key(a, ids) === key(b, ids)
}

// A value that is written by name: an operator over what varies in it.
export interface Named {
  readonly name: string
  readonly arity: number
  readonly value: (...args: ReadonlyArray<Tla>) => Tla
}
const shapes = new WeakMap<Named, { readonly holes: ReadonlyArray<Sym>; readonly shape: Tla }>()
const shapeOf = (n: Named) => {
  const known = shapes.get(n)
  if (known) return known
  const holes = Array.from({ length: n.arity }, (_, i) => new Sym("argument " + i))
  const made = { holes, shape: n.value(...holes.map(sym)) }
  shapes.set(n, made)
  return made
}
// Whether two nodes are the same, but for their children.
const alike = (a: Tla, b: Tla): boolean => {
  if (a.k === "app") return b.k === "app" && a.op === b.op && a.args.length === b.args.length
  if (a.k === "op") return b.k === "op" && a.op === b.op
  if (a.k === "rec" || a.k === "except") {
    return b.k === a.k && a.fields.length === b.fields.length && a.fields.every(([k], i) => k === b.fields[i]![0]) &&
      (a.k === "rec" || same(fill(a, a.fields.map(() => TRUE)), fill(b, a.fields.map(() => TRUE))))
  }
  return a.k === b.k && children(a).length === children(b).length && (children(a).length > 0 || same(a, b))
}

// The expression with every value that has a name written as name(arguments).
export function name(t: Tla, names: ReadonlyArray<Named>): Tla {
  const written = (t: Tla, n: Named): Tla => {
    const { holes, shape } = shapeOf(n)
    const found = new Map<Sym, Tla>()
    // The arguments that make the shape the expression, if there are any.
    const match = (shape: Tla, t: Tla): boolean => {
      if (shape.k === "sym" && holes.includes(shape.s)) {
        const before = found.get(shape.s)
        found.set(shape.s, t)
        return !before || same(before, t)
      }
      if (!alike(shape, t)) return false
      const outer = children(t)
      return children(shape).every((x, i) => match(x, outer[i]!))
    }
    return match(shape, t) && found.size === n.arity ? app(n.name, ...holes.map((h) => found.get(h)!)) : t
  }
  return rewrite(t, (x) => x.k === "rec" || x.k === "app" ? names.reduce(written, x) : x)
}
