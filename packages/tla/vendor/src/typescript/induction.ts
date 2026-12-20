// Path conditions in the integer difference fragment. Each edge x -> y
// with weight k means y <= x + k. Strict order uses discreteness of Int.
export class Term {
  constructor(
    readonly name: string,
    readonly offset = 0,
  ) {}
  toString() {
    throw new Error("Untranslated symbolic coercion of " + this.name);
  }
}

export type Integer = Term | number;
export const add = (x: Integer, k: number): Integer => {
  if (!Number.isSafeInteger(k)) throw new Error("Expected an integer offset");
  return x instanceof Term ? new Term(x.name, x.offset + k) : x + k;
};
const term = (x: Integer) => {
  if (x instanceof Term) return x;
  if (!Number.isSafeInteger(x)) throw new Error("Expected integer term");
  return new Term("", x);
};
export const show = (x: Integer): string => {
  const { name, offset } = term(x);
  if (!Number.isSafeInteger(offset)) throw new Error("Non-integral term");
  return !name
    ? String(offset)
    : !offset
      ? name
      : "(" + name + (offset > 0 ? " + " : " - ") + Math.abs(offset) + ")";
};

type Bound = readonly [Integer, Integer];
const formula = ([a, b]: Bound) => show(a) + " <= " + show(b);
const negate = ([a, b]: Bound): Bound => [add(b, 1), a];

// Bellman-Ford, with a zero-weight super-source. A feasible assignment
// witnesses a failed obligation. A negative cycle proves inconsistency.
function witness(bounds: readonly Bound[]) {
  const edges = bounds.map(([left, right]) => {
    const a = term(left),
      b = term(right);
    return { from: b.name, to: a.name, cost: b.offset - a.offset };
  });
  const dist = new Map<string, number>([["", 0]]);
  for (const { from, to } of edges) {
    dist.set(from, 0);
    dist.set(to, 0);
  }
  for (let pass = 0; pass < dist.size; pass++) {
    let changed = false;
    for (const { from, to, cost } of edges) {
      const next = dist.get(from)! + cost;
      if (next < dist.get(to)!) {
        dist.set(to, next);
        changed = true;
      }
    }
    if (!changed) {
      const zero = dist.get("")!;
      dist.delete("");
      return Object.fromEntries(Array.from(dist, ([key, n]) => [key, n - zero]));
    }
  }
  return undefined;
}

class Infeasible {}
class Cut {}

// Each emitted instruction is shared by the TLA+ printer and the
// verification-condition generator. Addresses are activation/key pairs.
// The stack slots are statically numbered along a path to an induction cut.
const writes = ["bind", "store", "closure", "push"];
const reads = ["load", "call", "return", "expect"];
const events = ["head", "continue", "break"];
type Instruction = {
  kind: "write" | "read" | "event" | "assert";
  source: string;
  address: string;
  value: string;
};

export class Path {
  readonly guards: Bound[] = [];
  readonly trace: string[] = [];
  readonly claims: string[] = [];
  readonly goals: { limit: number; goal: Bound; pc: number }[] = [];
  readonly program: Instruction[] = [];
  readonly variables = new Set<string>();
  // Existential projection of integer difference constraints. Removing
  // x amounts to pairing every lower bound on x with every upper bound.
  project(keep: readonly string[]) {
    let bounds = this.guards.slice();
    for (const name of parameters(bounds)) {
      if (keep.includes(name)) continue;
      const lower = bounds.filter(([, b]) => term(b).name === name);
      const upper = bounds.filter(([a]) => term(a).name === name);
      bounds = bounds.filter(([a,b]) => term(a).name !== name && term(b).name !== name);
      for (const [a,b] of lower) for (const [c,d] of upper) {
        if (term(a).name === name || term(d).name === name) continue;
        const right = add(d,term(b).offset - term(c).offset);
        if (term(a).name !== term(right).name) bounds.push([a,right]);
      }
    }
    return [...new Set(bounds.map(formula))];
  }
  private depth = 0;
  get operations() {
    return this.program.map((op) => op.source);
  }
  private identities = new Map<unknown, number>();

  value(x: unknown): string {
    if (x instanceof Term && x.name) this.variables.add(x.name);
    if (typeof x === "number" && !Number.isFinite(x)) return JSON.stringify("number:" + x);
    if (x instanceof Term || typeof x === "number") return show(x);
    if (typeof x === "boolean") return x ? "TRUE" : "FALSE";
    if (typeof x === "string") return JSON.stringify("str:" + x);
    if (x === undefined || x === null) return JSON.stringify(String(x));
    if (!this.identities.has(x)) this.identities.set(x, this.identities.size + 1);
    return JSON.stringify(typeof x + this.identities.get(x));
  }
  private emit(tag: string, args: string[]) {
    const source = "<<" + [JSON.stringify(tag), ...args].join(", ") + ">>";
    let op = this.pool.get(source);
    if (!op) {
      const kind = writes.includes(tag) ? "write" : reads.includes(tag) ? "read"
        : tag === "assert" ? "assert" : events.includes(tag) ? "event" : undefined;
      if (!kind) throw new Error("Unsupported transition " + tag);
      if (kind !== "event" && args.length < 3) throw new Error("Unsupported operands for " + tag);
      op = Object.freeze({ kind, source, address: JSON.stringify(args.slice(0, 2)), value: args[2]! });
      this.pool.set(source, op);
    }
    this.program.push(op);
  }
  step(tag: string, ...values: unknown[]) {
    // A symbolic index may alias another index. Only concrete lexical,
    // closure and stack slots are read by the residual machine.
    if (tag === "load" && typeof values[1] !== "string")
      throw new Error("Unsupported symbolic address");
    const args = values.map((x) => this.value(x));
    const [id, second, third] = args;
    switch (tag) {
      case "closure":
        return this.emit(tag, [id!, '"environment"', third!, second!]);
      case "call":
        this.emit(tag, [id!, '"environment"', third!, second!, ...args.slice(3)]);
        return this.emit("push", ['"stack"', String(++this.depth), id!]);
      case "return":
        if (this.depth === 0) this.fail("empty return stack");
        return this.emit(tag, ['"stack"', String(this.depth--), id!, second!]);
      case "assert":
        throw new Error("Use check or prove for assertions");
      default:
        this.emit(tag, args);
    }
  }
  expect(label: string, owner: unknown, name: string, value: unknown) {
    this.claims.push(label);
    this.step("expect", owner, name, value, label);
  }
  private choices: number[] = [];
  constructor(
    private plan: number[],
    private todo: number[][],
    private pool = new Map<string, Instruction>(),
  ) {}

  choose<A>(label: string, cases: readonly A[]) {
    if (!cases.length) throw new Error("Empty choice " + label);
    const i = this.choices.length;
    if (i >= this.plan.length) {
      for (let n = cases.length - 1; n > 0; n--) this.todo.push([...this.choices, n]);
    }
    const selected = this.plan[i] ?? 0;
    this.choices.push(selected);
    this.trace.push(label + "=" + selected);
    return cases[selected]!;
  }

  assume(a: Integer, b: Integer) {
    show(a);
    show(b);
    this.guards.push([a, b]);
    if (!witness(this.guards)) throw new Infeasible();
  }

  le(a: Integer, b: Integer): boolean {
    if (typeof a === "number" && typeof b === "number") return a <= b;
    const bound: Bound = [a, b];
    const no = negate(bound);
    if (!witness([...this.guards, no])) {
      this.prove("guard", a, b);
      return true;
    }
    if (!witness([...this.guards, bound])) {
      this.prove("guard", ...no);
      return false;
    }
    const yes = this.choose(formula(bound), [true, false]);
    const taken = yes ? bound : no;
    this.guards.push(taken);
    this.prove("branch", ...taken);
    return yes;
  }

  check(label: string, ok: boolean) {
    if (ok !== true) this.fail(label);
    this.emit("assert", [JSON.stringify(label), '"concrete"', this.value(ok)]);
    this.claims.push(label);
  }

  fail(label: string): never {
    throw new Error(
      "Unproved " +
        label +
        " " +
        JSON.stringify(witness(this.guards)) +
        "\n" +
        this.trace.join(" / "),
    );
  }

  prove(label: string, a: Integer, b: Integer) {
    if (a instanceof Term) this.variables.add(a.name);
    if (b instanceof Term) this.variables.add(b.name);
    const goal: Bound = [a, b];
    if (witness([...this.guards, negate(goal)])) this.fail(label + " (" + formula(goal) + ")");
    this.claims.push(label);
    this.goals.push({ limit: this.guards.length, goal, pc: this.program.length });
    this.emit("assert", [JSON.stringify(label), '"integer"', "(" + formula(goal) + ")"]);
  }

  equal(label: string, a: Integer, b: Integer) {
    this.prove(label, a, b);
    this.prove(label, b, a);
  }

  release() {
    this.identities.clear();
  }
  cut(): never {
    throw new Cut();
  }
}

export function induct(run: (path: Path) => void) {
  const todo: number[][] = [[]];
  const paths: Path[] = [];
  const pool = new Map<string, Instruction>();
  while (todo.length) {
    const path = new Path(todo.pop()!, todo, pool);
    try {
      run(path);
    } catch (error) {
      if (error instanceof Infeasible) continue;
      if (!(error instanceof Cut)) throw error;
    }
    if (!path.claims.length) throw new Error("Unverified path");
    path.release();
    paths.push(path);
  }
  if (!paths.length) throw new Error("Empty induction domain");
  return paths;
}

// Each replay specializes control and object identity, leaving names in Int
// free. Emit the residual program and its arithmetic verification conditions.
// Use only hypotheses in scope *before* a claim. A later test may strengthen
// the path condition, and cannot justify an earlier assertion.
const parameters = (bounds: readonly Bound[]) => [
  ...new Set(bounds.flatMap(([a, b]) => [term(a).name, term(b).name]).filter(Boolean)),
];
const conjunction = (bounds: readonly Bound[]) =>
  [...new Set(bounds.map(formula))].join(" /\\ ") || "TRUE";

export function residual(paths: readonly Path[]) {
  const header = (name: string) =>
    "---- MODULE " + name + " ----\nEXTENDS Integers, Sequences, TLAPS\n";
  let readsChecked = 0;
  let assertions = 0;
  const theorems = new Set<string>();
  const seen = new Set<string>();
  for (const path of paths) {
    // Forward substitution using the two Read-over-Put laws below.
    // Induction over pc starts with an empty store and valid = TRUE.
    // Last writers are tracked separately per path, never across a cut.
    const heap = new Map<string, string>();
    let index = 0;
    for (const [pc, op] of path.program.entries()) {
      if (op.kind === "write") heap.set(op.address, op.value);
      if (op.kind === "read") {
        if (!heap.has(op.address) || heap.get(op.address) !== op.value)
          path.fail("state transition " + op.source + " at " + pc);
        readsChecked++;
      }
      if (op.kind !== "assert") continue;
      assertions++;
      if (op.value === "TRUE") continue;
      const obligation = path.goals[index++];
      if (obligation?.pc !== pc || op.value !== "(" + formula(obligation.goal) + ")")
        path.fail("unlinked assertion at " + pc);
      const { limit, goal } = obligation;
      if (show(goal[0]) === show(goal[1])) continue;
      const assumptions = path.guards.slice(0, limit);
      const key = conjunction(assumptions) + " => " + formula(goal);
      if (seen.has(key)) continue;
      seen.add(key);
      // Shrink each certificate. The independent TLA-ts prover checks
      // entailment again, without trusting the difference-graph search.
      for (let i = assumptions.length - 1; i >= 0; i--) {
        if (!witness([...assumptions.filter((_, j) => i !== j), negate(goal)]))
          assumptions.splice(i, 1);
      }
      const vars = parameters([...assumptions, goal]);
      if (!vars.length) continue;
      const quantifier = "\\A " + vars.join(", ") + " \\in Int : ";
      theorems.add(
        "THEOREM " +
          quantifier +
          "(" +
          conjunction(assumptions) +
          ") => Holds(TRUE, " +
          op.value +
          ") BY SMT DEF Holds",
      );
    }
    if (index !== path.goals.length) path.fail("missing assertion");
  }
  if (!assertions) throw new Error("No assertions");
  const lemmas = [...theorems];
  const batches = [header("Transitions") + algebra + rules + "\n====\n"];
  for (let i = 0; i < lemmas.length; i += 20) {
    batches.push(header("Obligations" + i) + algebra + lemmas.slice(i, i + 20).join("\n") + "\n====\n");
  }
  return {
    batches,
    readsChecked,
    assertions,
    // Split only the output files, never the symbolic domain. Each program
    // starts at the entry or an inductive hypothesis and ends at a cut.
    *models() {
      for (let start = 0; start < paths.length; start += 64) {
        const name = "SourcePaths" + start;
        const programs = paths.slice(start, start + 64).map((path, i) => {
          const vars = [...new Set([...parameters(path.guards), ...path.variables])];
          const exists = vars.length ? "\\E " + vars.join(", ") + " \\in Int : " : "";
          return (
            "\\* " +
            path.trace.join(" / ") +
            "\n" +
            "\\* " +
            [...new Set(path.claims)].join(", ") +
            "\n" +
            "Path" +
            i +
            " == " +
            exists +
            "(" +
            conjunction(path.guards) +
            ")\n" +
            "    /\\ code = <<" +
            path.operations.join(",\n        ") +
            ">>"
          );
        });
        const init = programs.map((_, i) => "Path" + i).join(" \\/ ");
        const source =
          header(name) +
          "VARIABLES code, valid, heap, pc\n" +
          algebra +
          machine +
          "\n" +
          programs.join("\n\n") +
          "\nInit == (" +
          init +
          ") /\\ Empty\n====\n";
        yield { name, source };
      }
    },
  };
}

// This is also the algebra used by the checked rewrite rules. A failed
// read goes to the error state, so a bad specialization cannot silently
// eliminate a source path. Calls must find the original environment,
// and returns must match the active call.
const algebra = String.raw`
Put(m,k,v) == [i \in DOMAIN m \cup {k} |-> IF i = k THEN v ELSE m[i]]
Read(m,k,v) == k \in DOMAIN m /\ m[k] = v
Holds(ok, condition) == ok /\ condition
Address(op) == <<op[2],op[3]>>
Store(m,op) == Put(m,Address(op),op[4])
Load(ok,m,op) == Holds(ok,Read(m,Address(op),op[4]))
Advance(i,ok) == IF ok THEN i+1 ELSE 0
`;

const tags = (names: string[]) => "{" + names.map((name) => JSON.stringify(name)).join(", ") + "}";
const dispatch = String.raw`
Writes == ${tags(writes)}
Reads == ${tags(reads)}
Events == ${tags(events)}
Passed(ok,m,op) ==
  IF op[1] \in Reads THEN Load(ok,m,op)
  ELSE IF op[1] = "assert" THEN Holds(ok,op[4])
  ELSE op[1] \in Writes \cup Events
Updated(m,op) == IF op[1] \in Writes THEN Store(m,op) ELSE m
`;

const rules = dispatch + String.raw`
THEOREM \A m,w,r :
  Address(w) = Address(r) => (Load(TRUE,Store(m,w),r) <=> r[4] = w[4])
  BY SMT DEF Load, Store, Address, Holds, Read, Put
THEOREM \A m,w,r :
  Address(w) # Address(r) => (Load(TRUE,Store(m,w),r) <=> Load(TRUE,m,r))
  BY SMT DEF Load, Store, Address, Holds, Read, Put
THEOREM \A m,op :
  op[1] \in Writes => Updated(m,op) = Store(m,op)
  BY SMT DEF Updated, Writes, Store, Put, Address
THEOREM \A m,op :
  op[1] \notin Writes => Updated(m,op) = m
  BY SMT DEF Updated, Writes, Store, Put, Address
THEOREM \A m,op :
  op[1] \in Reads => (Passed(TRUE,m,op) <=> Load(TRUE,m,op))
  BY SMT DEF Passed, Reads, Writes, Events, Load, Address, Holds, Read
THEOREM \A m,op :
  op[1] = "assert" => (Passed(TRUE,m,op) <=> op[4])
  BY SMT DEF Passed, Reads, Writes, Events, Load, Address, Holds, Read
THEOREM \A m,op :
  op[1] \in Writes \cup Events => Passed(TRUE,m,op)
  BY SMT DEF Passed, Reads, Writes, Events, Load, Address, Holds, Read
THEOREM \A i \in Int : Advance(i,TRUE) = i+1 /\ Advance(i,FALSE) = 0
  BY SMT DEF Advance
`;

const machine = dispatch + String.raw`
Empty == valid /\ heap = <<>> /\ pc = 1
Next ==
  /\ valid /\ pc <= Len(code)
  /\ LET op == code[pc]
         passed == Passed(valid,heap,op)
     IN /\ pc' = Advance(pc,passed)
        /\ valid' = passed
        /\ heap' = Updated(heap,op)
        /\ UNCHANGED code
Safe == valid
`;
