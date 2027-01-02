// Functions of the program, as the syntax the JavaScript spec evaluates.
//
// Types are blanked out, which keeps every position, and the rest is parsed by engine262, whose
// syntax tree is the one the spec is written for. The tree is written down as it is.
import { Agent, ManagedRealm, ParseModule, setSurroundingAgent } from "@engine262/engine262"
import ts from "@typescript/typescript6"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { join } from "node:path"
import { functionName } from "./declarations.ts"

type Node =
  & { readonly type: string; readonly location: { readonly startIndex: number; readonly endIndex: number } }
  & Record<string, unknown>
const isNode = (x: unknown): x is Node => typeof x === "object" && x !== null && typeof (x as Node).type === "string"

setSurroundingAgent(new Agent())
const realm = new ManagedRealm({})

const units = (text: string) =>
  "<<" + Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).join(", ") + ">>"
// How a part of a piece of syntax is called in the name of its own definition.
const short: Record<string, string> = {
  ConciseBody: "body",
  FunctionStatementList: "",
  FunctionBody: "body",
  UniqueFormalParameters: "parameter",
  FormalParameters: "parameter",
  StatementList: "",
  Statement_a: "then",
  Statement_b: "else",
  Expression: "of",
  LeftHandSideExpression: "to",
  AssignmentExpression: "value",
  CallExpression: "callee",
  MemberExpression: "object",
  Arguments: "arg",
  ShortCircuitExpression: "of",
  AssignmentExpression_a: "then",
  AssignmentExpression_b: "else"
}
// Fields that say where the syntax is, or that only the parser uses.
const skipped = new Set(["location", "sourceText", "parent", "escaped"])
// Parts the parser leaves out when they are missing, which the spec asks for.
const optional: Record<string, ReadonlyArray<string>> = {
  IfStatement: ["Statement_b"],
  MemberExpression: ["PrivateIdentifier"],
  RelationalExpression: ["PrivateIdentifier"]
}
// Statements that have no others in them.
const simple = new Set([
  "ExpressionStatement",
  "ReturnStatement",
  "ThrowStatement",
  "EmptyStatement",
  "ContinueStatement",
  "BreakStatement"
])
const isStatement = (x: unknown) =>
  isNode(x) && (x.type.endsWith("Statement") || /^(Block|LexicalDeclaration)$/.test(x.type))

/** The definitions of a function, and what they say of each piece of its syntax. */
function define(root: string, node: Node, source: string, names: Set<string>): Array<string> {
  const out: Array<string> = []
  const steps: Array<readonly [facts: string, proof: string]> = []
  // The step that has what is known of a piece.
  const known = new Map<string, string>()
  const used = new Set<string>()
  const prove = (key: string, facts: string, proof: string) => {
    steps.push([facts, proof])
    known.set(key, "<1>" + steps.length)
  }
  const add = (name: string, value: string, facts: ReadonlyArray<string>, by = "") => {
    out.push(name + " == " + value)
    prove(name, facts.join(" /\\ "), by + "DEF None, " + name)
  }
  // What statements one after another declare.
  const declared = new Map<string, readonly [constants: ReadonlyArray<string>, variables: ReadonlyArray<string>]>([
    ["<<>>", [[], []]]
  ])
  const set = (names: ReadonlyArray<string>) => "{" + names.join(", ") + "}"
  const code = (list: string) => "IsCode(" + list + ", " + declared.get(list)!.map(set).join(", ") + ")"
  const list = (values: ReadonlyArray<unknown>, name: string, field: string): string => {
    const items = values.map((v, i) => write(v, name + "_" + (i + 1), field))
    const statements = field !== "" && values.every(isStatement)
    return items.reduceRight((rest, item, i) => {
      const from = name + "_from_" + (i + 1)
      const last = known.get(rest)
      add(from, "<<" + item + ">> \\o " + rest, [
        "IsSeq(" + from + ")",
        from + " # <<>>",
        from + " # None",
        "Head(" + from + ") = " + item,
        "Tail(" + from + ") = " + rest
      ], "Nil, Cons" + (last ? ", " + last : "") + " ")
      if (statements) {
        const [constants, variables] = declared.get(rest)!
        const binding = (values[i] as any).BindingList?.[0]?.BindingIdentifier?.name
        const isConst = (values[i] as any).LetOrConst === "const"
        declared.set(
          from,
          binding === undefined
            ? [constants, variables]
            : isConst
            ? [["Name_" + binding, ...constants], variables]
            : [constants, ["Name_" + binding, ...variables]]
        )
        const others = [...constants, ...variables]
        prove(
          from + ":code",
          code(from),
          [
            known.get(from),
            known.get(item + ":statement"),
            known.get(item),
            known.get(rest + ":code") ?? "CodeNone",
            ...(binding === undefined ? [] : [known.get(item + ":variable")]),
            binding === undefined ? "CodeMore" : isConst ? "CodeConst" : "CodeLet"
          ].join(", ") +
            (binding !== undefined && others.length ? " DEF Name_" + binding + ", " + others.join(", ") : "")
        )
      }
      return from
    }, "<<>>")
  }
  const write = (value: unknown, name: string, field: string): string => {
    if (value === null || value === undefined) return "None"
    if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
    // Whole numbers below 2^30 are what the spec has integers for.
    if (typeof value === "number" && Number.isInteger(value) && Math.abs(value) < 2 ** 30) return "IntV(" + value + ")"
    if (Array.isArray(value)) return list(value, name, field)
    if (typeof value === "string") {
      if (field === "name" && /^\w+$/.test(value)) {
        names.add(value)
        used.add(value)
        return "Name_" + value
      }
      return field === "name" || field === "value" ? units(value) : JSON.stringify(value)
    }
    if (!isNode(value)) throw new Error("A " + typeof value + " in the syntax of " + root + ": " + field)
    const text = source.slice(value.location.startIndex, value.location.endIndex).replace(/\s+/g, " ").trim()
    if (value.type === "TemplateLiteral") {
      const spans = value.TemplateSpanList as ReadonlyArray<string>
      if (spans.some((span) => span.includes("\\"))) throw new Error("An escape in a template in " + root)
      const expressions = write(value.ExpressionList, name + "_ExpressionList", "ExpressionList")
      const strings = spans.map(units)
      out.push("\\* " + text)
      add(
        name,
        "[type |-> \"TemplateLiteral\", TemplateCookedList |-> <<" + strings.join(", ") + ">>, ExpressionList |-> " +
          expressions + "]",
        [
          name + " # None",
          name + ".type = \"TemplateLiteral\"",
          name + ".ExpressionList = " + expressions,
          ...strings.map((s, i) => name + ".TemplateCookedList[" + (i + 1) + "] = " + s)
        ]
      )
      return name
    }
    const fields = Object.entries(value).filter(([k]) => !skipped.has(k)).map(([k, v]) => {
      const part = short[k] ?? k
      return [k, k === "type" ? JSON.stringify(v) : write(v, part ? name + "_" + part : name, k)] as const
    })
    for (const k of optional[value.type] ?? []) if (!(k in value)) fields.push([k, "None"])
    // A call in tail position is a call like others: no engine Effect runs on replaces them.
    if (value.type === "CallExpression") fields.push(["isTail", "FALSE"])
    // The spec asks the parser whether code can reach the arguments object of its function.
    if (value.type.endsWith("Body")) {
      fields.push(["mayUseArguments", /\b(arguments|eval)\b/.test(text) ? "TRUE" : "FALSE"])
    }
    out.push("\\* " + (text.length > 90 ? text.slice(0, 87) + "..." : text))
    add(name, "[" + fields.map(([k, v]) => k + " |-> " + v).join(", ") + "]", [
      name + " # None",
      ...fields.map(([k, v]) => name + "." + k + " = " + v)
    ])
    if (isStatement(value)) statement(value, name, new Map(fields))
    if (field === "Initializer") {
      prove(
        name + ":plain",
        "IsAnonymousFunctionDefinition(" + name + ") = FALSE",
        known.get(name) + ", NoFunction"
      )
    }
    return name
  }
  // That a statement is of the kind the rules are about.
  const statement = (value: Node, name: string, parts: ReadonlyMap<string, string>) => {
    const is = (proof: string) =>
      prove(name + ":statement", "IsStatement(" + name + ")", known.get(name) + ", " + proof)
    const of = (part: string) => known.get(parts.get(part)! + ":statement")
    if (simple.has(value.type)) return is("SimpleIsStatement DEF Simple")
    if (value.type === "Block") {
      const list = parts.get("StatementList")!
      return is((known.get(list + ":code") ?? "CodeNone") + ", BlockIsStatement")
    }
    if (value.type === "WhileStatement") return is(of("Statement") + ", WhileIsStatement")
    if (value.type === "TryStatement") {
      const [caught, last] = [parts.get("Catch")!, parts.get("Finally")!]
      return is([
        of("Block"),
        ...(caught === "None" ? [] : [known.get(caught), known.get(caught + "_Block:statement")]),
        ...(last === "None" ? [] : [of("Finally")]),
        "TryIsStatement"
      ].join(", "))
    }
    if (value.type === "IfStatement") {
      const other = parts.get("Statement_b") === "None" ? "" : of("Statement_b") + ", "
      return is(of("Statement_a") + ", " + other + "IfIsStatement")
    }
    if (value.type === "LexicalDeclaration") {
      const all = parts.get("BindingList")!
      const one = all.replace(/_from_1$/, "_1")
      const { BindingIdentifier, Initializer } = (value as any).BindingList[0]
      prove(
        name + ":variable",
        "IsVariable(" + name + ") /\\ IsConst(" + name + ") = " +
          ((value as any).LetOrConst === "const" ? "TRUE" : "FALSE") +
          " /\\ VarName(" + name + ") = Name_" + BindingIdentifier.name + " /\\ VarValue(" + name + ") = " +
          (Initializer ? one + "_Initializer" : "None"),
        [known.get(name), known.get(all), known.get(one), known.get(one + "_BindingIdentifier"), "Tails"].join(", ") +
          " DEF IsVariable, IsConst, VarName, VarValue"
      )
      return is(known.get(name + ":variable") + ", VariableIsStatement")
    }
    throw new Error("A " + value.type + " in " + root)
  }
  write(node, root, "")
  for (const name of used) {
    // No name is an index of an array, which starts with a digit.
    prove(
      "Name_" + name,
      "IsName(Name_" + name + ")",
      "DEF IsName, IsArrayIndex, IsArrayIndexUnits, IsDigit, IsString, Str, Name_" + name
    )
  }
  const all = [...used].map((name) => "Name_" + name)
  for (const [i, name] of all.slice(0, -1).entries()) {
    const others = all.slice(i + 1)
    prove(
      name + ":differs",
      others.map((other) => name + " # " + other).join(" /\\ "),
      "DEF " + [name, ...others].join(", ")
    )
  }
  functionCode(node, root)
  // The same facts in parts, for proofs that need some of them.
  const part = (name: string, keep: (facts: string) => boolean) => [
    "LEMMA " + root + "_" + name + " ==",
    ...steps.filter(([facts]) => keep(facts)).map(([facts]) => "  /\\ " + facts)
  ]
  const isName = (facts: string) => /^(IsName\(|Name_\w+ # Name_)/.test(facts)
  const isCode = (facts: string) => /^(IsFunctionCode|AreParameters)\(/.test(facts) || facts.includes(" /\\ Len(")
  return [
    ...out,
    ...part("Known", () => true),
    ...steps.map(([facts, proof], i) => "  <1>" + (i + 1) + ". " + facts + " BY " + proof),
    "  <1> QED BY " + steps.map((_, i) => "<1>" + (i + 1)).join(", "),
    ...part("Names", isName),
    "  BY " + root + "_Known",
    ...part("Code", isCode),
    "  BY " + root + "_Known",
    ...part("Syntax", (facts) => !isName(facts) && !isCode(facts) && !/^Is(Statement|Code)\(/.test(facts)),
    "  BY " + root + "_Known"
  ]

  // That a function is of the kind FunctionRuns is about, and what its code declares.
  function functionCode(value: Node, name: string) {
    const params = (value.UniqueFormalParameters ?? value.FormalParameters) as ReadonlyArray<any> | undefined
    if (!params || (value as any).FunctionBody?.type !== "FunctionBody") return
    const body = name + "_body"
    const list = name + "_parameter"
    const parameters = params.length ? list + "_from_1" : "<<>>"
    const named = params.map((p) => "Name_" + p.BindingIdentifier.name)
    const items = params.flatMap((
      _,
      i
    ) => [
      known.get(list + "_" + (i + 1)),
      known.get(list + "_" + (i + 1) + "_BindingIdentifier"),
      known.get(list + "_from_" + (i + 1))
    ])
    prove(
      name + ":parameters",
      [
        "IsSeq(" + parameters + ")",
        "Len(" + parameters + ") = " + params.length,
        ...named.map((_, i) =>
          parameters + "[" + (i + 1) + "] = " + list + "_" + (i + 1) + " /\\ NameOf(" + list + "_" + (i + 1) + ") = " +
          named[i]
        )
      ].join(" /\\ "),
      [...items, "Nil", "Tails", "Lengths"].join(", ") + " DEF NameOf"
    )
    prove(
      name + ":takes",
      "AreParameters(" + parameters + ")",
      [...items, known.get(name + ":parameters"), ...named.map((n) => known.get(n + ":differs")).filter(Boolean)].join(
        ", "
      ) + " DEF AreParameters, IsParameter, NameOf"
    )
    const statements = steps.length && known.get(body) ? body + "_from_1" : "<<>>"
    const declares = declared.get(statements)!.map(set).join(", ")
    prove(
      name + ":code",
      "IsFunctionCode(" + parameters + ", " + body + ", " + declares + ")",
      [
        known.get(body),
        known.get(statements + ":code"),
        known.get(name + ":parameters"),
        known.get(name + ":takes"),
        ...all.map((n) => known.get(n + ":differs")).filter(Boolean)
      ].join(", ") + " DEF IsFunctionCode"
    )
  }
}

/** The functions of a file: the name to give each, and where it is declared, such as "FiberImpl.getCont". */
function read(
  file: string,
  functions: Readonly<Record<string, string>>
): Array<readonly [name: string, module: string]> {
  const source = readFileSync(file, "utf8")
  const parsed = ParseModule(stripTypeScriptTypes(source, { mode: "strip" }), realm)
  if (Array.isArray(parsed)) throw new Error("engine262 does not parse " + file)
  const starts = new Map<string, number>()
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const visit = (n: ts.Node) => {
    if (ts.isFunctionLike(n) && "body" in n && n.body) {
      const name = functionName(n)
      if (name !== undefined) starts.set(name, n.getStart())
    }
    ts.forEachChild(n, visit)
  }
  visit(tree)
  const at = new Map<number, Node>()
  const seen = new Set<unknown>()
  const collect = (value: unknown) => {
    if (typeof value !== "object" || value === null || seen.has(value)) return
    seen.add(value)
    if (
      isNode(value) && /Function|Method/.test(value.type) && value.type !== "FunctionBody" &&
      !at.has(value.location.startIndex)
    ) {
      at.set(value.location.startIndex, value)
    }
    for (const [k, v] of Object.entries(value)) if (k !== "parent") collect(v)
  }
  collect((parsed as any).ECMAScriptCode)
  return Object.entries(functions).map(([name, path]) => {
    const start = starts.get(path)
    const node = start === undefined ? undefined : at.get(start)
    if (!node) throw new Error("No function " + path + " in " + file)
    const names = new Set<string>()
    const definitions = define(name, node, source, names)
    const module = name + "Code"
    return [
      module,
      [
        "---- MODULE " + module + " ----",
        "\\* Generated from the source.",
        "EXTENDS Code, Numbers",
        ...[...names].map((n) => "Name_" + n + " == " + units(n)),
        ...definitions,
        "====",
        ""
      ].join("\n")
    ] as const
  })
}

/** What the program is: for each file, its functions. */
export type Program = Readonly<Record<string, Readonly<Record<string, string>>>>

/** A module for each function, called as the function with "Code" after it. */
export const program = (directory: string, files: Program): Record<string, string> =>
  Object.fromEntries(Object.entries(files).flatMap(([file, functions]) => read(join(directory, file), functions)))
