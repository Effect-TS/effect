// Public source bindings and universally quantified arguments. The client
// never receives a syntax tree, a stack frame, or an interpreter reference.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { induct, residual, Term, type Path } from "./induction";
import { Evaluator, Opaque, Sources } from "./symbolic";
import { prove } from "../prover/prove";

export class Incomplete extends Error {}
export class Violation extends Error {}

export function requireThat(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Violation(message);
}

export class Domain {
  constructor(private readonly path: Path) {}
  oneOf<A>(...values: readonly A[]): A {
    return this.path.choose("alternative", values);
  }
  optional<K extends string, A>(key: K, value: () => A): Partial<Record<K, A>> {
    return this.oneOf(true, false) ? {} : { [key]: value() } as Record<K, A>;
  }
  opaque<A>(name: string): A {
    return new Opaque(name) as A;
  }
  integer(name: string, upper?: number, lower?: number): number {
    // The evaluator implements integer operators on Term. Client code
    // must pass the value through to the source, never coerce it.
    const term = new Term(name);
    if (upper !== undefined) this.path.assume(term, upper);
    if (lower !== undefined) this.path.assume(lower, term);
    return term as unknown as number;
  }
  // Quantified nonempty sequences with a distinguished head and
  // inaccessible arbitrary tail. Even a single tail lookup fails closed.
  cons<A>(first: A): readonly A[] {
    const size = new Term("size");
    this.path.assume(1, size);
    const unsupported = (): never => { throw new Incomplete("Observation of arbitrary tail"); };
    return new Proxy([first], {
      get(array, key) {
        if (key === "length") return size;
        if (key === Symbol.iterator) return array[Symbol.iterator];
        if (key === "0") return first;
        return unsupported();
      },
      set: unsupported, ownKeys: unsupported, defineProperty: unsupported,
      deleteProperty: unsupported, getOwnPropertyDescriptor: unsupported,
      has: (target, key) => key === Symbol.iterator ? Reflect.has(target, key) : unsupported(),
    });
  }
  collection<A>(kind: "array" | "iterable" | "record" | "custom"): A {
    if (kind === "custom")
      throw new Incomplete("Arbitrary prototypes, proxies, accessors and custom iteration protocols are not modeled");
    const size = new Term("size");
    this.path.assume(0, size);
    const unsupported = (): never => {
      throw new Incomplete("Quantified collection traversal needs an inductive summary");
    };
    const target = kind === "array" ? [] : kind === "record" ? {} : { [Symbol.iterator]: unsupported };
    // Deliberately no concrete elements or finite fallback. A proof that
    // doesn't observe the contents is parametric in all of them.
    return new Proxy(target, {
      get(object, key) {
        if (kind === "array" && key === "length") return size;
        if (key === Symbol.iterator) return Reflect.get(object, key);
        return unsupported();
      },
      has(object, key) {
        if (key === Symbol.iterator) return Reflect.has(object, key);
        return unsupported();
      },
      ownKeys: unsupported,
      getOwnPropertyDescriptor: unsupported,
      set: unsupported,
      defineProperty: unsupported,
      deleteProperty: unsupported,
      setPrototypeOf: unsupported,
      preventExtensions: unsupported,
    }) as A;
  }
}

export interface Binding {
  module: string;
  name: string;
}

export type Library<Api> = { readonly [K in keyof Api]: Binding };

export function publicModule<Api>(url: string): Library<Api> {
  const module = fileURLToPath(url);
  return new Proxy({} as Library<Api>, {
    get: (_, name) => ({ module, name: String(name) }),
  });
}

export interface Contract<Api> {
  readonly name: string;
  readonly check: (api: Api, domain: Domain) => boolean;
  readonly evaluateLoops?: boolean;
}

export async function verify<Api>(
  library: Library<Api>,
  contract: Contract<Api>,
  overrides: ReadonlyMap<string, string> = new Map(),
) {
  const files = new Map(overrides);
  const sources = new Sources({
    get(file) {
      if (!files.has(file)) files.set(file, readFileSync(file, "utf8"));
      return files.get(file);
    },
  });
  const paths = induct((path) => {
    const vm = new Evaluator(sources, {
      path,
      globals: {
        undefined, Symbol, Object, Array, Map, WeakMap, Set, WeakSet, Reflect,
        Number, Math, ArrayBuffer, Date, RegExp, globalThis: { Array },
      },
      loop() {
        if (!contract.evaluateLoops) throw new Incomplete("No inferred inductive invariant for a source loop");
      },
      read: (object, key) => object[key],
      write(object, key, value) { object[key] = value; },
    });
    const api = new Proxy({} as object, {
      get(_, property) {
        const binding = library[property as keyof Api];
        return vm.exported(binding.module, binding.name);
      },
    }) as Api;
    const ok = contract.check(api, new Domain(path));
    requireThat(ok === true, contract.name);
    path.check(contract.name, ok);
  });
  const { batches, readsChecked } = residual(paths);
  const evidence = [];
  for (const source of batches) {
    const result = await prove({ source, workers: 1 });
    evidence.push({source, statuses: result.obligations.map(o => o.status)});
    if (!result.obligations.length || result.omittedProofCount || result.missingProofCount ||
        result.obligations.some((o) => o.status !== "proved" && o.status !== "trivial"))
      throw new Incomplete("Undischarged transition obligations");
  }
  return { paths: paths.length, readsChecked, evidence };
}

export interface Specification<Input, State, Event> {
  readonly initial: (input: Input) => State;
  readonly always: Readonly<Record<string, (state: State, event: Event) => boolean>>;
  readonly eventually: Readonly<Record<string, {
    pending: (state: State) => boolean;
    assumes: readonly string[];
  }>>;
  readonly observe: (state: State, event: Event) => void;
}

// An edge predicate is required at every reachable prefix, including the
// empty prefix. A pending response must clear on every fair maximal run.
export function obligations<I, S, E>(spec: Specification<I, S, E>) {
  return [
    ...Object.entries(spec.always).map(([name, predicate]) =>
      ({ kind: "safety" as const, name, predicate })),
    ...Object.entries(spec.eventually).map(([name, response]) =>
      ({ kind: "response" as const, name, ...response })),
  ];
}

export function monitor<I, S, E>(spec: Specification<I, S, E>, input: I) {
  const state = spec.initial(input);
  const rules = obligations(spec);
  return {
    emit(event: E) {
      for (const rule of rules) {
        if (rule.kind === "safety") requireThat(rule.predicate(state, event), rule.name);
      }
      spec.observe(state, event);
    },
    // Call only at a maximal execution, never on a prefix that could continue.
    end() {
      for (const rule of rules) {
        if (rule.kind === "response") requireThat(!rule.pending(state), rule.name);
      }
    },
  };
}

export interface Client<Api, I, Program, E, Partition extends string> {
  readonly input: (domain: Domain, partition: Partition) => I;
  readonly invoke: (api: Api, input: I) => Program;
  readonly execute: (api: Api, program: Program, input: I, emit: (event: E) => void) => void | Promise<void>;
}

export async function analyze<Api, I, S, E, Program, Partition extends string>(
  library: Library<Api>,
  client: Client<Api, I, Program, E, Partition>,
  spec: Specification<I, S, E> & {
    readonly inputs: readonly Partition[];
    readonly alphabet: readonly string[];
    readonly assumptions: Readonly<Record<string, string>>;
    readonly openQuestions: Readonly<Record<string, string>>;
    readonly construction: string;
    readonly returns: (api: Api, program: Program) => boolean;
  },
  overrides?: ReadonlyMap<string, string>,
) {
  const rules = obligations(spec);
  const outcomes: Array<{
    name: string;
    kind: "return" | "safety" | "response";
    status: "proved" | "unproved" | "violated";
    reason?: string;
    missing?: readonly string[];
    assumes?: readonly string[];
  }> = [];
  const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
  const result = (name: string, kind: "return" | "safety" | "response", error: unknown) => ({
    name, kind, status: error instanceof Violation ? "violated" as const : "unproved" as const,
    reason: describe(error),
  });
  if (!spec.inputs.length || !rules.length) throw new Incomplete("Empty specification");
  const construction = [];
  for (const partition of spec.inputs) {
    const name = spec.construction + " / " + partition;
    try {
      const certificate = await verify(library, {
        name,
        check(api, domain) {
          const program = client.invoke(api, client.input(domain, partition));
          return spec.returns(api, program);
        },
      }, overrides);
      construction.push({ partition, ...certificate });
      outcomes.push({ name, kind: "return", status: "proved" });
    } catch (error) {
      outcomes.push(result(name, "return", error));
    }
  }

  // Translation is separate for each input domain. A finite execution
  // cannot discharge preservation or exclude infinite stuttering.
  const translation = [];

  for (const partition of spec.inputs) {
    try {
      await verify(library, {
        name: "observable transitions",
        check(api, domain) {
          const input = client.input(domain, partition);
          const program = client.invoke(api, input);
          let trace: ReturnType<typeof monitor<I, S, E>> | undefined;
          const getTrace = () => trace ??= monitor(spec, input);
          const run = client.execute(api, program, input, (e) => getTrace().emit(e));
          if (run !== undefined) throw new Incomplete("No symbolic asynchronous transition relation");
          getTrace().end();
          return true;
        },
      }, overrides);
      translation.push({ partition, reason: "Only a finite trace was translated" });
    } catch (error) {
      translation.push({ partition, reason: describe(error) });
    }
  }
  // A partial observation can miss earlier events. Even a failed predicate
  // on that projection is insufficient for a source-level counterexample.
  for (const rule of rules) {
    const { name, kind } = rule;
    const missing = kind === "safety"
      ? ["initiation", ...spec.alphabet.map(event => "preservation / " + event), "preservation / silent step"]
      : ["maximal finite runs", "fair infinite runs", "well-founded progress"];
    outcomes.push({
      name, kind, status: "unproved", missing,
      assumes: kind === "response" ? rule.assumes : undefined,
      reason: "No complete symbolic transition relation for the public events",
    });
  }
  const status = outcomes.some(o => o.status === "violated") ? "violated" :
    outcomes.every(o => o.status === "proved") ? "proved" : "incomplete";
  return {
    status, construction, translation, outcomes,
    assumptions: spec.assumptions, openQuestions: spec.openQuestions,
    outstanding: ["event coverage", "all environment transitions", "all schedules"],
  };
}
