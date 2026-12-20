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

export class Path {
  readonly guards: Bound[] = [];
  readonly trace: string[] = [];
  readonly claims: string[] = [];
  readonly goals: { limit: number; goal: Bound }[] = [];
  readonly operations: string[] = [];
  private identities = new Map<unknown, number>();

  value(x: unknown): string {
    if (x instanceof Term || typeof x === "number") return show(x);
    if (typeof x === "boolean") return x ? "TRUE" : "FALSE";
    if (typeof x === "string") return JSON.stringify(x);
    if (x === undefined || x === null) return JSON.stringify(String(x));
    if (!this.identities.has(x)) this.identities.set(x, this.identities.size + 1);
    return JSON.stringify(typeof x + this.identities.get(x));
  }
  step(op: string, ...values: unknown[]) {
    this.operations.push("<<" + [op, ...values].map((x) => this.value(x)).join(", ") + ">>");
  }
  private choices: number[] = [];
  constructor(
    private plan: number[],
    private todo: number[][],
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
    this.guards.push(yes ? bound : no);
    return yes;
  }

  check(label: string, ok: boolean) {
    if (ok !== true) this.fail(label);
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
    const goal: Bound = [a, b];
    if (witness([...this.guards, negate(goal)])) this.fail(label + " (" + formula(goal) + ")");
    this.claims.push(label);
    this.goals.push({ limit: this.guards.length, goal });
    this.operations.push('<<"assert", ' + JSON.stringify(label) + ", (" + formula(goal) + ")>>");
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
  while (todo.length) {
    const path = new Path(todo.pop()!, todo);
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

export function residual(paths: readonly Path[], revision: string) {
  const header = (name: string) =>
    "---- MODULE " +
    name +
    ' ----\nEXTENDS Integers, Sequences, TLAPS\nRevision == "' +
    revision +
    '"\n';
  const theorems = new Set<string>();
  const seen = new Set<string>();
  for (const path of paths) {
    for (const { limit, goal } of path.goals) {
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
          ") => " +
          formula(goal) +
          " BY SMT",
      );
    }
  }
  if (!theorems.size) throw new Error("No symbolic obligations");
  const lemmas = [...theorems];
  const batches: string[] = [];
  for (let i = 0; i < lemmas.length; i += 20) {
    batches.push(header("Obligations" + i) + lemmas.slice(i, i + 20).join("\n") + "\n====\n");
  }
  return {
    batches,
    // Split only the output files, never the symbolic domain. Each program
    // starts at the entry or an inductive hypothesis and ends at a cut.
    *models() {
      for (let start = 0; start < paths.length; start += 64) {
        const name = "SourcePaths" + start;
        const programs = paths.slice(start, start + 64).map((path, i) => {
          const vars = parameters(path.guards);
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
          "VARIABLES code, valid, heap, closures, stack, pc\n" +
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

// Values, branch targets and addresses are specialized by symbolic
// execution. A store to a captured cell uses the defining activation's
// identity. Calling an observer never copies the defining environment.
const machine = String.raw`
Put(m,k,v) == [i \in DOMAIN m \cup {k} |-> IF i = k THEN v ELSE m[i]]
Empty == valid /\ heap = <<>> /\ closures = <<>> /\ stack = <<>> /\ pc = 1
Next ==
  /\ pc <= Len(code)
  /\ LET op == code[pc]
         tag == op[1]
     IN /\ pc' = pc + 1
        /\ heap' = IF tag \in {"bind","store","induction"}
                   THEN Put(heap, <<op[2],op[3]>>, op[4]) ELSE heap
        /\ closures' = IF tag = "closure"
                       THEN Put(closures,op[2],<<op[3],op[4]>>) ELSE closures
        /\ stack' = CASE tag = "call" -> <<op[2]>> \o stack
                       [] tag = "return" -> Tail(stack)
                       [] OTHER -> stack
        /\ valid' = IF tag = "assert" THEN valid /\ op[3] ELSE valid
        /\ UNCHANGED code
Safe == valid
`;
