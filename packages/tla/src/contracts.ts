// Proves that functions satisfy their contracts.
//
// A contract is a TLA+ operator over a step (Values.tla). The function is
// compiled from its source, and every step it can take has to be one the
// contract allows. A contract that names the value a call returns also replaces
// the calls of its function in every other function: from the moment it is
// declared, but only while it is proved.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { closePool, proveApart } from "./checker/pool.ts"
import type { Proof } from "./checker/prove.ts"
import { compile, type Compiled, construct, type Step } from "./compiler/compile.ts"
import type { Entry, Run, World } from "./compiler/run.ts"
import type { Schema } from "./compiler/schema.ts"
import * as T from "./compiler/term.ts"

// A function that only builds a value. Contracts never see what the value is made
// of: they name it, as an operator over the arguments. What the operator stands
// for is taken from the function's source.
export interface Constructor {
  readonly name: string
  readonly as: string
  readonly enter: (run: Run) => Entry
  // The function builds other values too, depending on what it is given. The code
  // of such a function runs, and what it builds is recognized.
  readonly partly?: boolean | undefined
  // The theorem that says what the value means. When the source builds the value from
  // other ones, the proof has to use what those mean, or the contract says too little.
  readonly contract: string
}

export interface Contract {
  // What the contract is about, for people.
  readonly title: string
  // The function, by name, and how it is called: a receiver and arguments that
  // stand for all it can be called with.
  readonly name: string
  readonly enter: (run: Run) => Entry
  // The module and the operator that state the contract. When the operator is a
  // list of conjuncts, each is proved on its own, so a contract with many cases
  // is best written as "if the step does this, then that holds".
  readonly module: string
  readonly operator: string
  // What a call gives. A function that calls this one then waits for it, and
  // what happens in between is for the contract to say.
  readonly result?: ((run: Run) => Schema) | undefined
  // The function computes a value from what it captured and its arguments. Where
  // code calls it as if it were unknown, it still answers by this contract.
  readonly answers?: boolean | undefined
  // The constructors whose values this is the behaviour of.
  readonly of?: string | ReadonlyArray<string> | undefined
  // Facts this proof may use besides the client's.
  readonly facts?: ReadonlyArray<string> | undefined
}

export interface Client {
  // The folder of the modules that state the contracts and the theorems. They can be
  // in folders of their own.
  readonly directory: string
  // Facts the proofs may use, and operators they do not look into.
  readonly facts: ReadonlyArray<string>
  readonly opaque: ReadonlyArray<string>
  readonly world: (contract: World["contract"]) => World
  // Each may use the ones before it.
  readonly constructors: ReadonlyArray<Constructor>
  // The functions that must have a contract, or run as part of one that has.
  readonly mustCover?: (() => ReadonlyArray<string>) | undefined
  // The operator that says what a function without a contract may do, when a
  // function with one leaves it to run. It is assumed.
  readonly outside?: string | undefined
  // The operator that says what every function keeps to, given its name first. It is
  // part of each contract.
  readonly every?: string | undefined
  // In order: a function comes after the ones it calls.
  readonly contracts: ReadonlyArray<Contract>
}

const read = (path: string) => readFileSync(path, "utf8")
const values = read(fileURLToPath(new URL("./Values.tla", import.meta.url)))

// What there is to prove: the theorems, by module, and the client's contracts, by
// title. Each can be proved on its own: one that relies on another takes it as
// proved, and counts only if it is.
export interface Task {
  readonly proof: Proof
  readonly relies: ReadonlyArray<string>
  // The functions whose code ran.
  readonly ran: ReadonlyArray<string>
}

const together = 4
// How many functions the lemmas about Does take at once.
const several = 8
// A contract, with what every function keeps to.
const whole = ({ every }: Client, c: Contract) =>
  "(" + c.operator + "(a, v, b, w, e)" +
  (every ? " /\\ " + every + "(" + JSON.stringify(c.name) + ", a, v, b, w, e)" : "") + ")"
const isOf = (c: Contract, k: Constructor) => c.of === k.as || Array.isArray(c.of) && c.of.includes(k.as)

export function prepare(client: Client) {
  const names = namesOf(client)
  const modules = new Map([["Values", values], ["Names", namesModule(names)]])
  const files = readdirSync(client.directory, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tla"))
  const own = files.map((f) => basename(f, ".tla"))
  for (const [i, name] of own.entries()) {
    if (modules.has(name)) throw new Error("Two modules are called " + name)
    modules.set(name, read(join(client.directory, files[i]!)))
  }
  modules.set("Contracts", contractsModule(client))
  oneMeaning(modules)
  const world = worldWith(client, names, () => true)
  const theorems = ["Values", ...own, "Contracts"].filter((name) => /^(THEOREM|LEMMA)\b/m.test(modules.get(name)!))

  async function run(task: string, proofOf = cached): Promise<Task> {
    if (theorems.includes(task)) return { proof: await proofOf(task, modules), relies: [], ran: [] }
    const contract = client.contracts.find((c) => c.title === task)!
    const compiled = compile(world, contract.name, contract.enter)
    const stated = conjuncts(contract, modules, client)
    // A few steps to a module: a goal carries everything in its module.
    const named = compiled.steps.map((step, i) => ["Step" + i, step] as const)
    const groups = Array.from(
      { length: Math.ceil(named.length / together) },
      (_, i) => named.slice(i * together, (i + 1) * together)
    )
    const attempt = async (steps: typeof named, apart: boolean): Promise<Proof> => {
      const name = steps[0]![0] + "To" + steps.at(-1)![0]
      const text = stepsModule(name, steps, compiled, contract, stated, client, apart)
      const proof = await proofOf(name, new Map(modules).set(name, text))
      // All cases of a step are one goal. When that fails, each is tried on its
      // own, to say which one it is, and because less is asked at once.
      return proof.proved || apart ? proof : attempt(steps, true)
    }
    const steps = await Promise.all(groups.map((group) => attempt(group, false)))
    // The contracts of what it calls: a constructor's, or a function's own.
    const relies = client.contracts.filter((c) =>
      compiled.substituted.includes(c.name) && c.result ||
      client.constructors.some((k) => isOf(c, k) && compiled.substituted.includes(k.name))
    )
    return {
      proof: {
        module: contract.title,
        goals: steps.reduce((n, p) => n + p.goals, 0),
        unproved: steps.flatMap((p) => p.unproved.map((u) => ({ ...u, location: p.module + " " + u.location }))),
        proved: steps.every((p) => p.proved)
      },
      relies: relies.map((c) => c.title),
      ran: [...compiled.code.keys()]
    }
  }
  return { tasks: [...theorems, ...client.contracts.map((c) => c.title)], run, missing: missingIn(client, modules) }
}

// What is missing in the contracts of the constructors: one that does not exist, or whose
// proof does not use the contracts of what the value is built from.
function missingIn(client: Client, modules: ReadonlyMap<string, string>): Array<string> {
  const facts = new Map<string, string>()
  const values = new Map<string, string>()
  for (const [module, text] of modules) {
    for (const m of text.matchAll(/^(LEMMA |THEOREM )?(\w+)(?:\([^)\n]*\))? ==([\s\S]*?)(?=^\S|(?![\s\S]))/gm)) {
      if (m[1]) facts.set(m[2]!, m[3]!)
      else if (module === "Names") values.set(m[2]!, m[3]!)
    }
  }
  // All the facts a proof rests on: the ones after BY, and the ones those rest on.
  const relies = (name: string, seen = new Set<string>()): Set<string> => {
    if (!facts.has(name) || seen.has(name)) return seen
    seen.add(name)
    for (const [, cited] of facts.get(name)!.matchAll(/\bBY ([^\n]*(?:\n +[^<\s][^\n]*)*)/g)) {
      for (const [word] of cited!.matchAll(/\w+/g)) relies(word, seen)
    }
    return seen
  }
  return client.constructors.flatMap(({ as, contract }) => {
    if (!facts.has(contract)) return ["there is no " + contract + ", which says what " + as + " means"]
    const used = relies(contract)
    return client.constructors
      .filter((part) =>
        part.as !== as && new RegExp("\\b" + part.as + "\\(").test(values.get(as)!) && !used.has(part.contract)
      )
      .map((part) => contract + " does not use " + part.contract)
  })
}

// Proves everything, prints what is and is not proved, and fails the process if
// anything is not.
export async function main(client: Client) {
  const { missing, run, tasks } = prepare(client)
  const done = new Map(await Promise.all(tasks.map(async (task) => [task, await run(task)] as const)))
  closePool()
  for (const [name, { proof, relies }] of done) {
    const without = relies.filter((r) => !done.get(r)!.proof.proved)
    const proved = proof.proved && without.length === 0
    if (!proved) process.exitCode = 1
    process.stdout.write((proved ? "proved      " : "NOT PROVED  ") + name + "\n")
    for (const u of proof.unproved) process.stdout.write("  " + u.location + " " + u.reason + "\n")
    for (const r of without) process.stdout.write("  relies on: " + r + "\n")
  }
  for (const problem of missing) {
    process.exitCode = 1
    process.stdout.write("NO CONTRACT  " + problem + "\n")
  }
  const covered = new Set([...client.contracts.map((c) => c.name), ...[...done.values()].flatMap((t) => t.ran)])
  for (const name of client.mustCover?.() ?? []) {
    if (covered.has(name)) continue
    process.exitCode = 1
    process.stdout.write("NO CONTRACT  " + name + "\n")
  }
}

// The client's names, and one for each constructor.
function namesOf(client: Client): Array<T.Named> {
  const names = [...client.world(() => undefined).names ?? []]
  for (const c of client.constructors) {
    names.push({ name: c.as, ...construct(worldWith(client, names, () => true), c.name, c.enter) })
  }
  return names
}

// A call of a constructor is replaced by its name. All that is known about the
// value is what its contracts say, so they must be proved.
const worldWith = (client: Client, names: ReadonlyArray<T.Named>, proved: (title: string) => boolean): World => ({
  ...client.world((name) => {
    const constructor = client.constructors.find((c) => c.name === name && !c.partly)
    if (constructor) {
      const arity = names.find((n) => n.name === constructor.as)?.arity ?? 0
      return {
        // A missing argument is undefined, and an extra one is ignored.
        decision: () => ({
          kind: "pure",
          term: (_, args) => T.app(constructor.as, ...Array.from({ length: arity }, (_, i) => args[i] ?? T.UNDEFINED))
        }),
        proved: () => client.contracts.filter((c) => isOf(c, constructor)).every((c) => proved(c.title))
      }
    }
    const contract = client.contracts.find((c) => c.name === name)
    return contract?.result && {
      decision: (run) => ({ kind: "split", result: contract.result!(run) }),
      proved: () => proved(contract.title)
    }
  }),
  names
})
export const contractWorld = (client: Client, proved: (title: string) => boolean): World =>
  worldWith(client, namesOf(client), proved)

// The names the steps use, for contracts to use too.
const namesModule = (names: ReadonlyArray<T.Named>) =>
  "---- MODULE Names ----\n\\* Generated: values the compiled steps print by name.\nEXTENDS Values\n\n" +
  names.map((n) => {
    const holes = Array.from({ length: n.arity }, (_, i) => new T.Sym("x" + (i + 1)))
    return n.name + "(" + holes.map((h) => h.hint).join(", ") + ") == " +
      T.show(n.value(...holes.map(T.sym)), (s) => s.hint) + "\n"
  }).join("") + "====\n"

// Generated: what any function with a contract may do, by its contracts alone.
// Theorems about how functions work together are stated on it.
const contractsModule = (client: Client) =>
  "---- MODULE Contracts ----\n\\* Generated: a step of any function with a contract.\nEXTENDS " +
  [...new Set(client.contracts.map((c) => c.module))].join(", ") + "\n\n" +
  "\\* The functions with a contract.\nKnown == {" +
  [...new Set(client.contracts.map((c) => JSON.stringify(c.name)))].join(", ") + "}\n" +
  "Does(a, v, b, w, e) ==\n" +
  client.contracts.map((c) => "  \\/ Owner(a) = " + JSON.stringify(c.name) + " /\\ " + whole(client, c) + "\n")
    .join("") +
  (client.outside
    ? "  \\/ Get(a, \"k\") = \"enter\" /\\ Owner(a) \\notin Known /\\ " + client.outside + "(a, v, b, w, e)\n"
    : "") +
  "\n\\* Calls of functions that compute a value: they give what their contract says.\nComputes == {" +
  client.contracts.filter((c) => c.answers).map((c) => JSON.stringify(c.name)).join(", ") + "}\n" +
  `Answers(v, e) ==
  \\A i \\in DOMAIN e : LET a == [k |-> "enter", fn |-> e[i].fn, self |-> Undefined, args |-> e[i].args] IN
    Owner(a) \\in Computes => \\E b, w : Does(a, v, b, w, <<>>) /\\ b = <<[k |-> "done", out |-> e[i].out]>>

\\* s becomes t and calls e: the function on top takes a step its contract allows,
\\* or it finished and returns to the one that waits below, if any.
Step(s, t, e) ==
  \\/ \\E b, w : Does(s.top, s.view, b, w, e) /\\ t = Leaves(s, b, w) /\\ Answers(s.view, e)
  \\/ (\\E o : s.top = [k |-> "done", out |-> o]) /\\ Get(s.below.top, "k") = "wait" /\\ e = <<>> /\\ t = Returned(s)

` + ownContracts(client) + "====\n"

// A step of a function follows the function's own contract. Unfolding all of Does is
// slow, so it is done for some functions at a time and then for each.
function ownContracts(client: Client): string {
  const functions = [...new Set(client.contracts.map((c) => c.name))]
    .map((name) => [name, client.contracts.filter((c) => c.name === name)] as const)
  const step = "(a, v, b, w, e)"
  const does = (own: ReadonlyArray<Contract>) => own.map((c) => whole(client, c)).join(" \\/ ")
  let text = "\\* A step of a function follows the function's own contract.\n"
  for (let i = 0; i * several < functions.length; i++) {
    const some = functions.slice(i * several, (i + 1) * several)
    text += "Some" + i + step + " ==\n" +
      some.map(([name, own]) => "  \\/ Owner(a) = " + JSON.stringify(name) + " /\\ (" + does(own) + ")\n").join("") +
      "LEMMA DoesSome" + i + " == \\A a, v, b, w, e :\n  Does" + step + " /\\ Owner(a) \\in {" +
      some.map(([name]) => JSON.stringify(name)).join(", ") + "} => Some" + i + step + "\n  BY DEF Does, Known, Some" +
      i + "\n" +
      some.map(([name, own]) =>
        "LEMMA Does_" + name.slice(name.lastIndexOf("/") + 1).replace(/\W+/g, "_").replace(/_$/, "") +
        " == \\A a, v, b, w, e : Owner(a) = " + JSON.stringify(name) + " /\\ Does" + step + " =>\n  " + does(own) +
        "\n  BY DoesSome" + i + " DEF Some" + i + "\n"
      ).join("")
  }
  return text
}

// Generated: what some steps of a function do, and that its contract allows them.
// With "apart", each case of the contract is a goal of its own.
function stepsModule(
  name: string,
  steps: ReadonlyArray<readonly [name: string, step: Step]>,
  compiled: Compiled,
  contract: Contract,
  { cases, relations }: ReturnType<typeof conjuncts>,
  client: Client,
  apart: boolean
): string {
  const lines = [
    "---- MODULE " + name + " ----",
    "\\* Generated from the source of " + compiled.unit + ".",
    "EXTENDS " + contract.module,
    "",
    "\\* Holds whenever a step starts.",
    "State(v) ==",
    ...compiled.state.map((c) => "  /\\ " + c),
    // The first module also says that nothing was left out.
    ...(steps[0]![0] === "Step0"
      ? ["", ...compiled.impossible.map((claim) => "THEOREM " + claim + "\n  OBVIOUS")]
      : [])
  ]
  for (const [id, step] of steps) {
    const ways = step.alternatives.length ? id + "Ways(" + ["a", "v", "w", ...step.names].join(", ") + ")" : undefined
    const goal = (says: ReadonlyArray<string>, uses: ReadonlyArray<string>) =>
      "THEOREM \\A a, v, b, w, e : " + id + "(a, v, b, w, e) =>\n" + says.map((c) => "  /\\ " + c).join("\n") +
      "\n  BY " + [...client.facts, ...contract.facts ?? []].join(", ") + " DEF " +
      [...new Set([id, ...(ways ? [id + "Ways"] : []), "Get", "Arg", ...relations(step), ...uses])].join(", ")
    // Of a case about another kind of step, only that what it supposes does not
    // hold is left to prove.
    const goals = cases.map((c) =>
      c.supposes !== undefined && isOther(c.supposes, step)
        ? { says: "~(" + c.supposes + ")", uses: c.supposes.includes("Runs(") ? ["Runs"] : [] }
        : { says: c.text, uses: c.uses }
    )
    lines.push(
      "",
      ...(ways ? [ways + " ==", ...step.alternatives.map((way) => "  \\/ " + way.join(" /\\ "))] : []),
      id + "(a, v, b, w, e) ==",
      ...(step.names.length ? ["  \\E " + step.names.join(", ") + " :"] : []),
      ...[
        "State(v)",
        ...step.start,
        ...step.conditions,
        ...(ways ? [ways] : []),
        "b = " + step.leaves,
        "w = " + step.changes,
        "e = " + step.events
      ].map((c) => "    /\\ " + c),
      ...(apart
        ? goals.map((g) => goal([g.says], g.uses))
        : [goal(goals.map((g) => g.says), goals.flatMap((g) => g.uses))])
    )
  }
  return lines.join("\n") + "\n====\n"
}

// Modules extend each other, so a name can stand for one thing only.
function oneMeaning(modules: ReadonlyMap<string, string>) {
  const defined = new Map<string, string>()
  for (const [module, text] of modules) {
    for (const m of text.matchAll(/^(?:(?:LEMMA|THEOREM|ASSUME) )?(\w+)(?:\([^)\n]*\))? ==/gm)) {
      const name = m[1]!
      if (defined.has(name)) throw new Error(name + " is defined in " + defined.get(name) + " and in " + module)
      defined.set(name, module)
    }
  }
}

// A module and all it extends, that the client or the tool wrote.
function closure(name: string, modules: ReadonlyMap<string, string>): Array<string> {
  const seen = new Set<string>()
  const visit = (n: string) => {
    if (seen.has(n) || !modules.has(n)) return
    seen.add(n)
    for (const e of /^EXTENDS (.*)$/m.exec(modules.get(n)!)?.[1]?.split(/,\s*/) ?? []) visit(e)
  }
  visit(name)
  return [...seen]
}

// The conjuncts of a contract, each with the definitions it uses.
function conjuncts(contract: Contract, modules: ReadonlyMap<string, string>, { every, opaque }: Client) {
  const definitions = new Map<string, string>()
  for (const module of closure(contract.module, modules)) {
    const text = modules.get(module)!.replace(/\\\*.*$/gm, "")
    for (const m of text.matchAll(/^([A-Z]\w*)(?:\([^)]*\))? ==([\s\S]*?)(?=^\S|(?![\s\S]))/gm)) {
      definitions.set(m[1]!, m[2]!)
    }
  }
  const body = definitions.get(contract.operator)
  if (body === undefined) throw new Error("No operator " + contract.operator + " in " + contract.module)
  // Its conjuncts, with their columns as they are, for those mean something. What is not
  // a list of conjuncts is moved to where one starts.
  const parts = body.startsWith("\n  /\\ ")
    ? body.split(/^  \/\\ /m).map((p) => p.trimEnd()).filter((p) => p.trim())
    : [body.trim().replaceAll("\n", "\n   ")]
  if (every) parts.push(every + "(" + JSON.stringify(contract.name) + ", a, v, b, w, e)")
  const usesOf = (text: string): Array<string> => {
    const uses = new Set<string>()
    const visit = (text: string) => {
      for (const [word] of text.matchAll(/\b[A-Z]\w*/g)) {
        if (uses.has(word) || opaque.includes(word) || !definitions.has(word)) continue
        uses.add(word)
        visit(definitions.get(word)!)
      }
    }
    visit(text)
    return [...uses]
  }
  const cases = parts.map((text) => {
    // What the case supposes, when it is written "if ... then ...".
    const at = text.indexOf("=>")
    return { text, supposes: at < 0 ? undefined : text.slice(0, at).trim(), uses: usesOf(text) }
  })
  // The relations a step's own conditions mention, such as what a callback does.
  return {
    cases,
    relations: (step: Step) =>
      usesOf([...step.conditions, ...step.alternatives.flat()].join("\n")).filter((name) => name !== "IsSeq")
  }
}

// Whether a case names another kind of start, or of what runs next, than the
// step has. This only sorts the goals: a wrong answer makes one fail.
function isOther(supposes: string, step: Step): boolean {
  const start = /^Get\(a, "k"\) = "(\w+)"/.exec(supposes)?.[1]
  const next = /\bRuns\(b, "(\w+)"\)/.exec(supposes)?.[1]
  return (start !== undefined && start !== step.from) || (next !== undefined && next !== step.to)
}

// Proofs are kept by the text they depend on: the module, all it extends, and
// the checker.
const proofs = fileURLToPath(new URL("../.proofs", import.meta.url))
const sha = (text: string) => createHash("sha256").update(text).digest("hex")
let checker: string | undefined

export async function cached(name: string, modules: ReadonlyMap<string, string>): Promise<Proof> {
  checker ??= sha(
    readdirSync(fileURLToPath(new URL("./checker", import.meta.url)), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort().map(read).join("\n")
  )
  const file = join(
    proofs,
    sha([checker, ...closure(name, modules).sort().map((n) => modules.get(n)!)].join("\n")) + ".json"
  )
  if (existsSync(file)) return JSON.parse(read(file)) as Proof
  const proof = await proveApart({ source: modules.get(name)!, modules })
  if (proof.proved) {
    mkdirSync(proofs, { recursive: true })
    writeFileSync(file, JSON.stringify(proof))
  }
  return proof
}
