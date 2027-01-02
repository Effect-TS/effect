// The part of the JavaScript spec a proof needs, as one TLA+ module.
//
// The operators that proofs use are there word for word. The others they mention are constants: what
// is proved holds whatever those do. Of a recursive operator only its rules are known.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { Expression, OperatorDefinition } from "../checker/ast.ts"
import { createPragmas } from "../checker/obligations/pragma.ts"
import { parse } from "../checker/parser.ts"
import { collectDefinitionReferences, mapExpression, substituteIdentifiers } from "./expressions.ts"
import { getRecursionAxioms } from "./recursion.ts"

interface Operator {
  readonly definition: OperatorDefinition
  readonly text: string
  readonly uses: ReadonlyArray<string>
}

let operators: Map<string, Operator> | undefined
function spec(): Map<string, Operator> {
  if (operators) return operators
  operators = new Map()
  for (const name of ["ESBigNat", "ESNumber", "ESNames", "JS"]) {
    const text = readFileSync(fileURLToPath(new URL("spec/" + name + ".tla", import.meta.url)), "utf8")
    const lines = text.split("\n")
    // A definition ends where the next unit, or a comment about it, starts.
    const ends = (line: string) => /^(?:\\\*|\(\*|RECURSIVE\b|CONSTANTS?\b|={4,}|\w+(?:\([^=]*\))? ==)/.test(line)
    for (const definition of parse(text, createPragmas(name + ".tla")).definitions) {
      if (definition.kind !== "Operator") continue
      const from = definition.location.line - 1
      const to = lines.findIndex((line, i) => i > from && ends(line))
      const uses = new Set<string>()
      collectDefinitionReferences(definition, new Set(), uses)
      operators.set(definition.name, { definition, text: lines.slice(from, to).join("\n").trimEnd(), uses: [...uses] })
    }
  }
  return operators
}

const shape = (name: string, arity: number) => name + (arity ? "(" + Array(arity).fill("_").join(", ") + ")" : "")
const finishes = (name: string) => "Finishes_" + name

const direct = new Map<string, OperatorDefinition>()
/** ConcatMap(list, BoundNames) calls BoundNames. To see that, ConcatMap is replaced by its body. */
function withCalls(name: string): OperatorDefinition {
  const known = direct.get(name)
  if (known) return known
  const { definition } = spec().get(name)!
  const body = mapExpression(definition.body, (e): Expression => {
    const called = e.kind === "Apply" ? spec().get(e.operator)?.definition : undefined
    if (e.kind !== "Apply" || called === undefined || !called.params.some((p) => p.arity > 0)) return e
    const operators = new Map<string, string>()
    const values = new Map<string, Expression>()
    for (const [i, { name, arity }] of called.params.entries()) {
      const arg = e.args[i]!
      if (arity === 0) values.set(name, arg)
      else if (arg.kind === "Identifier") operators.set(name, arg.name)
      else return e
    }
    return mapExpression(
      substituteIdentifiers(called.body, values),
      (x) => x.kind === "Apply" && operators.has(x.operator) ? { ...x, operator: operators.get(x.operator)! } : x
    )
  })
  const found = { ...definition, body }
  direct.set(name, found)
  return found
}

/** Groups of operators that use each other, each after the ones it uses. */
function groups(names: ReadonlyArray<string>, uses: (name: string) => ReadonlyArray<string>): Array<Array<string>> {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: Array<string> = []
  const found: Array<Array<string>> = []
  const visit = (name: string) => {
    index.set(name, index.size)
    low.set(name, index.get(name)!)
    stack.push(name)
    for (const used of uses(name)) {
      if (!index.has(used)) visit(used)
      if (stack.includes(used)) low.set(name, Math.min(low.get(name)!, low.get(used)!))
    }
    if (low.get(name) === index.get(name)) found.push(stack.splice(stack.indexOf(name)))
  }
  for (const name of names) if (!index.has(name)) visit(name)
  return found
}

let grouped: Array<Array<string>> | undefined
/** The operators of the spec in such groups. What is recursive does not depend on what a proof uses. */
const recursion = () =>
  grouped ??= groups([...spec().keys()], (name) => spec().get(name)!.uses.filter((used) => spec().has(used)))

/** The operators of the spec whose definition or rules a proof in the modules uses. */
function used(modules: ReadonlyArray<string>): Array<string> {
  const names = modules.flatMap((text) => [
    ...[...text.matchAll(/\bDEF ([^\n]*)/g)].flatMap((m) => m[1]!.split(/,\s*/)),
    ...[...text.matchAll(/\b(\w+)_(?:Is|Finishes)\b/g)].map((m) => m[1]!)
  ])
  return [...new Set(names.map((name) => name.trim()))].filter((name) => spec().has(name))
}

/** The spec has a table of the texts it uses. Here is what it says of those the proofs mention, and no more. */
function texts(mentioned: string): string {
  const table = readFileSync(fileURLToPath(new URL("spec/ESNames.tla", import.meta.url)), "utf8")
  const names = new Set([...mentioned.matchAll(/\b(?:N|SV)\(("[^"]*")\)/g)].map((m) => m[1]!))
  const entries = [...names].flatMap((name) => {
    const at = table.indexOf("(" + name + " :> ")
    return at < 0 ? [] : [name + " THEN " + /<<[^>]*>>/.exec(table.slice(at))![0]]
  })
  return "N(name) == " + entries.map((entry) => "IF name = " + entry + " ELSE ").join("") + "NameTable[name]"
}

// The rules of an operator, by the operators of its group that are known. Many modules use the same.
const written = new Map<string, ReadonlyArray<string>>()
function rules(name: string, known: ReadonlyArray<string>): ReadonlyArray<string> {
  const key = [name, ...known].join(" ")
  let axioms = written.get(key)
  if (axioms === undefined) {
    const cycle = new Map(
      known.map((name) => [name, { definition: withCalls(name), domain: finishes(name) }])
    )
    written.set(key, axioms = getRecursionAxioms(name, cycle))
  }
  return axioms
}

export function javascript(module: string, modules: ReadonlyArray<string>): string {
  const all = spec()
  for (const [, name] of modules.join("\n").matchAll(/^(?:(?:LEMMA|THEOREM) )?(\w+)(?:\([^)]*\))? ==/gm)) {
    if (all.has(name!)) throw new Error("The JavaScript spec already defines " + name)
  }
  const open = used(modules)
  const opened = new Set(open)
  const get = (name: string) => all.get(name)!
  const closed = new Set(open.flatMap((name) => get(name).uses.filter((used) => all.has(used) && !opened.has(used))))
  const constants = [...closed].map((n) => shape(n, get(n).definition.params.length))
  // What the model checker does when the spec gives up. Nothing is known of it here.
  if (open.some((name) => /\bAssert\(/.test(get(name).text))) constants.push("Assert(_, _)")
  if (open.some((name) => /\bCardinality\(/.test(get(name).text))) constants.push("Cardinality(_)")
  const inner: Array<string> = []
  const units: Array<string> = []
  for (const group of recursion()) {
    const known = group.filter((name) => opened.has(name) || closed.has(name))
    if (group.length === 1 && !get(group[0]!).uses.includes(group[0]!)) {
      if (!opened.has(group[0]!)) continue
      units.push(group[0] === "N" ? texts(modules.join("\n")) : get(group[0]!).text)
      continue
    }
    for (const name of known) {
      const { params } = get(name).definition
      const args = params.length ? "(" + params.map((p) => p.name).join(", ") + ")" : ""
      constants.push(shape(finishes(name), params.length))
      if (opened.has(name)) constants.push(shape(name, params.length))
      for (const operator of [name, finishes(name)]) inner.push("Inner_" + operator + args + " == " + operator + args)
      if (opened.has(name)) units.push(...rules(name, known))
    }
  }
  return [
    "---- MODULE " + module + " ----",
    "\\* Generated from the JavaScript spec.",
    "EXTENDS Integers, Sequences, TLAPS",
    "\\* The two operators of the standard module TLC that the spec uses.",
    "d :> e == [x \\in {d} |-> e]",
    "f @@ g == [x \\in DOMAIN f \\cup DOMAIN g |-> IF x \\in DOMAIN f THEN f[x] ELSE g[x]]",
    ...(constants.length ? ["CONSTANTS " + constants.join(", ")] : []),
    "\\* What the spec puts where nothing is. It asks only that they differ from all else.",
    ...["None", "Empty", "Absent"].map((name) => name + " == [x \\in {0} |-> \"" + name + "\"]"),
    "\\* Induction on the natural numbers, which Z3 does not have.",
    "ASSUME NatInduction == \\A S \\in SUBSET Nat : 0 \\in S /\\ (\\A n \\in S : n + 1 \\in S) => S = Nat",
    "\\* What powers are, which Z3 is not told. TLA+ leaves 0 ^ 0 open.",
    "ASSUME Powers == \\A x \\in Int : (x # 0 => x ^ 0 = 1) /\\ \\A n \\in Nat : x ^ (n + 1) = x * x ^ n",
    ...inner,
    ...units,
    "====",
    ""
  ].join("\n")
}
