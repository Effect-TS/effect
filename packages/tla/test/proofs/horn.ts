import type { Expression } from "#tla/ast"
import { parseModule } from "#tla/parser"
import { compileProofSpec } from "#tla/typescript/proof"
import { init, Z3_lbool } from "z3-solver"

// Translate the same TLA+ Init and Next that the inductive prover uses.
// Restrict the fragment to scalar, parameterless actions. No invariant
// (including any proposed strengthening) is an assumption of reachability.
const operators: ReadonlyMap<string, string> = new Map([
  ["=", "="],
  ["#", "distinct"],
  ["~", "not"],
  ["<", "<"],
  [">", ">"],
  ["<=", "<="],
  [">=", ">="],
  ["+", "+"],
  ["-", "-"]
])

const call = (name: string, args: Array<string>) => "(" + name + " " + args.join(" ") + ")"
const identifier = (e: Expression) => {
  if (e.kind !== "Identifier") throw new Error("Expected identifier")
  return e.name
}

const clauses = (source: string) => {
  const spec = compileProofSpec({ source, fileName: "safety.ts" })
  const module = parseModule(spec.source)
  const definition = (name: string) => {
    const d = module.definitions.find((d) => d.name === name)
    if (d?.kind !== "Operator" || d.params.length) throw new Error("Expected scalar operator " + name)
    return d.body
  }
  const variables = module.variables.map((v) => v.name)
  const types = new Map<string, string>()
  const typeOK = definition("TypeOK")
  if (typeOK.kind !== "And") throw new Error("Missing variable domains")
  for (const e of typeOK.operands) {
    if (e.kind !== "Apply" || e.operator !== "\\in") throw new Error("Expected scalar domain")
    const name = identifier(e.args[0])
    const sort = identifier(e.args[1])
    if (sort !== "Int" && sort !== "BOOLEAN") throw new Error("Unsupported sort " + sort)
    types.set(name, sort === "Int" ? "Int" : "Bool")
  }
  if (types.size !== variables.length || variables.some((v) => !types.has(v))) throw new Error("Incomplete domains")
  const symbol = (v: string) => "v_" + v
  const next = (v: string) => "n_" + v
  const term = (e: Expression, locals = new Set<string>()): string => {
    const sub = (child: Expression) => term(child, locals)
    switch (e.kind) {
      case "Identifier":
        if (e.name === "TRUE" || e.name === "FALSE") return e.name.toLowerCase()
        if (types.has(e.name) || locals.has(e.name)) return symbol(e.name)
        break
      case "Number":
        return String(e.value)
      case "Prime":
        return next(identifier(e.expression))
      case "And":
      case "Or":
        return call(e.kind.toLowerCase(), e.operands.map(sub))
      case "If":
        return call("ite", [sub(e.condition), sub(e.consequent), sub(e.alternative)])
      case "Apply": {
        if (e.operator === "\\in") {
          const domain = identifier(e.args[1])
          if (types.get(identifier(e.args[0])) !== (domain === "BOOLEAN" ? "Bool" : domain)) {
            throw new Error("Domain mismatch")
          }
          return "true"
        }
        const op = operators.get(e.operator)
        if (op) return call(op, e.args.map(sub))
        break
      }
      case "Unchanged": {
        const fields = e.expression.kind === "Tuple" ? e.expression.elements : [e.expression]
        return call("and", fields.map((f) => call("=", [sub(f), next(identifier(f))])))
      }
      case "Let": {
        const inner = new Set(locals)
        let prefix = ""
        for (const d of e.definitions) {
          if (d.kind !== "Operator" || d.params.length || types.has(d.name)) throw new Error("Unsupported local")
          prefix += "(let ((" + symbol(d.name) + " " + term(d.body, inner) + ")) "
          inner.add(d.name)
        }
        return prefix + term(e.body, inner) + ")".repeat(e.definitions.length)
      }
    }
    throw new Error("Unsupported Horn expression " + JSON.stringify(e))
  }
  const actions = definition("Next")
  if (actions.kind !== "Or") throw new Error("Expected disjunction of actions")
  const reachable = call("Reach", variables.map(symbol))
  const successor = call("Reach", variables.map(next))
  const rules = [
    "(declare-rel Reach (" + variables.map((v) => types.get(v)).join(" ") + "))",
    ...variables.flatMap((v) => [symbol(v), next(v)].map((name) => "(declare-var " + name + " " + types.get(v) + ")")),
    "(rule (=> " + term(definition("Init")) + " " + reachable + "))",
    ...actions.operands.map(identifier).map((name) =>
      "(rule (=> (and " + reachable + " " + term(definition(name)) + ") " + successor + ") " + name + ")"
    )
  ]
  return (property?: string) =>
    [
      ...rules,
      "(declare-rel Bad ())",
      "(rule (=> (and " + reachable + " (not " + (property ? term(definition(property)) : "false") + ")) Bad))",
      "(query Bad)"
    ].join("\n")
}

export const reachableViolations = async (source: string, properties: Array<string>) => {
  const encode = clauses(source)
  const { Z3 } = await init()
  const violations: Array<{ property: string; steps: Array<string> }> = []
  // Own the solver objects until the worker finishes. Releasing them
  // through JS finalizers can race with an asynchronous fixedpoint query.
  const config = Z3.mk_config()
  const ctx = Z3.mk_context(config)
  Z3.del_config(config)
  try {
    const symbol = (s: string) => Z3.mk_string_symbol(ctx, s)
    for (const property of [undefined, ...properties]) {
      const solver = Z3.mk_fixedpoint(ctx)
      Z3.fixedpoint_inc_ref(ctx, solver)
      try {
        const params = Z3.mk_params(ctx)
        Z3.params_inc_ref(ctx, params)
        Z3.params_set_symbol(ctx, params, symbol("engine"), symbol("spacer"))
        Z3.params_set_uint(ctx, params, symbol("timeout"), 30000)
        Z3.fixedpoint_set_params(ctx, solver, params)
        Z3.params_dec_ref(ctx, params)
        const queries = Z3.fixedpoint_from_string(ctx, solver, encode(property))
        Z3.ast_vector_inc_ref(ctx, queries)
        try {
          if (Z3.ast_vector_size(ctx, queries) !== 1) throw new Error("Missing safety query")
          const result = await Z3.fixedpoint_query(ctx, solver, Z3.ast_vector_get(ctx, queries, 0))
          if (result === Z3_lbool.Z3_L_UNDEF) {
            throw new Error(property + " " + Z3.fixedpoint_get_reason_unknown(ctx, solver))
          }
          if (property === undefined) {
            if (result !== Z3_lbool.Z3_L_TRUE) throw new Error("No reachable initial state")
          } else if (result === Z3_lbool.Z3_L_TRUE) {
            // Spacer returns the derivation backwards. Only transitions are named.
            const names = Z3.fixedpoint_get_rule_names_along_trace(ctx, solver)
            const steps = Z3.get_symbol_string(ctx, names).split(";").filter((name) => name !== "<null>").reverse()
            violations.push({ property, steps })
          }
        } finally {
          Z3.ast_vector_dec_ref(ctx, queries)
        }
      } finally {
        Z3.fixedpoint_dec_ref(ctx, solver)
      }
    }
  } finally {
    Z3.del_context(ctx)
  }
  return violations
}
