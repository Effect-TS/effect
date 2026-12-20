// Relational abstract interpretation of a sequence transformation. No
// library operations are intercepted. The only leaf operations modeled
// here are JavaScript array operations and inputs supplied by the caller.
import { readFileSync } from "node:fs";
import { prove } from "../prover/prove";
import { Domain, Incomplete, type Library, Violation } from "./contracts";
import { add, induct, type Path, residual, show, Term } from "./induction";
import { Evaluator, Opaque, Sources } from "./symbolic";

type Value = any;
type Locations<V> = Map<object, Map<PropertyKey, V>>;
function locations<V>(all: Locations<V>, object: object) {
  let keys = all.get(object);
  if (!keys) all.set(object, keys = new Map());
  return keys;
}
function unsupported(reason: string): never { throw new Incomplete(reason); }

export type SequenceLaw = {
  readonly name: string;
  readonly terminal: true;
} | {
  readonly name: string;
  readonly constant: unknown;
} | {
  readonly name: string;
  readonly position: (i: number) => number;
  readonly equal: (a: unknown, b: unknown) => boolean;
}

type Edge = {
  kind: "empty" | "extend" | "publish";
  guards: string[];
  projection: string[];
  allocation?: number;
  reversed?: boolean;
  writes: string[];
  reads: string[];
  returned?: string | undefined;
  extent?: string;
};

interface Scenario<Api> {
  readonly invoke: (api: Api, input: unknown[], domain: Domain) => unknown;
  readonly terminal?: ((api: Api, value: unknown) => unknown) | undefined;
  readonly element: (api: Api, value: unknown) => unknown;
  readonly output: (result: Value) => unknown;
}

function translate<Api>(path: Path, sources: Sources, library: Library<Api>,
  scenario: Scenario<Api>, law: SequenceLaw, edges: Edge[]) {
  const n = new Term("n");
  const k = new Term("k");
  path.assume(0, n);
  const size = scenario.terminal ? new Term("size") : n;
  if (scenario.terminal) path.assume(add(n,1), size);
  const distinguished = new Opaque("arbitrary distinguished payload");
  let reached = false;
  const inputs: unknown[] = new Proxy([], {
    get(target, key) {
      if (key === "length") return size;
      if (key === Symbol.iterator) return target[Symbol.iterator];
      return unsupported("Native sequence observation");
    },
    ownKeys: () => unsupported("Input enumeration"),
    set: () => unsupported("Mutable input"),
    getOwnPropertyDescriptor: () => unsupported("Reflective input access"),
  });
  const values: Array<{ program: Value; value: Opaque }> = [];
  const changes: Locations<Value> = new Map();
  const counters: Locations<Term> = new Map();
  const arrays = new Map<Value[], Value[]>();
  const allocated = new Map<Value[], number>();
  const vectors = new Set<Value[]>();
  const inspected = new Set<object>();
  let head: object | undefined;
  let preserve: ReturnType<Evaluator["inductionHead"]>;
  let output: Value[] | undefined;
  let reversed = false;
  const writes: string[] = [];
  const jobs: Function[] = [];
  const reads: string[] = [];

  function emit(kind: Edge["kind"], returned?: string) {
    if (jobs.length) unsupported("Outstanding promise reactions at " + kind + " need a scheduler invariant");
    if ("position" in law && kind !== "empty" && !output) unsupported("No inferred output relation");
    const guards = path.guards.map(([a,b]) => show(a) + " <= " + show(b));
    const extent = output && vectors.has(output) ? "n" : undefined;
    if ("position" in law && extent && writes.length !== (kind === "extend" ? 2 : 1)) unsupported("Incomplete indexed write history");
    edges.push({ kind, guards, reads, returned, projection: path.project(["n","k"]), allocation: output && allocated.get(output), reversed, writes, extent });
    path.check(kind, true);
  }

  // The parameters of the next activation must be identical up to the
  // freshly constructed input value. Check its prototype, keys and fields.
  function checkFrame() {
    const [prior, next] = values;
    if (!prior || !next || values.length !== 2) unsupported("Non-unit input stride");
    const a = prior.program, b = next.program;
    if (a === b || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b) ||
        Reflect.ownKeys(a).length !== Reflect.ownKeys(b).length) unsupported("Input representation changed");
    for (const key of Reflect.ownKeys(a)) {
      const l = Object.getOwnPropertyDescriptor(a, key)!;
      const r = Object.getOwnPropertyDescriptor(b, key);
      if (!r || !("value" in l) || !("value" in r) || l.writable !== r.writable ||
          l.enumerable !== r.enumerable || l.configurable !== r.configurable ||
          (l.value === prior.value ? r.value !== next.value : l.value !== r.value))
        unsupported("Unproved input substitution");
    }
    const same = (old: Value, current: Value) => old === a ? current === b : old === current;
    preserve(same);
    for (const [object, keys] of changes) for (const [key, old] of keys) {
      const current = (object as Value)[key];
      if (counters.get(object)?.has(key)) path.prove("counter remains natural", 0, current);
      else if (object !== b && !same(old, current)) unsupported("Heap frame changed");
    }
    for (const [array, before] of arrays) {
      if (array.length !== before.length || !before.every((x,i) => same(x, array[i])))
        unsupported("Array frame changed");
    }
    if (reversed) unsupported("Permutation during recurrence");
  }

  const vm = new Evaluator(sources, {
    path,
    globals: { undefined, Symbol, Object, Array, Map, WeakMap, Set, WeakSet, Reflect,
      Number, Math, ArrayBuffer, Date, RegExp, Promise, Error: class extends Error {}, globalThis: { Array } },
    vector(length) {
      path.equal("vector extent",length,size);
      const array: Value[] = [];
      allocated.set(array,allocated.size);
      vectors.add(array);
      return array;
    },
    allocate(array) { if (!head) allocated.set(array, allocated.size); },
    loop(activation) {
      if (!values.length || reached) return;
      if (!head) {
        // Abstract at a dynamic back edge, then check the entire path
        // to the next visit of that very activation or to public return.
        if (values.length !== 1) unsupported("No input-aligned recurrence");
        head = activation;
        path.assume(0, k);
        path.assume(add(k, 1), n);
        preserve = vm.inductionHead(k);
        let id = 0;
        for (const [o, keys] of changes) for (const key of keys.keys()) {
          const value = (o as Value)[key];
          if (Number.isSafeInteger(value) && value > 0) {
            const t = new Term("counter" + id++);
            path.assume(0, t);
            locations(counters, o).set(key, t);
          }
        }
        changes.clear();
      } else if (activation === head && values.length > 1) {
        checkFrame();
        path.prove("arbitrary extension", add(k, 2), n);
        emit("extend");
        path.cut();
      }
    },
    native(fn, receiver, args) {
      if (fn === Promise.prototype.then) {
        if (args.length !== 1 || typeof args[0] !== "function") unsupported("Promise reaction");
        jobs.push(args[0]);
        return { value: new Opaque("pending promise") };
      }
      if (!head) return;
      if (fn === Array.prototype.push && args.length === 1 && args[0] === values[0]!.value) {
        if (output || !allocated.has(receiver) || receiver.length || inspected.has(receiver) || arrays.has(receiver))
          unsupported("Cannot establish fresh append-only accumulator");
        output = receiver;
        writes.push("len");
        if ("equal" in law) path.check("same payload", law.equal(values[0]!.value, args[0]));
        return { value: add(k, 1) };
      }
      if (output && receiver === output && fn === Array.prototype.reverse && !args.length) {
        reversed = !reversed;
        return { value: output };
      }
      if (output && (receiver === output || args.includes(output))) unsupported("Escaped accumulator via " + fn.name);
      if (fn === Array.prototype.push || fn === Array.prototype.pop) {
        if (!arrays.has(receiver)) arrays.set(receiver, receiver.slice());
        return;
      }
      if (fn === Array.prototype.includes || fn === String.prototype.includes) return;
      if (fn === Symbol.for || fn === String.prototype.charCodeAt) return;
      if (fn === Object.getOwnPropertyDescriptor || fn === Object.isExtensible) return;
      if (fn === Object.create && args.length === 1) return;
      if (fn === Promise.resolve && !args.length) return;
      if (fn === Number.isInteger) return args[0] instanceof Term ? { value: true } : undefined;
      unsupported("Unsupported native operation on inductive path: " + fn.name);
    },
    read(object, key) {
      if (vectors.has(object)) return key === "length" ? size : unsupported("Observation of vector");
      if (object === inputs && (key instanceof Term || typeof key === "number")) {
        path.prove("lower input bound", 0, key);
        reads.push(show(key));
        if (reached) unsupported("Observation of arbitrary suffix");
        path.prove("upper input bound", add(key, 1), size);
        path.equal("input ordinal", key, head ? add(k, 1) : 0);
        if (scenario.terminal && path.le(n,key)) {
          path.equal("distinguished occurrence", key, n);
          reached = true;
          return scenario.terminal(api, distinguished);
        }
        const value = new Opaque("arbitrary payload");
        const program = scenario.element(api, value);
        values.push({ value, program });
        return program;
      }
      if (head && Array.isArray(object) && key !== "push" && key !== "reverse") {
        if (object === output) unsupported("Observation of accumulated data");
        inspected.add(object);
      }
      const fresh = counters.get(object)?.get(key);
      if (fresh && !changes.get(object)?.has(key)) return fresh;
      return object[key];
    },
    write(object, key, value) {
      if (vectors.has(object)) {
        if (output && output !== object || !values.length || !Object.is(values.at(-1)!.value, value))
          unsupported("Unrelated indexed write");
        path.equal("indexed write at input ordinal", key, head ? add(k,1) : 0);
        writes.push(show(key));
        output = object;
        return;
      }
      if (object === output) unsupported("Indexed accumulator mutation");
      if (head && Array.isArray(object)) inspected.add(object);
      const keys = locations(changes, object);
      if (!keys.has(key)) keys.set(key, object[key]);
      object[key] = value;
    },
  });
  const api = new Proxy({}, { get(_, key) {
    const binding = library[key as keyof Api];
    return vm.exported(binding.module, binding.name);
  } }) as Api;
  const result = scenario.output(scenario.invoke(api, inputs, new Domain(path)));
  if ("terminal" in law) path.check("return distinguished payload without reading suffix", reached && result === distinguished);
  if ("constant" in law && !Object.is(result, law.constant)) throw new Violation(law.name);
  const returned = result === distinguished ? "v" : result === undefined ? '"undefined"' : "sequence";
  if (!head) {
    path.equal("empty input", n, 0);
    if ("position" in law) path.check("empty publication", Array.isArray(result) && result.length === 0);
    emit("empty", returned);
  } else {
    path.equal("last position", add(k, 1), n);
    path.check("publication", (!("position" in law) || result === output) && values.length === 1);
    emit("publish", returned);
  }
}

// Project both sequences at a universally quantified position. Values
// are unrestricted. The only representation operation is identity.
function refinementModule(edges: Edge[], law: SequenceLaw) {
  const branch = (kind: Edge["kind"]) => {
    const cases = edges.filter(e => e.kind === kind);
    if (!cases.length) unsupported("Missing " + kind + " transition");
    return cases.map(e => "(" + e.projection.join(" /\\ ") + ")").join(" \\/ ");
  };
  const empty = branch("empty"), step = branch("extend"), exit = branch("publish");
  const coverage = String.raw`---- MODULE Refinement ----
EXTENDS Integers, TLAPS
Empty(n) == ${empty}
Extend(n,k) == ${step}
Publish(n,k) == ${exit}
THEOREM \A n \in Int : Empty(n) <=> n = 0 BY SMT DEF Empty
THEOREM \A n,k \in Int : Extend(n,k) <=> (0 <= k /\ k+1 < n) BY SMT DEF Extend
THEOREM \A n,k \in Int : Publish(n,k) <=> (0 <= k /\ k+1 = n) BY SMT DEF Publish
`;
  if (!("position" in law)) {
    const first = edges.find(e => e.kind === "empty")!;
    const last = edges.find(e => e.kind === "publish")!;
    const terminal = "terminal" in law;
    if (!terminal && law.constant !== undefined) unsupported("Unsupported constant projection");
    const expected = terminal ? "v" : '"undefined"';
    if (edges.some(e => e.kind === "empty" ? e.returned !== first.returned :
      e.kind === "publish" && e.returned !== last.returned)) unsupported("Path-dependent return");
    return coverage + String.raw`
Inv(n,k) == 0 <= k /\ k < n
InitialResult(v) == ${first.returned}
FinalResult(v) == ${last.returned}
THEOREM \A n \in Int : \A v : Empty(n) => InitialResult(v) = ${expected} BY SMT DEF Empty, InitialResult
THEOREM \A n \in Int : 0 < n => Inv(n,0) BY SMT DEF Inv
THEOREM \A n,k \in Int :
  Inv(n,k) /\ Extend(n,k) => Inv(n,k+1) /\ n - (k+1) < n - k BY SMT DEF Inv, Extend
THEOREM \A n,k \in Int : \A v :
  Inv(n,k) /\ Publish(n,k) => k+1 = n /\ FinalResult(v) = ${expected} BY SMT DEF Inv, Publish, FinalResult
${terminal ? String.raw`THEOREM \A n,k,size \in Int : n < size /\ Publish(n,k) =>
  ${last.reads.at(-1)} = n /\ ${last.reads.at(-1)} < size BY SMT DEF Publish` : ""}
====`;
  }
  if (law.equal !== Object.is) unsupported("Unknown payload relation");
  const slots = new Set(edges.filter(e => e.kind !== "empty").map(e => e.allocation));
  if (slots.size !== 1 || slots.has(undefined)) unsupported("Output alias differs across edges");
  const stores = edges.filter(e => e.kind === "extend");
  const last = edges.filter(e => e.kind === "publish");
  const indexed = stores[0]!.extent === "n";
  const reversed = last[0]!.reversed;
  if (last.some(e => e.reversed !== reversed) ||
      [...stores, ...last].some(e => (e.extent === "n") !== indexed) ||
      stores.some(e => e.writes.join() !== stores[0]!.writes.join()) ||
      last.some(e => e.writes.join() !== last[0]!.writes.join()))
    unsupported("Need a disjunction of output relations");
  const write = stores[0]!.writes.at(-1);
  const finalWrite = last[0]!.writes.at(-1);
  const initial = stores[0]!.writes[0];
  if (indexed && initial !== finalWrite) unsupported("Different initial writes");
  const j = new Term("j");
  const position = show(law.position(j as unknown as number));
  return coverage + String.raw`
Write(j,i,old,v) == IF j = i THEN v ELSE old
Position(n,j) == ${reversed ? "n - 1 - j" : "j"}
Inv(n,k,len,j,a,b) ==
  /\ 0 <= k /\ k < n /\ len = ${indexed ? "n" : "k"}
  /\ ((0 <= j /\ j < ${indexed ? "k+1" : "k"}) => a = b)
\* Initiation at the first input.
THEOREM \A n,j \in Int : \A a,b,v :
  0 < n => ${indexed ? `Inv(n,0,n,j,Write(j,${initial},a,v),Write(j,0,b,v))` : "Inv(n,0,0,j,a,b)"} BY SMT DEF Inv, Write
\* One source write and the corresponding entry in the public history.
THEOREM \A n,k,len,j \in Int : \A a,b,v :
  Extend(n,k) /\ Inv(n,k,len,j,a,b) =>
    /\ n - (k+1) < n - k
    /\ Inv(n,k+1,${indexed ? "len" : "len+1"},j,Write(j,${write},a,v),Write(j,${indexed ? "k+1" : "k"},b,v))
  BY SMT DEF Extend, Inv, Write
\* The final source step must publish the full sequence in contract order.
THEOREM \A n,k,len,j \in Int : \A a,b,v :
  Publish(n,k) /\ Inv(n,k,len,j,a,b) /\ 0 <= j /\ j < n =>
    /\ ${indexed ? "len" : "len+1"} = n
    /\ Position(n,j) = ${position}
    /\ ${indexed ? "a = b" : `Write(j,${finalWrite},a,v) = Write(j,k,b,v)`}
  BY SMT DEF Publish, Inv, Position, Write
====`;
}

export async function refine<Api>(library: Library<Api>, scenario: Scenario<Api>, law: SequenceLaw) {
  const files = new Map<string, string>();
  const sources = new Sources({ get(file) {
    if (!files.has(file)) files.set(file, readFileSync(file, "utf8"));
    return files.get(file);
  } });
  const edges: Edge[] = [];
  const paths = induct(path => translate(path, sources, library, scenario, law, edges));
  const { batches, readsChecked } = residual(paths);
  const module = refinementModule(edges, law);
  batches.push(module);
  const evidence = [];
  for (const source of batches) {
    const result = await prove({ source, workers: 1 });
    const statuses = result.obligations.map(o => o.status);
    if (!statuses.length || result.omittedProofCount || result.missingProofCount ||
        statuses.some(s => s !== "proved" && s !== "trivial")) {
      // A failed proof is not a counterexample. Check a symbolic family
      // of mismatches independently before calling this a violation.
      if (source === module && statuses.includes("failed") && "position" in law) {
        const expected = show(law.position(0));
        const witness = module.slice(0, module.indexOf("Inv(n,k,len")) +
          String.raw`THEOREM \A n \in Int : n > 1 => Position(n,0) # ${expected} BY SMT DEF Position
====`;
        const checked = await prove({ source: witness, workers: 1 });
        if (checked.obligations.length && !checked.omittedProofCount && !checked.missingProofCount &&
            checked.obligations.every(o => o.status === "proved" || o.status === "trivial"))
          throw new Violation("Position differs from the specified ordinal for all lengths greater than one");
      }
      unsupported("Undischarged TLA+ obligations " + statuses.join(", "));
    }
    evidence.push({ source, statuses });
  }
  return { name: law.name, edges, readsChecked, evidence };
}
