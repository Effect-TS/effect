// One symbolic run of a function, recorded as pieces.
//
// The evaluator runs the real source. This host decides what every call
// does, gives unknown values their only possible observations, and cuts the
// run into pieces:
//
//   - a piece starts at the entry of the function, after a call to code
//     that runs as its own step ("split"), or at the head of a loop;
//   - a piece ends when the function returns or throws, when it makes such a
//     call, or when it reaches the head of a loop.
//
// Each piece relates the activity it starts from and the program state
// before it to what it leaves and the state after it. Pieces never assume
// anything about code they do not run: a split call is answered by whatever
// that code does, which a machine built from many functions decides.
import ts from "@typescript/typescript6"
import { createHash } from "node:crypto"
import {
  type CallSite,
  Evaluator,
  type LoopHead,
  Opaque,
  type Semantics,
  Shared,
  type Sources,
  SourceThrow
} from "./evaluator.ts"
import { capturedNames, declarationPath, moduleName, siteName } from "./naming.ts"
import { add, type Path, Term } from "./paths.ts"
import type { Behaviour, Schema } from "./schema.ts"
import * as T from "./term.ts"
import { type Point, Sym, type Tla } from "./term.ts"

export type { Point } from "./term.ts"

// The compiler cannot describe what the program does here.
export class Incomplete extends Error {}

export type Out = { readonly ret: Tla } | { readonly thrown: Tla }

export type Start =
  | { readonly kind: "enter"; readonly fn: Tla; readonly self: Tla; readonly args: ReadonlyArray<Tla> }
  | { readonly kind: "resume"; readonly point: Point; readonly out: Out }
  | { readonly kind: "head"; readonly point: Point; readonly values: ReadonlyArray<Tla> }

export type End =
  | { readonly kind: "done"; readonly out: Out }
  | {
    readonly kind: "call"
    readonly point: Point
    readonly fn: Tla
    readonly self: Tla
    readonly args: ReadonlyArray<Tla>
  }
  | { readonly kind: "head"; readonly point: Point; readonly values: ReadonlyArray<Tla> }

export interface Piece {
  readonly start: Start
  readonly viewIn: Tla
  readonly facts: ReadonlyArray<Tla>
  readonly events: ReadonlyArray<Tla>
  readonly end: End
  readonly viewOut: Tla
  // Every function the piece ran, by name, with the text of its source.
  readonly code: ReadonlyMap<string, string>
}

// What a call of the program does.
export type Decision =
  // Run the callee's source in this piece.
  | { readonly kind: "inline" }
  // End the piece; the callee runs as its own step.
  | { readonly kind: "split"; readonly result: Schema; readonly throws?: boolean | undefined }
  // Replace the call by a value described by a term. Nothing else happens.
  | { readonly kind: "pure"; readonly term: (self: Tla, args: ReadonlyArray<Tla>) => Tla }
  // The function is not looked at: it computes some value of the schema, and
  // changes nothing. A term says which value, by an operator that is not defined.
  | {
    readonly kind: "computes"
    readonly result: Schema
    readonly term?: ((args: ReadonlyArray<Tla>) => Tla) | undefined
  }
  // Neither is this one, but it may change the state as the relation allows.
  | { readonly kind: "rely"; readonly relation: string; readonly result: Schema }

export type LoopPolicy =
  | { readonly kind: "unroll"; readonly limit: number }
  // The loop head starts a piece. The listed bindings take any value of
  // their schema there; the others keep the value they had on arrival.
  | { readonly kind: "generalize"; readonly bindings: Readonly<Record<string, Schema>> }

// The program state a run can observe, such as the fields of a runtime
// object. It is generalized at the start of every piece: each component is
// an unknown value, given by the machine the piece runs in.
export interface State {
  readonly roots: ReadonlyArray<object>
  generalize(): void
  view(): Tla
}

// What a call of a function with a contract does, and whether there is a valid
// proof that the function satisfies it.
export interface CallContract {
  readonly decision: (run: Run) => Decision
  readonly proved: () => boolean
}

// Compiling a function met a call of one whose contract has no valid proof.
export class UnprovedContract extends Error {
  readonly caller: string
  readonly callee: string
  constructor(caller: string, callee: string) {
    super(caller + " calls " + callee + ", whose contract has no valid proof. Prove the contract first.")
    this.caller = caller
    this.callee = callee
  }
}

export interface World {
  // Later names may stand for values that contain earlier ones.
  readonly names?: ReadonlyArray<T.Named> | undefined
  readonly sources: Sources
  readonly root: string
  readonly globals: Record<string, unknown>
  // Called once per run, before the unit is entered.
  state(run: Run): State
  // A name for a value that is printed by name, such as a runtime singleton.
  named?(value: unknown): string | undefined
  // The keys printed for an object of the program.
  keys(object: object): ReadonlyArray<string>
  // The contract of a function, by name. A call of a function with a contract
  // is always replaced by it, except while that function itself is compiled:
  // a contract is never used in its own proof. Compilation fails when the
  // contract has no valid proof.
  contract?(name: string): CallContract | undefined
  // What a call does. Without an answer, source functions run inline.
  decide?(run: Run, fn: Function, receiver: unknown, args: ReadonlyArray<unknown>, site: CallSite): Decision | undefined
  loop?(run: Run, head: LoopHead, site: string): LoopPolicy | undefined
}

export interface Entry {
  readonly fn: Function
  readonly self: unknown
  readonly args: ReadonlyArray<unknown>
}

class Payload extends Opaque {
  readonly sym: Sym
  constructor(sym: Sym) {
    super("unknown " + sym.hint)
    this.sym = sym
  }
}

interface UnknownInfo {
  readonly sym: Sym
  readonly schema: Schema
  readonly fields: Map<string, { present?: boolean | undefined; value?: unknown | undefined }>
  readonly overlay: Map<PropertyKey, unknown>
}

interface Cell {
  sym: Sym
  readonly schema: Schema
  value: unknown
  set: boolean
}

// An array of unknown length: an unknown prefix and the elements pushed
// since. Popping past the known elements splits the unknown prefix.
class LazyArray {
  base: Sym | undefined
  items: Array<unknown> = []
  readonly element: Schema
  constructor(base: Sym | undefined, element: Schema) {
    this.element = element

    this.base = base
  }
}

interface Builder {
  start: Start
  viewIn: Tla
  facts: Array<Tla>
  events: Array<Tla>
  guards: number
  code: Map<string, string>
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12)

export class Run {
  readonly vm: Evaluator
  readonly pieces: Array<Piece> = []
  readonly order = new Map<Sym, number>()
  readonly created = new Map<Sym, number>()
  private builder!: Builder
  private readonly termSyms = new Map<string, Sym>()
  private readonly unknowns = new WeakMap<object, UnknownInfo>()
  private readonly lazyArrays = new WeakMap<object, LazyArray>()
  private readonly pures = new WeakMap<object, Tla>()
  private readonly cells = new WeakMap<object, Map<PropertyKey, Cell>>()
  private readonly allocated = new WeakSet<object>()
  private readonly chain: Array<string> = []
  private readonly loops = new WeakMap<object, Point>()
  private readonly names = new WeakMap<Function, string>()
  private stateValue: State | undefined
  finished = false
  // The functions whose contracts replaced their calls.
  readonly substituted = new Set<string>()

  readonly world: World
  readonly path: Path
  readonly unit: string
  constructor(world: World, path: Path, unit: string) {
    this.world = world
    this.path = path
    this.unit = unit

    // oxlint-disable-next-line typescript/no-this-alias
    const run = this
    const host: Semantics = {
      path,
      globals: { String: (value: unknown) => run.stringOf(value), ...world.globals },
      read: (object, key) => run.read(object, key),
      write: (object, key, value) => run.write(object, key, value),
      call: (fn, receiver, args, site) => run.call(fn, receiver, args, site),
      head: (loop) => run.head(loop),
      created: (value) => {
        run.allocated.add(value)
      },
      native: (fn, receiver, args) => run.native(fn, receiver, args),
      error: (message) => run.typeError(message),
      unknownString: () => new Payload(run.fresh("string"))
    }
    this.vm = new Evaluator(world.sources, host)
  }

  get state(): State {
    if (!this.stateValue) throw new Error("The state is not set up yet")
    return this.stateValue
  }

  // ---------------------------------------------------------------------
  // Values for clients
  // ---------------------------------------------------------------------

  // String(x) of a value the program may not inspect is an unknown string.
  readonly stringOf = (value: unknown): unknown =>
    value instanceof Payload || this.isUnknown(value) || typeof value === "symbol" || typeof value === "object" ||
      typeof value === "function"
      ? new Payload(this.fresh("string"))
      : String(value)

  // A TypeError raised by the program. Which error it is stays unknown.
  typeError(message: string): unknown {
    void message
    return new Payload(this.fresh("type_error"))
  }

  // Whether a value is one of this run's unknown values.
  isUnknown(value: unknown): boolean {
    return value !== null && (typeof value === "object" || typeof value === "function") &&
      (this.unknowns.has(value) || this.pures.has(value) || this.lazyArrays.has(value))
  }

  load(file: string, name: string): any {
    return this.vm.exported(file, name)
  }

  // A module binding, exported or not.
  binding(file: string, name: string): any {
    return this.vm.load(file, name)
  }

  // A closure of the function declared at the given declaration path, such
  // as "FiberImpl.yieldNow.fn1", with the given values for the names it
  // captures.
  closure(file: string, path: string, bindings: Record<string, unknown>): Function {
    const tree = this.world.sources.tree(file)
    let found: ts.FunctionLikeDeclaration | undefined
    const visit = (n: ts.Node) => {
      if (found) return
      if (ts.isFunctionLike(n) && "body" in n && n.body && declarationPath(n) === path) {
        found = n as ts.FunctionLikeDeclaration
        return
      }
      ts.forEachChild(n, visit)
    }
    visit(tree)
    if (!found) throw new Error("No function " + path + " in " + file)
    const captured = capturedNames(found).map((c) => c.name)
    const missing = captured.filter((n) => !Object.hasOwn(bindings, n))
    if (missing.length) throw new Error("Values missing for " + missing.join(", ") + " captured by " + path)
    return this.vm.closure(found, bindings)
  }

  fresh(hint: string): Sym {
    const s = new Sym(hint)
    this.order.set(s, this.order.size)
    this.created.set(s, this.pieces.length)
    return s
  }

  choose<A>(label: string, options: ReadonlyArray<A>): A {
    return this.path.choose(label, options)
  }

  // Facts made between two pieces, such as while the state is
  // generalized, belong to the next piece.
  fact(t: Tla) {
    if (this.open) this.builder.facts.push(t)
    else this.pending.push(t)
  }
  private open = false
  private pending: Array<Tla> = []
  private guardMark = 0

  // A value of the schema. Facts record what was chosen about it.
  unknown(hint: string, schema: Schema): unknown {
    return this.materialize(schema, this.fresh(hint), hint)
  }

  // A field of a program object whose value is unknown until it is read.
  cell(object: object, key: PropertyKey, schema: Schema, hint: string) {
    let map = this.cells.get(object)
    if (!map) this.cells.set(object, map = new Map())
    map.set(key, { sym: this.fresh(hint), schema, value: undefined, set: false })
  }

  // Makes every cell of an object unknown again.
  refresh(object: object) {
    const map = this.cells.get(object)
    if (!map) return
    for (const cell of map.values()) {
      cell.sym = this.fresh(cell.sym.hint)
      cell.value = undefined
      cell.set = false
    }
  }

  // The printed value of a cell, without reading it.
  peek(object: object, key: PropertyKey): Tla {
    const cell = this.cells.get(object)?.get(key)
    if (!cell) return this.print(Reflect.get(object, key))
    if (cell.set) return this.print(cell.value)
    // A field that can only hold one value is printed as that value.
    return cell.schema.kind === "constant" ? this.print(cell.schema.value) : T.sym(cell.sym)
  }

  array(hint: string, element: Schema): Array<unknown> {
    const base = this.fresh(hint)
    this.fact(T.app("IsSeq", T.sym(base)))
    return this.lazyArray(base, element)
  }

  // Makes an array of unknown length unknown again.
  refreshArray(array: Array<unknown>) {
    const lazy = this.lazyArrays.get(array)
    if (!lazy) throw new Error("Not an array of unknown length")
    lazy.base = this.fresh(lazy.base?.hint ?? "array")
    lazy.items = []
    this.fact(T.app("IsSeq", T.sym(lazy.base)))
  }

  // ---------------------------------------------------------------------
  // Running
  // ---------------------------------------------------------------------

  enter(make: (run: Run) => Entry) {
    this.stateValue = this.world.state(this)
    const entry = make(this)
    const name = this.nameOf(entry.fn)
    if (name !== this.unit) throw new Error("The entry is " + name + ", not " + this.unit)
    const declaration = this.vm.declaration(entry.fn)
    if (!declaration) throw new Error("The entry " + name + " has no source")
    this.begin({
      kind: "enter",
      fn: this.print(entry.fn),
      self: this.print(entry.self),
      args: entry.args.map((a) => this.print(a))
    })
    this.builder.code.set(name, declaration.getText())
    let out: Out
    try {
      const value = Reflect.apply(entry.fn, entry.self, entry.args)
      out = { ret: this.print(value) }
    } catch (error) {
      if (!(error instanceof SourceThrow)) throw error
      out = { thrown: this.print(error.value) }
    }
    this.finish({ kind: "done", out })
    this.finished = true
  }

  // The state, and the captured variables of the unit that change.
  private readonly shared: Record<string, unknown> = {}
  private view(): Tla {
    const state = this.state.view()
    const names = Object.keys(this.shared)
    if (!names.length || state.k !== "rec") return state
    return T.rec([...state.fields, ...names.map((k) => ["captured_" + k, this.peek(this.shared, k)] as const)])
  }
  private generalize() {
    this.state.generalize()
    this.refresh(this.shared)
  }
  // A variable the unit captured and may change: a part of the state, by the name
  // captured_name.
  capture(name: string, schema: Schema): Shared {
    this.shared[name] = undefined
    this.cell(this.shared, name, schema, name)
    return new Shared(() => this.read(this.shared, name), (value) => this.write(this.shared, name, value))
  }

  private begin(start: Start) {
    this.builder = {
      start,
      viewIn: this.view(),
      facts: this.pending,
      events: [],
      guards: this.guardMark,
      code: new Map()
    }
    this.pending = []
    this.open = true
  }

  private finish(end: End) {
    const b = this.builder
    this.open = false
    this.guardMark = this.path.bounds.length
    const facts = [...b.facts]
    for (const [a, c] of this.path.bounds.slice(b.guards)) {
      facts.push(T.op("<=", this.printInteger(a), this.printInteger(c)))
    }
    this.pieces.push({
      start: b.start,
      viewIn: b.viewIn,
      facts,
      events: b.events,
      end,
      viewOut: this.view(),
      code: b.code
    })
  }

  private point(site: string): Point {
    return { site: [this.unit, ...this.chain, site].join(" > "), prefix: hash(this.path.trace.join("/")) }
  }

  private siteOf(node: ts.Node): string {
    const owner = declarationPath(node)
    return moduleName(this.world.root, node.getSourceFile().fileName) + "#" + owner + "#" + siteName(node)
  }

  // ---------------------------------------------------------------------
  // Printing
  // ---------------------------------------------------------------------

  nameOf(fn: Function): string {
    const known = this.names.get(fn)
    if (known) return known
    let name: string | undefined
    for (const [id, value] of this.vm.bindings()) {
      if (value === fn) {
        const [file, binding] = id.split("#") as [string, string]
        name = moduleName(this.world.root, file) + "#" + binding
        break
      }
    }
    if (!name) {
      const declaration = this.vm.declaration(fn)
      if (!declaration) throw new Incomplete("A function without source: " + String(fn).slice(0, 60))
      name = moduleName(this.world.root, declaration.getSourceFile().fileName) + "#" + declarationPath(declaration)
    }
    this.names.set(fn, name)
    return name
  }

  private printInteger(x: Term | number): Tla {
    if (typeof x === "number") return T.int(x)
    if (!x.name) return T.int(x.offset)
    let s = this.termSyms.get(x.name)
    if (!s) {
      s = this.fresh(x.name)
      this.termSyms.set(x.name, s)
    }
    return T.int(x.offset, s)
  }

  integer(hint: string, min?: number, max?: number): Term {
    const s = this.fresh(hint)
    const name = "i" + this.order.get(s)
    this.termSyms.set(name, s)
    this.fact(T.op("\\in", T.sym(s), T.lit("Int")))
    const term = new Term(name)
    if (min !== undefined) this.path.assume(min, term)
    if (max !== undefined) this.path.assume(term, max)
    return term
  }

  print(value: unknown, seen: Set<object> = new Set()): Tla {
    const named = this.world.named?.(value)
    if (named) return T.lit(named)
    if (value === undefined) return T.UNDEFINED
    if (value === null) return T.NULL
    if (typeof value === "boolean") return value ? T.TRUE : T.FALSE
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value)) throw new Incomplete("A number that is not an integer: " + value)
      return T.int(value)
    }
    if (typeof value === "string") return T.str(value)
    if (value instanceof Term) return this.printInteger(value)
    if (value instanceof Payload) return T.sym(value.sym)
    if (typeof value !== "object" && typeof value !== "function") {
      throw new Incomplete("An unprintable value of type " + typeof value)
    }
    const known = this.unknowns.get(value)
    // The fields the program added to an unknown object are part of it.
    if (known) {
      return [...known.overlay].reduce(
        (o, [key, v]) =>
          T.app("With", o, T.str(T.field(String(key))), v === value ? T.sym(known.sym) : this.print(v, seen)),
        T.sym(known.sym)
      )
    }
    const pure = this.pures.get(value)
    if (pure) return pure
    const lazy = this.lazyArrays.get(value)
    if (lazy) return this.printArray(lazy)
    if (value instanceof Opaque) throw new Incomplete("An opaque value " + value.kind)
    if (seen.has(value)) throw new Incomplete("A cyclic value")
    if (typeof value === "function") return this.printFunction(value, seen)
    seen.add(value)
    try {
      if (Array.isArray(value)) return T.seq(value.map((v) => this.print(v, seen)))
      const keys = this.world.keys(value)
      return T.rec(keys.map((k) => [k, this.print(Reflect.get(value, k), seen)] as const))
    } finally {
      seen.delete(value)
    }
  }

  // A function is its name and the values it captures from enclosing
  // functions. A module binding captures nothing that can change.
  private printFunction(fn: Function, seen: Set<object>): Tla {
    const name = this.nameOf(fn)
    const declaration = this.vm.declaration(fn)
    const bound = [...this.vm.bindings().values()].includes(fn)
    if (!declaration || bound) return T.app("Fn", T.str(name))
    // A binding the enclosing function may still change is not part of the
    // closure's value: the closure reads whatever it holds when it runs.
    const captured = capturedNames(declaration).filter((c) => !c.mutable)
    if (!captured.length) return T.app("Fn", T.str(name))
    seen.add(fn)
    try {
      return T.app(
        "Closure",
        T.str(name),
        T.seq(captured.map((c) => this.print(this.vm.capturedValue(fn, c.name), seen)))
      )
    } finally {
      seen.delete(fn)
    }
  }

  private printArray(lazy: LazyArray): Tla {
    const items = T.seq(lazy.items.map((v) => this.print(v)))
    if (!lazy.base) return items
    return lazy.items.length ? T.cat([T.sym(lazy.base), items]) : T.sym(lazy.base)
  }

  // ---------------------------------------------------------------------
  // Unknown values
  // ---------------------------------------------------------------------

  private materialize(schema: Schema, s: Sym, label: string): unknown {
    switch (schema.kind) {
      case "payload":
        return new Payload(s)
      case "integer": {
        const name = "i" + this.order.get(s)
        this.termSyms.set(name, s)
        this.fact(T.op("\\in", T.sym(s), T.lit("Int")))
        const term = new Term(name)
        if (schema.min !== undefined) this.path.assume(schema.min, term)
        if (schema.max !== undefined) this.path.assume(term, schema.max)
        return term
      }
      case "boolean": {
        const value = this.choose(label, [false, true])
        this.fact(T.eq(T.sym(s), value ? T.TRUE : T.FALSE))
        return value
      }
      case "constant":
        this.fact(T.eq(T.sym(s), this.print(schema.value)))
        return schema.value
      case "oneOf": {
        const index = this.choose(label, schema.options.map((_, i) => i))
        const chosen = schema.options[index]!
        if (chosen.kind !== "constant") {
          for (const other of schema.options) {
            if (other.kind === "constant") this.fact(T.neq(T.sym(s), this.print(other.value)))
          }
        }
        return this.materialize(chosen, s, label)
      }
      case "object":
      case "function":
        return this.proxy(s, schema)
      case "array":
        this.fact(T.app("IsSeq", T.sym(s)))
        return this.lazyArray(s, schema.element)
      case "absent":
        throw new Error("An absent value is only a field description")
    }
  }

  private lazyArray(base: Sym, element: Schema): Array<unknown> {
    const lazy = new LazyArray(base, element)
    // oxlint-disable-next-line typescript/no-this-alias
    const run = this
    const methods: Record<string, Function> = {
      pop: () => run.pop(lazy),
      push: (...values: Array<unknown>) => {
        lazy.items.push(...values)
        return undefined
      },
      indexOf: (value: unknown) => run.indexOf(lazy, value),
      splice: (index: Term | number, count: number) => run.splice(lazy, index, count)
    }
    const proxy = new Proxy([] as Array<unknown>, {
      get(_, key) {
        if (typeof key === "string" && Object.hasOwn(methods, key)) return methods[key]
        if (key === "length") {
          return run.lengthOf(lazy)
        }
        throw new Incomplete("Access to an array of unknown length at " + String(key))
      },
      set(_, key, value) {
        if (key === "length" && value === 0) {
          lazy.base = undefined
          lazy.items = []
          return true
        }
        throw new Incomplete("A write into an array of unknown length at " + String(key))
      },
      has: () => {
        throw new Incomplete("A key test on an array of unknown length")
      },
      ownKeys: () => {
        throw new Incomplete("Enumeration of an array of unknown length")
      }
    })
    this.lazyArrays.set(proxy, lazy)
    for (const method of Object.values(methods)) this.allocated.add(method)
    return proxy
  }

  // The length of an array of unknown length.
  private lengthOf(lazy: LazyArray): Term | number {
    if (!lazy.base) return lazy.items.length
    let length = this.lengths.get(lazy.base)
    if (!length) {
      length = this.integer(lazy.base.hint + ".length", 0)
      this.lengths.set(lazy.base, length)
      this.fact(T.eq(T.app("Len", T.sym(lazy.base)), this.printInteger(length)))
    }
    return add(length, lazy.items.length)
  }
  private readonly lengths = new WeakMap<Sym, Term>()

  // The element at an index the program found to be inside.
  private at(lazy: LazyArray, index: Term | number): unknown {
    if (!lazy.base && typeof index === "number") return lazy.items[index]
    if (!lazy.base || lazy.items.length) throw new Incomplete("An index into an array that is partly known")
    if (!this.path.le(0, index) || !this.path.le(add(index, 1), this.lengthOf(lazy))) return undefined
    const element = this.fresh(lazy.base.hint + "_element")
    this.fact(T.eq(T.app("At", T.sym(lazy.base), this.printInteger(add(index, 1))), T.sym(element)))
    return this.materialize(lazy.element, element, element.hint)
  }

  private indexOf(lazy: LazyArray, value: unknown): Term | number {
    if (!lazy.base || lazy.items.length) throw new Incomplete("A search in an array that is partly known")
    const index = this.integer("index", -1)
    this.path.assume(add(index, 1), this.lengthOf(lazy))
    this.fact(T.app("IndexOf", T.sym(lazy.base), this.print(value), this.printInteger(add(index, 1))))
    return index
  }

  private splice(lazy: LazyArray, index: Term | number, count: number) {
    if (!lazy.base || lazy.items.length || count !== 1) {
      throw new Incomplete("A splice other than the removal of one element")
    }
    const rest = this.fresh(lazy.base.hint)
    this.fact(T.eq(T.sym(rest), T.app("Without", T.sym(lazy.base), this.printInteger(add(index, 1)))))
    lazy.base = rest
  }

  private pop(lazy: LazyArray): unknown {
    if (lazy.items.length) return lazy.items.pop()
    if (!lazy.base) return undefined
    const before = lazy.base
    const empty = this.choose(before.hint + " is empty", [false, true])
    if (empty) {
      this.fact(T.eq(T.sym(before), T.seq([])))
      lazy.base = undefined
      return undefined
    }
    const rest = this.fresh(before.hint)
    const top = this.fresh(before.hint + "_top")
    this.fact(T.neq(T.sym(before), T.seq([])))
    this.fact(T.eq(T.app("Front", T.sym(before)), T.sym(rest)))
    this.fact(T.eq(T.app("Last", T.sym(before)), T.sym(top)))
    this.fact(T.app("IsSeq", T.sym(rest)))
    this.fact(T.op("\\in", T.sym(top), T.lit("Value")))
    lazy.base = rest
    return this.materialize(lazy.element, top, top.hint)
  }

  private proxy(s: Sym, schema: Schema & { kind: "object" | "function" }): object {
    const info: UnknownInfo = { sym: s, schema, fields: new Map(), overlay: new Map() }
    // oxlint-disable-next-line typescript/no-this-alias
    const run = this
    const target = schema.kind === "function" ? function() {} : {}
    const proxy = new Proxy(target, {
      get(_, key) {
        if (info.overlay.has(key)) return info.overlay.get(key)
        if (typeof key !== "string") throw new Incomplete("Observation of " + s.hint + " at a symbol key")
        // f.call and f.apply are the calls themselves (the evaluator unwraps them).
        if (schema.kind === "function" && (key === "call" || key === "apply")) return Function.prototype[key]
        return run.fieldValue(info, key)
      },
      has(_, key) {
        if (info.overlay.has(key)) return true
        if (typeof key !== "string") throw new Incomplete("Observation of " + s.hint + " at a symbol key")
        return run.fieldPresent(info, key)
      },
      set(_, key, value) {
        // The object is not part of the program state, so the write is logged:
        // whoever else holds the object can see it.
        if (typeof key !== "string") throw new Incomplete("A write to " + s.hint + " at a symbol key")
        if (run.open) {
          run.builder.events.push(T.rec([
            ["fn", T.str("write")],
            ["args", T.seq([T.sym(s), T.str(T.field(key)), run.print(value)])],
            ["out", T.rec([["ret", T.UNDEFINED]])]
          ]))
        }
        info.overlay.set(key, value)
        return true
      },
      apply(_, self, args) {
        return run.callUnknown(info, self, args)
      },
      ownKeys: () => {
        throw new Incomplete("Enumeration of " + s.hint)
      },
      getOwnPropertyDescriptor: () => {
        throw new Incomplete("Inspection of " + s.hint)
      },
      defineProperty: () => {
        throw new Incomplete("Definition on " + s.hint)
      },
      deleteProperty: () => {
        throw new Incomplete("Deletion on " + s.hint)
      }
    })
    this.unknowns.set(proxy, info)
    return proxy
  }

  // A field of an unknown object. Reading it and testing it with "in" are
  // separate observations: an absent field reads as undefined, and only "in"
  // tells it from one that holds undefined.
  private fieldSchema(info: UnknownInfo, key: string): Schema {
    const fields = info.schema.kind === "object"
      ? info.schema.fields
      : info.schema.kind === "function"
      ? info.schema.fields ?? {}
      : {}
    const schema = fields[key]
    if (!schema) {
      throw new Incomplete("Observation of " + info.sym.hint + "." + key + ", which its schema does not describe")
    }
    return schema
  }

  private fieldValue(info: UnknownInfo, key: string): unknown {
    const known = info.fields.get(key)
    if (known && "value" in known) return known.value
    const get = T.app("Get", T.sym(info.sym), T.str(T.field(key)))
    if (known?.present === false) {
      this.fact(T.eq(get, T.UNDEFINED))
      info.fields.set(key, { ...known, value: undefined })
      return undefined
    }
    const schema = this.fieldSchema(info, key)
    const options = (schema.kind === "oneOf" ? schema.options : [schema])
      .map((o) => o.kind === "absent" ? { kind: "constant", value: undefined } as const : o)
    const v = this.fresh(info.sym.hint + "." + key)
    this.fact(T.eq(get, T.sym(v)))
    const value = this.materialize(
      options.length === 1 ? options[0]! : { kind: "oneOf", options },
      v,
      info.sym.hint + "." + key
    )
    info.fields.set(key, { ...known, value })
    return value
  }

  private fieldPresent(info: UnknownInfo, key: string): boolean {
    const known = info.fields.get(key)
    if (known && "present" in known && known.present !== undefined) return known.present
    const has = T.app("Has", T.sym(info.sym), T.str(T.field(key)))
    const schema = this.fieldSchema(info, key)
    const options = schema.kind === "oneOf" ? schema.options : [schema]
    const canBeAbsent = options.some((o) => o.kind === "absent")
    const mustBePresent = !options.some((o) => o.kind === "absent") ||
      (known && "value" in known && known.value !== undefined)
    const present = mustBePresent ? true : options.every((o) => o.kind === "absent")
      ? false
      : !this.choose(info.sym.hint + "." + key + " is absent", [false, true])
    void canBeAbsent
    this.fact(present ? has : T.not(has))
    info.fields.set(key, { ...known, present })
    return present
  }

  // ---------------------------------------------------------------------
  // Hooks
  // ---------------------------------------------------------------------

  private read(object: any, key: any): unknown {
    const lazy = object !== null && typeof object === "object" ? this.lazyArrays.get(object) : undefined
    if (lazy && (key instanceof Term || typeof key === "number")) return this.at(lazy, key)
    const cell = object !== null && typeof object === "object" ? this.cells.get(object)?.get(key) : undefined
    if (cell) {
      if (!cell.set) {
        cell.value = cell.schema.kind === "constant"
          ? cell.schema.value
          : this.materialize(cell.schema, cell.sym, cell.sym.hint)
        cell.set = true
      }
      return cell.value
    }
    return object[key]
  }

  private write(object: any, key: any, value: unknown) {
    const cell = object !== null && typeof object === "object" ? this.cells.get(object)?.get(key) : undefined
    if (cell) {
      cell.value = value
      cell.set = true
      return
    }
    object[key] = value
  }

  private native(fn: Function, receiver: unknown, args: ReadonlyArray<unknown>) {
    // Calls of the program's own arrays are plain JavaScript on known data.
    if (Array.isArray(receiver) && this.lazyArrays.has(receiver)) {
      return { value: Reflect.apply(fn, receiver, args) }
    }
    return undefined
  }

  private call(fn: any, receiver: unknown, args: Array<unknown>, site: CallSite): { value: unknown } | undefined {
    if (this.finished) throw new Error("A call after the run finished")
    const unknown = typeof fn === "function" ? this.unknowns.get(fn) : undefined
    if (unknown) return { value: this.callUnknown(unknown, receiver, args, this.siteOf(site.node)) }
    if (typeof fn !== "function" || !this.vm.declaration(fn)) return undefined
    // Before the entry, while modules initialize and the entry is built,
    // everything runs inline and nothing is recorded.
    const decision: Decision = this.open && !this.vm.initializing
      ? this.contractOf(fn) ?? this.world.decide?.(this, fn, receiver, args, site) ?? { kind: "inline" as const }
      : { kind: "inline" as const }
    const callee = () => this.print(fn)
    switch (decision.kind) {
      case "inline": {
        const declaration = this.vm.declaration(fn)!
        if (this.open) this.builder.code.set(this.nameOf(fn), declaration.getText())
        this.chain.push(this.siteOf(site.node))
        try {
          if (site.construct) {
            const value = Reflect.construct(fn, args)
            this.allocated.add(value as object)
            return { value }
          }
          return { value: Reflect.apply(fn, receiver, args) }
        } finally {
          this.chain.pop()
        }
      }
      case "computes": {
        const s = this.fresh("computed")
        if (decision.term) this.fact(T.eq(T.sym(s), decision.term(args.map((a) => this.print(a)))))
        return { value: this.materialize(decision.result, s, s.hint) }
      }
      case "rely":
        return { value: this.relate(decision.relation, receiver, args, decision.result, true) }
      case "split":
        return { value: this.split(site, callee(), receiver, args, decision.result, decision.throws ?? true) }
      case "pure": {
        const inspected = (): never => {
          throw new Incomplete("Inspection of a value described by its contract")
        }
        const value = new Proxy({}, {
          get: inspected,
          has: inspected,
          set: inspected,
          ownKeys: inspected,
          getOwnPropertyDescriptor: inspected
        })
        this.pures.set(value, decision.term(this.print(receiver), args.map((a) => this.print(a))))
        return { value }
      }
    }
  }

  private contractOf(fn: Function): Decision | undefined {
    if (!this.world.contract) return undefined
    const name = this.nameOf(fn)
    const contract = this.world.contract(name)
    if (!contract) return undefined
    // It calls itself: that call is a step of its own too, and nothing about it is
    // taken as proved.
    if (name === this.unit) {
      const decision = contract.decision(this)
      return decision.kind === "split" ? decision : undefined
    }
    if (!contract.proved()) throw new UnprovedContract(this.unit, name)
    this.substituted.add(name)
    return contract.decision(this)
  }

  private callUnknown(info: UnknownInfo, receiver: unknown, args: ReadonlyArray<unknown>, site?: string): unknown {
    if (info.schema.kind !== "function") {
      throw new Incomplete("A call of " + info.sym.hint + ", which is not a function")
    }
    const behaviour: Behaviour = info.schema.call
    const callee = T.sym(info.sym)
    switch (behaviour.kind) {
      case "event":
        if (behaviour.calls && this.choose("calls back at once", [false, true])) {
          // The log has this call too, before the one that made it: that one returns later.
          const callback = args[behaviour.calls.argument] as Function
          const given = this.unknown("given", behaviour.calls.with)
          const out = Reflect.apply(callback, undefined, [given])
          this.builder.events.push(T.rec([
            ["fn", this.print(callback)],
            ["args", T.seq([this.print(given)])],
            ["out", T.rec([["ret", this.print(out)]])]
          ]))
        }
        return this.event(callee, receiver, args, behaviour)
      case "rely":
        return this.relate(behaviour.relation, receiver, args, behaviour.result, behaviour.throws ?? false, callee)
      case "split":
        if (!site) throw new Incomplete("A step of unknown code called from outside the program")
        return this.splitAt(site, callee, receiver, args, behaviour.result, behaviour.throws ?? true)
    }
  }

  // Unknown code sees only its arguments. If one of them reaches the
  // program state, the call needs a relation describing what it may do.
  private reaches(values: ReadonlyArray<unknown>): boolean {
    const roots = new Set<object>(this.state.roots)
    const seen = new Set<object>()
    const visit = (v: unknown): boolean => {
      if (v === null || (typeof v !== "object" && typeof v !== "function")) return false
      if (roots.has(v as object)) return true
      if (seen.has(v as object) || this.unknowns.has(v as object) || this.pures.has(v as object)) return false
      seen.add(v as object)
      if (this.lazyArrays.has(v as object)) return this.lazyArrays.get(v as object)!.items.some(visit)
      if (typeof v === "function") return false
      return Reflect.ownKeys(v as object).some((k) => visit(Reflect.get(v as object, k)))
    }
    return values.some(visit)
  }

  private event(
    callee: Tla,
    receiver: unknown,
    args: ReadonlyArray<unknown>,
    { harmless, result, throws = true }: Behaviour & { readonly kind: "event" }
  ) {
    if (!harmless && this.reaches([receiver, ...args])) {
      throw new Incomplete("Unknown code receives the program state, so it needs a relation")
    }
    const printed = T.seq(args.map((a) => this.print(a)))
    const label = T.show(callee, (s) => s.hint)
    if (throws && this.choose(label + " throws", [false, true])) {
      const t = this.fresh(label + "_thrown")
      this.builder.events.push(T.rec([["fn", callee], ["args", printed], ["out", T.rec([["thrown", T.sym(t)]])]]))
      throw new SourceThrow(new Payload(t))
    }
    const r = this.fresh(label + "_result")
    this.builder.events.push(T.rec([["fn", callee], ["args", printed], ["out", T.rec([["ret", T.sym(r)]])]]))
    return this.materialize(result, r, r.hint)
  }

  private relate(
    relation: string,
    receiver: unknown,
    args: ReadonlyArray<unknown>,
    result: Schema,
    throws: boolean,
    callee?: Tla
  ) {
    const pre = this.view()
    const self = this.print(receiver)
    const printed = T.seq(args.map((a) => this.print(a)))
    // "Unchanged" promises that the call leaves the state as it is.
    const unchanged = relation === "Unchanged"
    if (!unchanged) this.generalize()
    const post = this.view()
    const label = relation + (callee ? " " + T.show(callee, (s) => s.hint) : "")
    if (throws && this.choose(label + " throws", [false, true])) {
      const t = this.fresh(label + "_thrown")
      if (!unchanged) this.fact(T.app(relation, pre, self, printed, post, T.rec([["thrown", T.sym(t)]])))
      throw new SourceThrow(new Payload(t))
    }
    const r = this.fresh(label + "_result")
    if (!unchanged) this.fact(T.app(relation, pre, self, printed, post, T.rec([["ret", T.sym(r)]])))
    return this.materialize(result, r, r.hint)
  }

  private split(
    site: CallSite,
    callee: Tla,
    receiver: unknown,
    args: ReadonlyArray<unknown>,
    result: Schema,
    throws: boolean
  ) {
    return this.splitAt(this.siteOf(site.node), callee, receiver, args, result, throws)
  }

  private splitAt(
    site: string,
    callee: Tla,
    receiver: unknown,
    args: ReadonlyArray<unknown>,
    result: Schema,
    throws: boolean
  ) {
    const point = this.point(site)
    this.finish({
      kind: "call",
      point,
      fn: callee,
      self: this.print(receiver),
      args: args.map((a) => this.print(a))
    })
    this.generalize()
    const label = "call at " + site
    if (throws && this.choose(label + " throws", [false, true])) {
      const t = this.fresh("thrown")
      this.begin({ kind: "resume", point, out: { thrown: T.sym(t) } })
      throw new SourceThrow(new Payload(t))
    }
    const r = this.fresh("result")
    this.begin({ kind: "resume", point, out: { ret: T.sym(r) } })
    return this.materialize(result, r, label)
  }

  // Whether a value is one a schema admits. Unknown values admit what their
  // own schema admits; known objects and functions are admitted by object
  // and function schemas.
  private conforms(value: unknown, schema: Schema): boolean {
    switch (schema.kind) {
      case "payload":
        return value instanceof Payload
      case "integer":
        return value instanceof Term || Number.isSafeInteger(value)
      case "boolean":
        return typeof value === "boolean"
      case "constant":
        return value === schema.value
      case "oneOf":
        return schema.options.some((o) => this.conforms(value, o))
      case "object":
        return value !== null && typeof value === "object" && !Array.isArray(value) &&
          !this.lazyArrays.has(value) && !(value instanceof Opaque) && !this.world.named?.(value)
      case "function":
        return typeof value === "function"
      case "array":
        return Array.isArray(value)
      case "absent":
        return false
    }
  }

  private head(loop: LoopHead) {
    const site = this.siteOf(loop.node)
    const policy = this.world.loop?.(this, loop, site) ?? { kind: "unroll" as const, limit: 64 }
    if (policy.kind === "unroll") {
      if (loop.arrival > policy.limit) throw new Incomplete("The loop at " + site + " needs a generalization")
      return
    }
    const bindings = loop.bindings().filter((b) => Object.hasOwn(policy.bindings, b.name))
    const missing = Object.keys(policy.bindings).filter((name) => !bindings.some((b) => b.name === name))
    if (missing.length) throw new Error("Unknown loop bindings at " + site + ": " + missing.join(", "))
    // The generalized head covers a binding only if its value is one the
    // schema admits.
    for (const b of bindings) {
      if (!this.conforms(b.get(), policy.bindings[b.name]!)) {
        throw new Incomplete("At " + site + ", " + b.name + " has a value its loop schema does not admit")
      }
    }
    if (loop.arrival === 0) {
      const point = this.point(site)
      this.loops.set(loop.activation, point)
      this.finish({ kind: "head", point, values: bindings.map((b) => this.print(b.get())) })
      const values: Array<Tla> = []
      for (const b of bindings) {
        const s = this.fresh(b.name)
        b.set(this.materialize(policy.bindings[b.name]!, s, b.name))
        values.push(T.sym(s))
      }
      this.generalize()
      this.begin({ kind: "head", point, values })
      return
    }
    const point = this.loops.get(loop.activation)!
    this.finish({ kind: "head", point, values: bindings.map((b) => this.print(b.get())) })
    this.finished = true
    this.path.cut()
  }
}
