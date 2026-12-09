import type { CompiledDecoder } from "../../schema/SchemaCompiler.ts"
import type { runtime } from "../../schema/SchemaCompiler/runtime.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import { getCheckInlineSpec, type InlineCheckSpec } from "./checkInlineRegistry.ts"

const getEncodingChecks = (ast: SchemaAST.AST): SchemaAST.Checks | undefined =>
  "encodingChecks" in ast ? ast.encodingChecks : undefined
const getExpectedKeys = (ast: SchemaAST.Objects): ReadonlyArray<PropertyKey> =>
  ast.propertySignatures.map((p) => typeof p.name === "number" ? String(p.name) : p.name)

const isOptional = (ast: SchemaAST.AST): boolean => ast.context?.isOptional ?? false

const maxGeneratedDepth = 256
/** @internal */
export const maxGeneratedNodes = 2048

type Emission = "unsupported" | "decode" | "is"
type Operation = "decode" | "is"

const failureExpression = (operation: Operation): string => operation === "decode" ? "I" : "false"

type Facts = {
  supported: boolean
  outputFree: boolean
  makeSafe: boolean
  hasOneOf: boolean
  nodes: number
  height: number
}

const factsCache = new WeakMap<SchemaAST.AST, Facts>()

const unsupportedFacts: Facts = {
  supported: false,
  outputFree: false,
  makeSafe: false,
  hasOneOf: false,
  nodes: 1,
  height: 0
}

const isMakeSafeNode = (ast: SchemaAST.AST): boolean =>
  ast._tag !== "Union" && ast._tag !== "Declaration" && ast._tag !== "Suspend" &&
  (ast._tag !== "Objects" || ast.indexSignatures.length === 0) &&
  ast.encoding === undefined &&
  ast.context?.constructorDefault === undefined

const addChild = (
  facts: Facts,
  child: SchemaAST.AST,
  depth: number,
  budget: { remaining: number }
): boolean => {
  if (child.encoding !== undefined || child._tag === "Declaration" || child._tag === "Suspend") {
    facts.supported = false
    return false
  }
  switch (child._tag) {
    case "TemplateLiteral":
    case "Arrays":
    case "Objects":
    case "Union": {
      const childFacts = getFacts(child, depth, budget)
      if (childFacts === undefined) return false
      if (!childFacts.supported) {
        facts.supported = false
        return false
      }
      if (!childFacts.outputFree) facts.outputFree = false
      if (!childFacts.makeSafe) facts.makeSafe = false
      if (childFacts.hasOneOf) facts.hasOneOf = true
      facts.nodes += childFacts.nodes
      if (childFacts.height >= facts.height) facts.height = childFacts.height + 1
      return true
    }
    default:
      if (--budget.remaining < 0 || depth > maxGeneratedDepth) return false
      if (!isMakeSafeNode(child)) facts.makeSafe = false
      facts.nodes++
      if (facts.height === 0) facts.height = 1
      return true
  }
}

const stop = (ast: SchemaAST.AST, facts: Facts): Facts | undefined => {
  if (facts.supported) return undefined
  factsCache.set(ast, unsupportedFacts)
  return unsupportedFacts
}

const getFacts = (
  ast: SchemaAST.AST,
  depth = 0,
  budget = { remaining: maxGeneratedNodes }
): Facts | undefined => {
  const cached = factsCache.get(ast)
  if (cached !== undefined) {
    budget.remaining -= cached.nodes
    return budget.remaining < 0 || depth + cached.height > maxGeneratedDepth ? undefined : cached
  }
  if (--budget.remaining < 0 || depth > maxGeneratedDepth) return undefined
  const facts: Facts = {
    supported: true,
    outputFree: true,
    makeSafe: true,
    hasOneOf: ast._tag === "Union" && ast.options?.mode === "oneOf",
    nodes: 1,
    height: 0
  }
  const next = depth + 1
  switch (ast._tag) {
    case "TemplateLiteral":
      for (const part of ast.parts) {
        if (!addChild(facts, part, next, budget)) return stop(ast, facts)
      }
      // matchPart only segments the input; the tuple parser enforces oneOf.
      if (facts.hasOneOf) {
        facts.supported = false
        return stop(ast, facts)
      }
      break
    case "Arrays":
      for (const element of ast.elements) {
        if (!addChild(facts, element, next, budget)) return stop(ast, facts)
      }
      for (const element of ast.rest) {
        if (!addChild(facts, element, next, budget)) return stop(ast, facts)
      }
      break
    case "Objects":
      for (const property of ast.propertySignatures) {
        if (!addChild(facts, property.type, next, budget)) return stop(ast, facts)
      }
      for (const signature of ast.indexSignatures) {
        if (
          !addChild(facts, SchemaAST.parameterFromPropertyKey(signature.parameter), next, budget) ||
          !addChild(facts, signature.type, next, budget)
        ) return stop(ast, facts)
      }
      break
    case "Union":
      for (const type of ast.types) {
        if (!addChild(facts, type, next, budget)) return stop(ast, facts)
      }
      break
  }
  facts.outputFree = ast._tag === "Arrays" || ast._tag === "Objects" || ast._tag === "Union"
    ? ast.checks === undefined && facts.outputFree
    : true
  facts.makeSafe = facts.makeSafe && isMakeSafeNode(ast)
  factsCache.set(ast, facts)
  return facts
}

/** @internal */
const getEmission = (ast: SchemaAST.AST, depth = 0, local = false): Emission => {
  if (!local && ast.encoding !== undefined || ast._tag === "Declaration" || ast._tag === "Suspend") {
    return "unsupported"
  }
  const facts = getFacts(ast, depth)
  if (facts === undefined || !facts.supported) return "unsupported"
  return facts.outputFree ? "is" : "decode"
}

const isMakeSafe = (ast: SchemaAST.AST): boolean => getFacts(ast)?.makeSafe ?? false

const shouldCompileMake = (ast: SchemaAST.AST): ast is SchemaAST.Arrays | SchemaAST.Objects =>
  (ast._tag === "Arrays" && ast.elements.length === 0 && ast.rest.length === 1 ||
    ast._tag === "Objects" && ast.propertySignatures.length > 0 && ast.indexSignatures.length === 0) &&
  isMakeSafe(ast)

type Emitter = {
  readonly statements: Array<string>
  readonly helpers: Array<string>
  readonly initializers: Array<string>
  readonly decoderHelpers: Map<SchemaAST.AST, string>
  readonly unionHelpers: Map<SchemaAST.Union, string>
  readonly bindings: Array<Binding>
  readonly constantIndexes: Map<unknown, number>
  readonly expectedKeys: Map<SchemaAST.Objects, string>
  next: number
}

const expectedKeySet = (emitter: Emitter, ast: SchemaAST.Objects, path: string): string => {
  let name = emitter.expectedKeys.get(ast)
  if (name === undefined) {
    name = constant(emitter, new Set(getExpectedKeys(ast)), `${runtimeReference("getExpectedKeySet")}(${path})`)
    emitter.expectedKeys.set(ast, name)
  }
  return name
}

const variable = (emitter: Emitter): string => `v${emitter.next++}`

const propertyKey = (emitter: Emitter, key: PropertyKey, reference: string): string =>
  typeof key === "string" ? JSON.stringify(key) : constant(emitter, key, reference)

const propertyPresence = (input: string, key: string, name: PropertyKey): string =>
  SchemaAST.requiresOwnProperty(name) ? `Object.hasOwn(${input},${key})` : `${key} in ${input}`

const assignProperty = (output: string, key: string, value: string, name: PropertyKey): string =>
  name === "__proto__"
    ? `Object.defineProperty(${output},${key},{value:${value},writable:true,enumerable:true,configurable:true})`
    : `${output}[${key}]=${value}`

const constant = (emitter: Emitter, value: unknown, reference: string): string => {
  const cached = emitter.constantIndexes.get(value)
  if (cached !== undefined) return `C[${cached}]`
  const index = emitter.bindings.length
  emitter.bindings.push({ value, reference })
  emitter.constantIndexes.set(value, index)
  return `C[${index}]`
}

const needsPresenceCheck = (ast: SchemaAST.AST): boolean => {
  switch (ast._tag) {
    case "Undefined":
    case "Void":
    case "Any":
    case "Unknown":
      return true
    case "Union":
      return ast.types.some(needsPresenceCheck)
    default:
      return false
  }
}

const propertyNeedsPresenceCheck = (name: PropertyKey, ast: SchemaAST.AST): boolean =>
  SchemaAST.requiresOwnProperty(name) || needsPresenceCheck(ast)

/** @internal */
export const shouldCompileParser = (ast: SchemaAST.AST, local = false): boolean => {
  if (!local && ast.encoding !== undefined) return true
  if (SchemaAST.getConstructorDescriptor(ast) !== undefined) return true
  if (ast.checks !== undefined || getEncodingChecks(ast) !== undefined) return true
  switch (ast._tag) {
    case "TemplateLiteral":
    case "Arrays":
    case "Objects":
    case "Union":
      return true
    default:
      return false
  }
}

const lookupMemberValues = (ast: SchemaAST.AST): ReadonlyArray<unknown> | undefined => {
  if (ast.checks !== undefined || getEncodingChecks(ast) !== undefined || ast.encoding !== undefined) return undefined
  switch (ast._tag) {
    case "Null":
      return [null]
    case "Undefined":
      return [undefined]
    case "Literal":
      return [ast.literal]
    case "UniqueSymbol":
      return [ast.symbol]
    case "Enum":
      return [...new Set(ast.enums.map((entry) => entry[1]))]
    default:
      return undefined
  }
}

const lookupMemberReferences = (ast: SchemaAST.AST, path: string): ReadonlyArray<string> => {
  switch (ast._tag) {
    case "Null":
      return ["null"]
    case "Undefined":
      return ["void 0"]
    case "Literal":
      return [`${path}.literal`]
    case "UniqueSymbol":
      return [`${path}.symbol`]
    case "Enum": {
      const references = new Map<unknown, string>()
      ast.enums.forEach((entry, index) => {
        if (!references.has(entry[1])) references.set(entry[1], `${path}.enums[${index}][1]`)
      })
      return [...references.values()]
    }
    default:
      throw new Error(`Unsupported lookup member: ${ast._tag}`)
  }
}

const identifierPattern = /^[A-Za-z_$][\w$]*$/

/**
 * Renders a primitive as a JavaScript literal, or `undefined` when it has no
 * exact literal form usable with `===` (NaN).
 */
const primitiveLiteral = (value: unknown): string | undefined => {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value)
    case "boolean":
      return String(value)
    case "bigint":
      return `${value}n`
    case "number":
      return Number.isNaN(value)
        ? undefined
        : Object.is(value, -0)
        ? "-0"
        : value === Infinity
        ? "(1/0)"
        : value === -Infinity
        ? "(-1/0)"
        : String(value)
    default:
      return value === null ? "null" : value === undefined ? "void 0" : undefined
  }
}

interface InlineLeaf {
  readonly spec: InlineCheckSpec
  readonly path: string
}

const collectInlineLeaves = (
  checks: ReadonlyArray<SchemaAST.Check<any>>,
  path: string,
  leaves: Array<InlineLeaf>
): boolean => {
  for (let index = 0; index < checks.length; index++) {
    const check = checks[index]
    const checkPath = `${path}[${index}]`
    if (check._tag === "FilterGroup") {
      if (!collectInlineLeaves(check.checks, `${checkPath}.checks`, leaves)) return false
    } else {
      const spec = getCheckInlineSpec(check.run)
      if (spec === undefined) return false
      leaves.push({ spec, path: checkPath })
    }
  }
  return true
}

interface InlineChecks {
  readonly expression: string
  /** Whether a user predicate runs, so that error accumulation must not be skipped. */
  readonly predicate: boolean
}

type DeclareRegExp = (regExp: RegExp) => string
type DeclarePredicate = ((fn: Function, reference: string) => string) | undefined

/**
 * The native comparison that a numeric predicate makes, for a `value` known
 * to be a number. `<` and `<=` are negated so that `NaN`, which `Order.Number`
 * orders below every number, passes them like it does the predicate.
 */
const numericComparison = (
  numeric: NonNullable<Extract<InlineCheckSpec, { readonly _tag: "predicate" }>["numeric"]>,
  value: string
): string | undefined => {
  const number = (n: number): string | undefined =>
    typeof n === "number" && !Number.isNaN(n) ? primitiveLiteral(n) : undefined
  switch (numeric.op) {
    case "gt": {
      const n = number(numeric.value)
      return n && `${value}>${n}`
    }
    case "gte": {
      const n = number(numeric.value)
      return n && `${value}>=${n}`
    }
    case "lt": {
      const n = number(numeric.value)
      return n && `!(${value}>=${n})`
    }
    case "lte": {
      const n = number(numeric.value)
      return n && `!(${value}>${n})`
    }
    case "between": {
      const min = number(numeric.min)
      const max = number(numeric.max)
      return min && max &&
        `${value}${numeric.exclusiveMin ? ">" : ">="}${min}&&${value}${numeric.exclusiveMax ? "<" : "<="}${max}`
    }
    default:
      return undefined
  }
}

/**
 * Builds a single boolean expression that holds exactly when every check
 * passes, or `undefined` when some check has no inline form. `value` must be
 * an identifier. Without `declarePredicate`, only side-effect free built-in
 * checks are inlined, so they can safely run again for diagnostics. With
 * `isNumber`, `value` is known to be a number, so numeric predicates compare
 * it natively instead of calling the predicate.
 */
const inlineChecks = (
  checks: ReadonlyArray<SchemaAST.Check<any>>,
  path: string,
  value: string,
  declareRegExp: DeclareRegExp,
  declarePredicate: DeclarePredicate,
  isNumber = false
): InlineChecks | undefined => {
  const leaves: Array<InlineLeaf> = []
  if (!collectInlineLeaves(checks, path, leaves)) return undefined
  const terms: Array<string> = []
  let predicate = false
  const number = (n: number): string | undefined => typeof n === "number" ? primitiveLiteral(n) : undefined
  const string = (s: string): string | undefined => typeof s === "string" ? JSON.stringify(s) : undefined
  for (const { path, spec } of leaves) {
    let term: string | undefined
    switch (spec._tag) {
      case "minLength": {
        const n = number(spec.min)
        term = n && `${value}.length>=${n}`
        break
      }
      case "maxLength": {
        const n = number(spec.max)
        term = n && `${value}.length<=${n}`
        break
      }
      case "length": {
        const n = number(spec.exact)
        term = n && `${value}.length===${n}`
        break
      }
      case "lengthBetween": {
        const min = number(spec.min)
        const max = number(spec.max)
        term = min && max && `${value}.length>=${min}&&${value}.length<=${max}`
        break
      }
      case "pattern": {
        if (!(spec.regExp instanceof RegExp)) break
        const name = declareRegExp(spec.regExp)
        term = spec.regExp.global || spec.regExp.sticky
          ? `(${name}.lastIndex=0,${name}.test(${value}))`
          : `${name}.test(${value})`
        break
      }
      case "startsWith": {
        const s = string(spec.prefix)
        term = s && `${value}.startsWith(${s})`
        break
      }
      case "endsWith": {
        const s = string(spec.suffix)
        term = s && `${value}.endsWith(${s})`
        break
      }
      case "includes": {
        const s = string(spec.search)
        term = s && `${value}.includes(${s})`
        break
      }
      case "trimmed":
        term = `${value}.trim()===${value}`
        break
      case "lowercased":
        term = `${value}.toLowerCase()===${value}`
        break
      case "uppercased":
        term = `${value}.toUpperCase()===${value}`
        break
      case "int":
        term = `Number.isSafeInteger(${value})`
        break
      case "int32":
        term = `Number.isSafeInteger(${value})&&${value}>=-2147483648&&${value}<=2147483647`
        break
      case "uint32":
        term = `Number.isSafeInteger(${value})&&${value}>=0&&${value}<=4294967295`
        break
      case "finite":
        term = `Number.isFinite(${value})`
        break
      case "gt": {
        const n = number(spec.value)
        term = n && `${value}>${n}`
        break
      }
      case "gte": {
        const n = number(spec.value)
        term = n && `${value}>=${n}`
        break
      }
      case "lt": {
        const n = number(spec.value)
        term = n && `${value}<${n}`
        break
      }
      case "lte": {
        const n = number(spec.value)
        term = n && `${value}<=${n}`
        break
      }
      case "between": {
        const min = number(spec.min)
        const max = number(spec.max)
        term = min && max &&
          `${value}${spec.exclusiveMin ? ">" : ">="}${min}&&${value}${spec.exclusiveMax ? "<" : "<="}${max}`
        break
      }
      case "predicate": {
        if (isNumber && spec.numeric !== undefined) {
          term = numericComparison(spec.numeric, value)
          if (term !== undefined) break
        }
        if (declarePredicate === undefined || typeof spec.fn !== "function") break
        predicate = true
        term = `${declarePredicate(spec.fn, `R.getCheckInlineSpec(${path}.run).fn`)}(${value})`
        break
      }
    }
    if (term === undefined) return undefined
    terms.push(`(${term})`)
  }
  return { expression: terms.join("&&"), predicate }
}

const emitterRegExp = (emitter: Emitter): DeclareRegExp => (regExp) => {
  const name = `r${emitter.next++}`
  // A private instance: the generated code owns its `lastIndex`.
  emitter.initializers.push(`const ${name}=/${regExp.source}/${regExp.flags}`)
  return name
}

const emitterPredicate = (emitter: Emitter): DeclarePredicate => (fn, reference) => constant(emitter, fn, reference)

const emitCheck = (
  ast: SchemaAST.AST,
  checks: SchemaAST.Checks,
  checksPath: string,
  value: string,
  encoded: 0 | 1,
  statements: Array<string>,
  emitter: Emitter,
  invalid: string,
  path: string
): void => {
  // `emitBase` has already rejected non-numbers before any check runs.
  const inline = inlineChecks(
    checks,
    checksPath,
    value,
    emitterRegExp(emitter),
    emitterPredicate(emitter),
    ast._tag === "Number"
  )
  if (inline === undefined) {
    statements.push(`if(K(${constant(emitter, ast, path)},${value},${encoded},o))return ${invalid}`)
  } else if (inline.predicate) {
    // Accumulating errors runs every check, so user predicates keep their call count.
    statements.push(
      `if(o.errors==="all"?K(${
        constant(emitter, ast, path)
      },${value},${encoded},o):!o.disableChecks&&!(${inline.expression}))return ${invalid}`
    )
  } else {
    statements.push(`if(!o.disableChecks&&!(${inline.expression}))return ${invalid}`)
  }
}

function emit(
  ast: SchemaAST.AST,
  input: string,
  statements: Array<string>,
  emitter: Emitter,
  operation: Operation,
  path: string
): string {
  const output = emitBase(ast, input, statements, emitter, operation, path)
  const invalid = failureExpression(operation)
  const encodingChecks = getEncodingChecks(ast)
  if (encodingChecks !== undefined) {
    emitCheck(ast, encodingChecks, `${path}.encodingChecks`, input, 1, statements, emitter, invalid, path)
  }
  if (ast.checks === undefined) return operation === "decode" ? output : "true"
  let checked = output
  if (!identifierPattern.test(output)) {
    checked = variable(emitter)
    statements.push(`const ${checked}=${output}`)
  }
  emitCheck(ast, ast.checks, `${path}.checks`, checked, 0, statements, emitter, invalid, path)
  return operation === "decode" ? checked : "true"
}

const emitDecoderHelper = (ast: SchemaAST.AST, emitter: Emitter, operation: Operation, path: string): string => {
  const cached = emitter.decoderHelpers.get(ast)
  if (cached !== undefined) return cached
  const name = `d${emitter.next++}`
  emitter.decoderHelpers.set(ast, name)
  const statements: Array<string> = []
  const output = emit(ast, "i", statements, emitter, operation, path)
  emitter.helpers.push(
    `function ${name}(i,o){${statements.join(";")};return ${output}}`
  )
  return name
}

const emitUnionHelper = (ast: SchemaAST.Union, emitter: Emitter, operation: Operation, path: string): string => {
  const cached = emitter.unionHelpers.get(ast)
  if (cached !== undefined) return cached
  const name = `u${emitter.next++}`
  emitter.unionHelpers.set(ast, name)
  const decoders = ast.types.map((type, index) =>
    emitDecoderHelper(type, emitter, operation, `${path}.types[${index}]`)
  )
  emitter.initializers.push(`const ${name}=[${decoders.join(",")}]`)
  return name
}

const emitIndexes = (
  ast: SchemaAST.Objects,
  input: string,
  output: string | undefined,
  statements: Array<string>,
  emitter: Emitter,
  operation: Operation,
  path: string,
  indexKeys: string
): void => {
  const fixedKeys = output === undefined || ast.propertySignatures.length === 0
    ? undefined
    : expectedKeySet(emitter, ast, path)
  for (let signatureIndex = 0; signatureIndex < ast.indexSignatures.length; signatureIndex++) {
    const signature = ast.indexSignatures[signatureIndex]
    const signaturePath = `${path}.indexSignatures[${signatureIndex}]`
    const keys = variable(emitter)
    const index = variable(emitter)
    const key = variable(emitter)
    const parameter = signature.parameter
    statements.push(
      `const ${keys}=${indexKeys}?.[${signatureIndex}]??${
        parameter._tag === "String" && parameter.checks === undefined
          ? `Object.keys(${input})`
          : `G(${input},${constant(emitter, parameter, `${signaturePath}.parameter`)},o)`
      }`
    )
    const loop: Array<string> = [`const ${key}=${keys}[${index}]`]
    const decodedKey = parameter._tag === "String" && parameter.checks === undefined && parameter.encoding === undefined
      ? key
      : emit(
        SchemaAST.parameterFromPropertyKey(parameter),
        key,
        loop,
        emitter,
        operation,
        `${runtimeReference("parameterFromPropertyKey")}(${signaturePath}.parameter)`
      )
    const value = variable(emitter)
    loop.push(`const ${value}=${input}[${key}]`)
    const decoded = emit(signature.type, value, loop, emitter, operation, `${signaturePath}.type`)
    if (output !== undefined) {
      const assign =
        `if(${decodedKey}==="__proto__")Object.defineProperty(${output},${decodedKey},{value:${decoded},writable:true,enumerable:true,configurable:true});else ${output}[${decodedKey}]=${decoded}`
      loop.push(
        fixedKeys === undefined
          ? assign
          : decodedKey === key
          ? `if(!${fixedKeys}.has(${key})){${assign}}`
          : `if(!${fixedKeys}.has(${key})&&!${fixedKeys}.has(${decodedKey})){${assign}}`
      )
    }
    statements.push(`for(let ${index}=0;${index}<${keys}.length;${index}++){${loop.join(";")}}`)
  }
}

/** Records of one `string` index signature whose keys parse unchanged. */
const isPlainRecord = (ast: SchemaAST.Objects): boolean => {
  if (ast.propertySignatures.length !== 0 || ast.indexSignatures.length !== 1) return false
  const parameter = ast.indexSignatures[0].parameter
  return parameter._tag === "String" && parameter.checks === undefined && parameter.encoding === undefined &&
    getEncodingChecks(parameter) === undefined
}

/** Whether the decoded output of `ast` is always its input. */
const preservesInput = (ast: SchemaAST.AST): boolean => {
  switch (ast._tag) {
    case "Void":
    case "Arrays":
      return false
    case "Objects":
      return ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0
    case "Union":
      return ast.types.every((type) => lookupMemberValues(type) !== undefined)
    default:
      return true
  }
}

/**
 * Decodes a plain Record whose values decode to themselves into a copy of its
 * input: a copy has the input's string keys in the same order and needs no
 * writes. Inputs with symbol keys, which a copy would also include, and
 * strict parsing decode into an empty object instead.
 */
const emitPlainRecord = (
  ast: SchemaAST.Objects,
  input: string,
  output: string,
  statements: Array<string>,
  emitter: Emitter,
  path: string,
  indexKeys: string
): void => {
  const value = variable(emitter)
  const check: Array<string> = []
  const decoded = emit(ast.indexSignatures[0].type, value, check, emitter, "decode", `${path}.indexSignatures[0].type`)
  if (decoded !== value) throw new Error("Record values must decode to themselves")
  const keys = variable(emitter)
  const index = variable(emitter)
  const key = variable(emitter)
  const loop = (source: string, write: string) =>
    `for(let ${index}=0;${index}<${keys}.length;${index}++){const ${key}=${keys}[${index}],${value}=${source}[${key}];${
      check.join(";")
    };${write}}`
  statements.push(
    `let ${output},${keys}`,
    `if(${indexKeys}===void 0&&Object.getOwnPropertySymbols(${input}).length===0){` +
      // The copy has read every value: validate them in the copy.
      `${output}={...${input}};${keys}=Object.keys(${output});${loop(output, "")}}` +
      `else{${output}={};${keys}=${indexKeys}?.[0]??Object.keys(${input});${
        loop(
          input,
          `if(${key}==="__proto__")Object.defineProperty(${output},${key},{value:${value},writable:true,enumerable:true,configurable:true});else ${output}[${key}]=${value}`
        )
      }}`
  )
}

const emitBase = (
  ast: SchemaAST.AST,
  input: string,
  statements: Array<string>,
  emitter: Emitter,
  operation: Operation,
  path: string
): string => {
  const needsValue = operation === "decode"
  const invalid = failureExpression(operation)
  switch (ast._tag) {
    case "Null":
      statements.push(`if(${input}!==null)return ${invalid}`)
      return input
    case "Undefined":
      statements.push(`if(${input}!==void 0)return ${invalid}`)
      return input
    case "Void":
      return "void 0"
    case "Never":
      statements.push(`return ${invalid}`)
      return input
    case "Any":
    case "Unknown":
      return input
    case "ObjectKeyword":
      statements.push(
        `if((${input}===null||typeof ${input}!=="object")&&typeof ${input}!=="function")return ${invalid}`
      )
      return input
    case "Enum": {
      const values = constant(
        emitter,
        new Set(ast.enums.map((entry) => entry[1])),
        `new Set(${path}.enums.map(entry=>entry[1]))`
      )
      statements.push(`if(!${values}.has(${input}))return ${invalid}`)
      return input
    }
    case "UniqueSymbol": {
      const value = constant(emitter, ast.symbol, `${path}.symbol`)
      statements.push(`if(${input}!==${value})return ${invalid}`)
      return input
    }
    case "Literal": {
      const value = primitiveLiteral(ast.literal) ?? constant(emitter, ast.literal, `${path}.literal`)
      statements.push(`if(${input}!==${value})return ${invalid}`)
      return input
    }
    case "String":
      statements.push(`if(typeof ${input}!=="string")return ${invalid}`)
      return input
    case "Number":
      statements.push(`if(typeof ${input}!=="number")return ${invalid}`)
      return input
    case "Boolean":
      statements.push(`if(typeof ${input}!=="boolean")return ${invalid}`)
      return input
    case "Symbol":
      statements.push(`if(typeof ${input}!=="symbol")return ${invalid}`)
      return input
    case "BigInt":
      statements.push(`if(typeof ${input}!=="bigint")return ${invalid}`)
      return input
    case "TemplateLiteral": {
      const template = constant(emitter, ast, path)
      statements.push(`if(!T(${template},${input},o))return ${invalid}`)
      return input
    }
    case "Arrays": {
      statements.push(`if(!Array.isArray(${input}))return ${invalid}`)
      const length = variable(emitter)
      statements.push(`const ${length}=${input}.length`)
      const elementLength = ast.elements.length
      const requiredElementLength = ast.elements.findIndex(isOptional)
      const minimumElementLength = requiredElementLength === -1 ? elementLength : requiredElementLength
      const tailLength = Math.max(0, ast.rest.length - 1)
      if (ast.rest.length === 0) {
        statements.push(
          minimumElementLength === elementLength
            ? `if(${length}!==${elementLength})return ${invalid}`
            : `if(${length}<${minimumElementLength}||${length}>${elementLength})return ${invalid}`
        )
        if (minimumElementLength === elementLength) {
          const elements = ast.elements.map((element, index) => {
            const value = variable(emitter)
            statements.push(`const ${value}=${input}[${index}]`)
            return emit(element, value, statements, emitter, operation, `${path}.elements[${index}]`)
          })
          return needsValue ? `[${elements.join(",")}]` : input
        }
        const output = needsValue ? variable(emitter) : undefined
        if (output !== undefined) statements.push(`const ${output}=new Array(${length})`)
        for (let index = 0; index < elementLength; index++) {
          const value = variable(emitter)
          const elementStatements: Array<string> = [`const ${value}=${input}[${index}]`]
          const decoded = emit(
            ast.elements[index],
            value,
            elementStatements,
            emitter,
            operation,
            `${path}.elements[${index}]`
          )
          if (output !== undefined) elementStatements.push(`${output}[${index}]=${decoded}`)
          statements.push(
            index < minimumElementLength
              ? elementStatements.join(";")
              : `if(${index}<${length}){${elementStatements.join(";")}}`
          )
        }
        return output ?? input
      }
      if (minimumElementLength + tailLength > 0) {
        statements.push(`if(${length}<${minimumElementLength + tailLength})return ${invalid}`)
      }
      const output = needsValue ? variable(emitter) : undefined
      // Preallocating is several times faster than appending (or copying
      // with `slice`, which would also read every element a second time).
      if (output !== undefined) statements.push(`const ${output}=new Array(${length})`)
      for (let index = 0; index < elementLength; index++) {
        const value = variable(emitter)
        const elementStatements: Array<string> = [`const ${value}=${input}[${index}]`]
        const decoded = emit(
          ast.elements[index],
          value,
          elementStatements,
          emitter,
          operation,
          `${path}.elements[${index}]`
        )
        if (output !== undefined) elementStatements.push(`${output}[${index}]=${decoded}`)
        statements.push(
          index < minimumElementLength
            ? elementStatements.join(";")
            : `if(${index}<${length}){${elementStatements.join(";")}}`
        )
      }
      const index = variable(emitter)
      const restStatements: Array<string> = []
      const value = variable(emitter)
      restStatements.push(`const ${value}=${input}[${index}]`)
      const decoded = emit(ast.rest[0], value, restStatements, emitter, operation, `${path}.rest[0]`)
      if (output !== undefined) restStatements.push(`${output}[${index}]=${decoded}`)
      statements.push(
        `for(let ${index}=${elementLength};${index}<${
          tailLength === 0 ? length : `${length}-${tailLength}`
        };${index}++){${restStatements.join(";")}}`
      )
      for (let index = 0; index < tailLength; index++) {
        const inputIndex = `${length}-${tailLength - index}`
        const value = variable(emitter)
        statements.push(`const ${value}=${input}[${inputIndex}]`)
        const decoded = emit(ast.rest[index + 1], value, statements, emitter, operation, `${path}.rest[${index + 1}]`)
        if (output !== undefined) statements.push(`${output}[${inputIndex}]=${decoded}`)
      }
      return output ?? input
    }
    case "Objects": {
      if (ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0) {
        statements.push(`if(${input}===null||${input}===void 0)return ${invalid}`)
        return input
      }
      statements.push(
        `if(typeof ${input}!=="object"||${input}===null||Array.isArray(${input}))return ${invalid}`
      )
      // Strict parsing collects index keys before reading any declared fields,
      // just like the interpreter. Reuse that snapshot when decoding the indexes.
      const strict = `o!==D&&o.onExcessProperty==="error"`
      const indexKeys = ast.indexSignatures.length > 0 ? variable(emitter) : undefined
      if (indexKeys !== undefined) {
        const object = constant(emitter, ast, path)
        statements.push(
          `const ${indexKeys}=${strict}?${object}.indexSignatures.map(p=>G(${input},p.parameter,o)):void 0`
        )
      }
      const declared = expectedKeySet(emitter, ast, path)
      statements.push(
        indexKeys === undefined
          ? `if(${strict}&&E(${declared},${input}))return ${invalid}`
          : `if(${indexKeys}&&E(${declared},${input},${indexKeys}))return ${invalid}`
      )
      const output = needsValue ? variable(emitter) : undefined
      const hasOptional = ast.propertySignatures.some((property) => isOptional(property.type))
      if (output !== undefined && ast.propertySignatures.length > 0 && !hasOptional) {
        const properties = ast.propertySignatures.map((property, index) => {
          const propertyPath = `${path}.propertySignatures[${index}]`
          const key = propertyKey(emitter, property.name, `${propertyPath}.name`)
          const outputKey = typeof property.name === "string" && property.name !== "__proto__" ? key : `[${key}]`
          const value = variable(emitter)
          if (propertyNeedsPresenceCheck(property.name, property.type)) {
            statements.push(`if(!(${propertyPresence(input, key, property.name)}))return ${invalid}`)
          }
          statements.push(`const ${value}=${input}[${key}]`)
          return `${outputKey}:${emit(property.type, value, statements, emitter, operation, `${propertyPath}.type`)}`
        })
        statements.push(`const ${output}={${properties.join(",")}}`)
      } else if (
        output !== undefined && indexKeys !== undefined && isPlainRecord(ast) &&
        preservesInput(ast.indexSignatures[0].type)
      ) {
        emitPlainRecord(ast, input, output, statements, emitter, path, indexKeys)
        return output
      } else {
        if (output !== undefined) statements.push(`const ${output}={}`)
        for (let propertyIndex = 0; propertyIndex < ast.propertySignatures.length; propertyIndex++) {
          const property = ast.propertySignatures[propertyIndex]
          const propertyPath = `${path}.propertySignatures[${propertyIndex}]`
          const key = propertyKey(emitter, property.name, `${propertyPath}.name`)
          const value = variable(emitter)
          const propertyStatements: Array<string> = [`const ${value}=${input}[${key}]`]
          const decoded = emit(property.type, value, propertyStatements, emitter, operation, `${propertyPath}.type`)
          if (output !== undefined) propertyStatements.push(assignProperty(output, key, decoded, property.name))
          statements.push(
            isOptional(property.type)
              ? `if(${propertyPresence(input, key, property.name)}){${propertyStatements.join(";")}}`
              : `${
                propertyNeedsPresenceCheck(property.name, property.type)
                  ? `if(!(${propertyPresence(input, key, property.name)}))return ${invalid};`
                  : ""
              }${propertyStatements.join(";")}`
          )
        }
      }
      if (indexKeys !== undefined) emitIndexes(ast, input, output, statements, emitter, operation, path, indexKeys)
      return output ?? input
    }
    case "Union": {
      const memberValues = ast.types.map(lookupMemberValues)
      if (memberValues.every((values) => values !== undefined)) {
        const references = ast.types.map((type, index) => lookupMemberReferences(type, `${path}.types[${index}]`))
        if (ast.options?.mode !== "oneOf") {
          const values = constant(emitter, new Set(memberValues.flat()), `new Set([${references.flat().join(",")}])`)
          statements.push(`if(!${values}.has(${input}))return ${invalid}`)
        } else {
          const counts = new Map<unknown, number>()
          const valueReferences = new Map<unknown, string>()
          for (let memberIndex = 0; memberIndex < memberValues.length; memberIndex++) {
            const values = memberValues[memberIndex]
            for (let valueIndex = 0; valueIndex < values.length; valueIndex++) {
              const value = values[valueIndex]
              counts.set(value, (counts.get(value) ?? 0) + 1)
              if (!valueReferences.has(value)) valueReferences.set(value, references[memberIndex][valueIndex])
            }
          }
          const entries = [...counts].map(([value, count]) => `[${valueReferences.get(value)},${count}]`)
          const lookup = constant(emitter, counts, `new Map([${entries.join(",")}])`)
          statements.push(`if(${lookup}.get(${input})!==1)return ${invalid}`)
        }
        return input
      }
      const guarded = emitGuardedUnion(ast, memberValues, input, statements, emitter, operation, path)
      if (guarded !== undefined) return guarded
      const tagged = emitTaggedUnion(ast, input, statements, emitter, operation, path)
      if (tagged !== undefined) return tagged
      const sequential = emitSequentialUnion(ast, input, statements, emitter, operation, path)
      if (sequential !== undefined) return sequential
      const candidates = variable(emitter)
      const output = variable(emitter)
      const candidate = variable(emitter)
      const index = variable(emitter)
      const decoder = variable(emitter)
      const types = constant(emitter, ast.types, `${path}.types`)
      const decoders = emitUnionHelper(ast, emitter, operation, path)
      const select = variable(emitter)
      emitter.initializers.push(`const ${select}=U(${types})`)
      statements.push(
        `const ${candidates}=${select}(${input},false)`,
        `let ${output}=${invalid},${candidate},${decoder}`
      )
      if (ast.options?.mode !== "oneOf") {
        statements.push(
          `for(let ${index}=0;${index}<${candidates}.length;${index}++){${decoder}=${decoders}[${candidates}[${index}]];${candidate}=${decoder}(${input},o);if(${candidate}!==${invalid}){${output}=${candidate};break}}`
        )
        statements.push(`if(${output}===${invalid})return ${invalid}`)
      } else {
        const successes = variable(emitter)
        statements.push(`let ${successes}=0`)
        statements.push(
          `for(let ${index}=0;${index}<${candidates}.length;${index}++){${decoder}=${decoders}[${candidates}[${index}]];${candidate}=${decoder}(${input},o);if(${candidate}!==${invalid}){if(++${successes}>1)return ${invalid};${output}=${candidate}}}`
        )
        statements.push(`if(${successes}!==1)return ${invalid}`)
      }
      return output
    }
    default:
      throw new Error(`Unsupported Schema AST: ${ast._tag}`)
  }
}

/**
 * Whether `ast` rejects `value` by its type alone, before running any checks,
 * so that a guarded branch for `value` can be tested first.
 */
const rejectsBeforeChecks = (ast: SchemaAST.AST, value: unknown): boolean => {
  switch (ast._tag) {
    case "Never":
      return true
    case "String":
    case "TemplateLiteral":
      return typeof value !== "string"
    case "Number":
      return typeof value !== "number"
    case "Boolean":
      return typeof value !== "boolean"
    case "Symbol":
      return typeof value !== "symbol"
    case "BigInt":
      return typeof value !== "bigint"
    case "Null":
      return value !== null
    case "Undefined":
      return value !== undefined
    case "Literal":
      return value !== ast.literal
    case "Arrays":
    case "ObjectKeyword":
      return (typeof value !== "object" || value === null) && typeof value !== "function"
    case "Objects":
      return ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0
        ? value === null || value === undefined
        : typeof value !== "object" || value === null
    case "Union":
      return ast.types.every((type) => rejectsBeforeChecks(type, value))
    default:
      return false
  }
}

const maxInlineValues = 4

/**
 * Unions of unit members and a single other member, such as `NullOr(X)` and
 * `UndefinedOr(X)`: compare the unit values directly, and otherwise emit the
 * remaining member inline. The remaining member must reject the unit values by
 * type, so the members cannot both succeed and the order of attempts is
 * unobservable.
 */
const emitGuardedUnion = (
  ast: SchemaAST.Union,
  memberValues: ReadonlyArray<ReadonlyArray<unknown> | undefined>,
  input: string,
  statements: Array<string>,
  emitter: Emitter,
  operation: Operation,
  path: string
): string | undefined => {
  const otherIndex = memberValues.findIndex((values) => values === undefined)
  if (
    otherIndex === -1 || memberValues.findIndex((values, index) => index > otherIndex && values === undefined) !== -1
  ) {
    return undefined
  }
  const other = ast.types[otherIndex]
  const values: Array<string> = []
  const seen = new Set<unknown>()
  for (const memberValue of memberValues) {
    if (memberValue === undefined) continue
    for (const value of memberValue) {
      // oneOf members must not share values; duplicates in anyOf are harmless.
      if (seen.has(value)) {
        if (ast.options?.mode === "oneOf") return undefined
        continue
      }
      seen.add(value)
      const literal = primitiveLiteral(value)
      if (literal === undefined || !rejectsBeforeChecks(other, value)) return undefined
      values.push(literal)
    }
  }
  if (values.length === 0 || values.length > maxInlineValues) return undefined
  const condition = values.map((value) => `${input}===${value}`).join("||")
  const otherStatements: Array<string> = []
  const decoded = emit(other, input, otherStatements, emitter, operation, `${path}.types[${otherIndex}]`)
  if (operation !== "decode" || decoded === input) {
    statements.push(`if(!(${condition})){${otherStatements.join(";")}}`)
    return operation === "decode" ? input : "true"
  }
  const output = variable(emitter)
  statements.push(`let ${output}=${input}`, `if(!(${condition})){${otherStatements.join(";")};${output}=${decoded}}`)
  return output
}

const maxSequentialMembers = 4

/**
 * Small Unions without discriminants: the candidate index could only exclude
 * members whose decoders reject the input anyway, so try every member in
 * order directly, without selecting candidates first.
 */
const emitSequentialUnion = (
  ast: SchemaAST.Union,
  input: string,
  statements: Array<string>,
  emitter: Emitter,
  operation: Operation,
  path: string
): string | undefined => {
  if (
    ast.types.length < 2 || ast.types.length > maxSequentialMembers ||
    ast.types.some((type) => SchemaAST.collectSentinels(SchemaAST.toCandidate(type)).length > 0)
  ) {
    return undefined
  }
  const decoders = ast.types.map((type, index) =>
    emitDecoderHelper(type, emitter, operation, `${path}.types[${index}]`)
  )
  const oneOf = ast.options?.mode === "oneOf"
  if (operation !== "decode") {
    if (!oneOf) {
      statements.push(`if(${decoders.map((decoder) => `!${decoder}(${input},o)`).join("&&")})return false`)
      return "true"
    }
    const count = variable(emitter)
    statements.push(`let ${count}=${decoders[0]}(${input},o)?1:0`)
    for (let index = 1; index < decoders.length; index++) {
      statements.push(`if(${decoders[index]}(${input},o)&&++${count}>1)return false`)
    }
    statements.push(`if(${count}===0)return false`)
    return "true"
  }
  const output = variable(emitter)
  if (!oneOf) {
    let chain = "return I"
    for (let index = decoders.length - 1; index > 0; index--) {
      chain = `${output}=${decoders[index]}(${input},o);if(${output}===I){${chain}}`
    }
    statements.push(`let ${output}=${decoders[0]}(${input},o)`, `if(${output}===I){${chain}}`)
    return output
  }
  const candidate = variable(emitter)
  statements.push(`let ${output}=${decoders[0]}(${input},o),${candidate}`)
  for (let index = 1; index < decoders.length; index++) {
    statements.push(
      `${candidate}=${decoders[index]}(${input},o)`,
      `if(${candidate}!==I){if(${output}!==I)return I;${output}=${candidate}}`
    )
  }
  statements.push(`if(${output}===I)return I`)
  return output
}

const getDiscriminant = (ast: SchemaAST.AST, key: string): unknown => {
  if (ast._tag !== "Objects" || ast.checks !== undefined) return undefined
  for (const property of ast.propertySignatures) {
    if (property.name !== key) continue
    const type = property.type
    if (
      type._tag !== "Literal" || type.checks !== undefined || getEncodingChecks(type) !== undefined ||
      type.encoding !== undefined || isOptional(type)
    ) {
      return undefined
    }
    return type.literal
  }
  return undefined
}

/**
 * Unions of Structs that each declare a distinct literal under a shared key:
 * only the member whose literal equals the input's value can succeed, so
 * dispatch on that value directly.
 */
const emitTaggedUnion = (
  ast: SchemaAST.Union,
  input: string,
  statements: Array<string>,
  emitter: Emitter,
  operation: Operation,
  path: string
): string | undefined => {
  if (ast.types.length < 2) return undefined
  const first = ast.types[0]
  if (first._tag !== "Objects") return undefined
  let key: string | undefined
  let labels: Array<string> | undefined
  for (const property of first.propertySignatures) {
    if (typeof property.name !== "string" || property.name === "__proto__") continue
    const candidate = property.name
    const seen = new Set<unknown>()
    const caseLabels: Array<string> = []
    for (const type of ast.types) {
      const value = getDiscriminant(type, candidate)
      const label = typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? primitiveLiteral(value)
        : undefined
      // `seen` uses SameValueZero, like `switch` compares 0 and -0.
      if (label === undefined || seen.has(value)) break
      seen.add(value)
      caseLabels.push(label)
    }
    if (caseLabels.length === ast.types.length) {
      key = candidate
      labels = caseLabels
      break
    }
  }
  if (key === undefined || labels === undefined) return undefined
  const invalid = failureExpression(operation)
  const output = operation === "decode" ? variable(emitter) : undefined
  const cases = ast.types.map((type, index) => {
    const decoder = emitDecoderHelper(type, emitter, operation, `${path}.types[${index}]`)
    return output !== undefined
      ? `case ${labels[index]}:${output}=${decoder}(${input},o);break`
      : `case ${labels[index]}:if(!${decoder}(${input},o))return false;break`
  })
  statements.push(`if(typeof ${input}!=="object"||${input}===null)return ${invalid}`)
  const discriminant = `${input}[${JSON.stringify(key)}]`
  if (output === undefined) {
    statements.push(`switch(${discriminant}){${cases.join(";")};default:return false}`)
    return "true"
  }
  statements.push(
    `let ${output}`,
    `switch(${discriminant}){${cases.join(";")};default:return I}`,
    `if(${output}===I)return I`
  )
  return output
}

/** @internal */
export interface Binding {
  readonly value: unknown
  readonly reference: string
}

/** @internal */
export const runtimeReference = (name: keyof typeof runtime): string => `R.${name}`

const runtimeBindings = (aliases: Readonly<Record<string, keyof typeof runtime>>): string =>
  `const {${Object.entries(aliases).map(([alias, name]) => `${name}:${alias}`).join(",")}}=R;`

/** @internal */
export interface GeneratedOperation {
  readonly source: string
  readonly bindings: ReadonlyArray<Binding>
}

const runtimeAliases: ReadonlyArray<readonly [string, keyof typeof runtime]> = [
  ["I", "invalid"],
  ["K", "getCheckIssues"],
  ["T", "matchesTemplateLiteral"],
  ["U", "getCandidateIndex"],
  ["G", "getIndexSignatureKeys"],
  ["D", "defaultParseOptions"],
  ["E", "hasExcessKeys"]
]

const emitOperation = (ast: SchemaAST.AST, operation: Operation, path = "ast"): GeneratedOperation => {
  const emitter: Emitter = {
    statements: [],
    helpers: [],
    initializers: [],
    decoderHelpers: new Map(),
    unionHelpers: new Map(),
    bindings: [],
    constantIndexes: new Map(),
    expectedKeys: new Map(),
    next: 0
  }
  const output = emit(ast, "i", emitter.statements, emitter, operation, path)
  const helpers = emitter.helpers.map((helper) => `${helper};`).join("")
  const initializers = emitter.initializers.map((initializer) => `${initializer};`).join("")
  const body = `${emitter.statements.join(";")};return ${output}`
  const code = `${helpers}${initializers}${body}`
  const aliases: Record<string, keyof typeof runtime> = {}
  for (const [alias, name] of runtimeAliases) {
    if (new RegExp(`(?<![\\w$.])${alias}(?![\\w$])`).test(code)) aliases[alias] = name
  }
  const prologue = Object.keys(aliases).length === 0 ? "" : runtimeBindings(aliases)
  // The parenthesized function expression hints V8 to compile it eagerly.
  const source = `"use strict";${prologue}${helpers}${initializers}return (function(i,o){${body}})`
  return { source, bindings: emitter.bindings }
}

/** @internal */
export type DecoderOperation = keyof CompiledDecoder

const renderOperation = (emitted: GeneratedOperation): string =>
  `(function(C,R){${emitted.source}})([${emitted.bindings.map((binding) => binding.reference).join(",")}],R)`

/**
 * Prefix of generated Struct constructors: generated children may be replaced,
 * so a Struct whose fields have compiled entries is constructed by its
 * `makeEffect` operation. The rest of the source equals the `decode` source.
 *
 * @internal
 */
export const objectMakeGuard = "if(ast.propertySignatures.some(p=>resolve(p.type).compiled!==void 0))return;"

const isMiddlewareOnly = (ast: SchemaAST.AST): boolean =>
  ast.encoding?.length === 1 && ast.encoding[0].transformation._tag === "Middleware" &&
  ast.encoding[0].to.encoding === undefined

/** @internal */
export function generate(ast: SchemaAST.AST, operation: DecoderOperation): string | undefined {
  if (operation === "make") {
    if (!shouldCompileMake(ast)) return undefined
    if (ast._tag === "Objects") {
      return `${objectMakeGuard}return ${renderOperation(emitOperation(ast, "decode"))}`
    }
    const element = renderOperation(emitOperation(ast.rest[0], "decode", "ast.rest[0]"))
    return `const e=resolve(ast.rest[0]),m=e.compiled===void 0?${element}:e.make;if(m===void 0)return;` +
      "return (function(i,o){if(i===R.missing)return R.missing;if(!Array.isArray(i))return R.invalid;" +
      "const out=new Array(i.length);for(let x=0;x<i.length;x++){const v=m(i[x],o);" +
      "if(v===R.invalid||v===R.missing)return R.invalid;out[x]=v}" +
      "return R.getCheckIssues(ast,out,false,o)?R.invalid:out})"
  }
  if (operation === "is" || operation === "decode") {
    if (!shouldCompileParser(ast)) return undefined
    const emission = getEmission(ast)
    if (emission === "unsupported" || operation === "is" && emission !== "is") return undefined
    return "return " + renderOperation(emitOperation(ast, operation))
  }
  if (operation === "decodeEffect") {
    const encoding = emitEncoding(ast)
    if (encoding !== undefined) return encoding
  }
  const object = ast._tag !== "Objects"
    ? "undefined"
    : ast.propertySignatures.length > 0 && ast.indexSignatures.length === 0 &&
        ast.propertySignatures.length <= maxGeneratedNodes
    ? emitObject(ast, operation === "makeEffect" ? "make" : "decode")
    : operation === "decodeEffect"
    ? emitRecord(ast) ?? "undefined"
    : "undefined"
  const array = ast._tag === "Arrays" && ast.elements.length === 0 && ast.rest.length === 1
    ? emitArray()
    : "undefined"
  if (operation === "makeEffect") {
    // Without a generated base, the registry builds the same interpreted
    // constructor. Leaving it uninstalled lets classes validate their fields
    // before constructing the instance outside the parser.
    return object === "undefined" && array === "undefined" ? undefined : `return R.make(ast,resolve,${object},${array})`
  }
  const checkpoint = ast.encoding !== undefined && getEmission(ast, 0, true) !== "unsupported"
    ? `()=>${renderOperation(emitOperation(ast, "decode"))}`
    : "undefined"
  if (isMiddlewareOnly(ast)) return `return R.decodeMiddleware(ast,resolve,${object},${checkpoint},${array})`
  return `return R.decode(ast,resolve,${object},${getEmission(ast) !== "unsupported"},${checkpoint},${array})`
}

const emitArray = (): string =>
  `function({getElement,makeState,step,resume,finish}){let parser;return function(input,o,output){
    const p=parser??=getElement();let r,t,value,s;
    for(let index=0,end=input.length;index<end;index++){
      const item=input[index];r=p(item,o);
      if(R.isSameExit(r)&&item!==R.missing){output[index]=item;continue}
      if(!R.effectIsExit(r))return resume(s??=makeState(input,o,output),item,index,r,end);
      if(r._tag==="Success"&&(value=R.isSameExit(r)?item:r[R.args])!==R.missing){output[index]=value}
      else{t=step(s??=makeState(input,o,output),item,r,index);if(t)return t}
    }
    if(s!==void 0&&s.issues!==void 0)return finish(s)
  }}`

const inlineTypePredicate = (ast: SchemaAST.AST, input: string, path: string): string | undefined => {
  switch (ast._tag) {
    case "Null":
      return `${input}===null`
    case "Undefined":
      return `${input}===void 0`
    case "Never":
      return "false"
    case "Any":
    case "Unknown":
      return "true"
    case "ObjectKeyword":
      return `((${input}!==null&&typeof ${input}==="object")||typeof ${input}==="function")`
    case "UniqueSymbol":
      return `${input}===${path}.symbol`
    case "Literal":
      return `${input}===${path}.literal`
    case "String":
      return `typeof ${input}==="string"`
    case "Number":
      return `typeof ${input}==="number"`
    case "Boolean":
      return `typeof ${input}==="boolean"`
    case "Symbol":
      return `typeof ${input}==="symbol"`
    case "BigInt":
      return `typeof ${input}==="bigint"`
    case "TemplateLiteral":
      // Its parser reports structured issues, not an InvalidType failure.
      return undefined
    default:
      return undefined
  }
}

const emitEncoding = (ast: SchemaAST.AST): string | undefined => {
  const links = ast.encoding
  if (links?.length !== 1 || getEncodingChecks(ast) !== undefined) return undefined
  const link = links[0]
  const transformation = link.transformation
  if (
    link.to.encoding !== undefined ||
    getEncodingChecks(link.to) !== undefined ||
    transformation._tag !== "Transformation" ||
    transformation.decode._tag !== "Transform"
  ) {
    return undefined
  }
  const source = inlineTypePredicate(link.to, "i", "ast.encoding[0].to")
  const target = inlineTypePredicate(ast, "value", "ast")
  if (source === undefined || target === undefined) return undefined
  const regExps: Array<string> = []
  const declareRegExp: DeclareRegExp = (regExp) => {
    const name = `re${regExps.length}`
    regExps.push(`${name}=/${regExp.source}/${regExp.flags}`)
    return name
  }
  // Only side-effect free checks are inlined: failures run them again for diagnostics.
  const targetInline = ast.checks === undefined
    ? undefined
    : inlineChecks(ast.checks, "ast.checks", "value", declareRegExp, undefined, ast._tag === "Number")
  const success = ast.checks === undefined
    ? "R.succeed(value)"
    : targetInline === undefined
    ? "R.check(ast,value,o)"
    : `o.disableChecks||${targetInline.expression}?R.succeed(value):R.check(ast,value,o)`
  const sourceInline = link.to.checks === undefined
    ? undefined
    : inlineChecks(
      link.to.checks,
      "ast.encoding[0].to.checks",
      "i",
      declareRegExp,
      undefined,
      link.to._tag === "Number"
    )
  const sourceIssues = "const issues=R.getCheckIssues(from,i,false,o);" +
    "if(issues!==void 0)return R.invalidEncodingChecks(ast,i,issues,o);"
  const sourceChecks = link.to.checks === undefined
    ? ""
    : sourceInline === undefined
    ? sourceIssues
    : `if(!o.disableChecks&&!(${sourceInline.expression})){${sourceIssues}}`
  const constants = regExps.map((declaration) => `,${declaration}`).join("")
  return `const transform=ast.encoding[0].transformation.decode.transform,from=ast.encoding[0].to${constants};return (function(i,o){try{
    if(i===R.missing)return R.missingExit;
    if(!(${source}))return R.invalidEncoding(ast,1,i,i,o);
    ${sourceChecks}const value=transform(i);
    if(value===R.missing)return R.missingExit;
    if(!(${target}))return R.invalidEncoding(ast,0,i,value,o);
    return ${success}
  }catch(e){return R.die(e)}})`
}

const canInlineEncoding = (ast: SchemaAST.AST): ast is SchemaAST.AST & { readonly encoding: SchemaAST.Encoding } =>
  ast.encoding !== undefined &&
  ast.checks === undefined &&
  getEncodingChecks(ast) === undefined &&
  inlineTypePredicate(ast, "v", "ast") !== undefined &&
  ast.encoding.every((link, index, links) =>
    link.to.encoding === undefined &&
    getEncodingChecks(link.to) === undefined &&
    // Only the initial source may have checks; they run before any transformation.
    (link.to.checks === undefined || index === links.length - 1) &&
    inlineTypePredicate(link.to, "v", "ast") !== undefined &&
    link.transformation._tag === "Transformation" &&
    (link.transformation.decode._tag === "Passthrough" || link.transformation.decode._tag === "Transform")
  )

const inlinePropertyHandler =
  `const handle=(state,index,property,present,input,result)=>{let value;if(R.isSameExit(result)){if(!present)return;value=input}else{if(!R.effectIsExit(result))return resume(state,index,result);if(result._tag!=="Success"||(value=result[R.args])===R.missing)return step(state,property,result)}const name=property.name;if(name==="__proto__")Object.defineProperty(state.out,name,{value,writable:true,enumerable:true,configurable:true});else state.out[name]=value}`

/**
 * A guard that holds exactly when `ast`, which has no encoding, accepts
 * `value` without diagnostics, or `undefined` when it has no inline form.
 * Only side-effect free checks are inlined: a rejected value is parsed again
 * for diagnostics.
 */
const inlineTypeGuard = (
  ast: SchemaAST.AST,
  value: string,
  path: string,
  declareRegExp: DeclareRegExp
): string | undefined => {
  if (ast.encoding !== undefined || getEncodingChecks(ast) !== undefined) return undefined
  const predicate = inlineTypePredicate(ast, value, path)
  if (predicate === undefined) return undefined
  if (ast.checks === undefined) return `(${predicate})`
  const checks = inlineChecks(ast.checks, `${path}.checks`, value, declareRegExp, undefined, ast._tag === "Number")
  return checks && `(${predicate})&&(o.disableChecks||${checks.expression})`
}

/**
 * Records of a single `string` index signature, whose keys may be decoded by
 * synchronous transformations. Each key is decoded once: a failure reports
 * the issue of its entry directly, and a suspended value continues with the
 * remaining entries.
 */
const emitRecord = (ast: SchemaAST.Objects): string | undefined => {
  if (ast.propertySignatures.length !== 0 || ast.indexSignatures.length !== 1) return undefined
  const signature = ast.indexSignatures[0]
  // The interpreter selects the keys that its encoded side matches.
  const selector = SchemaAST.toEncoded(signature.parameter)
  if (selector._tag !== "String" || getEncodingChecks(selector) !== undefined) return undefined
  const parameter = SchemaAST.parameterFromPropertyKey(signature.parameter)
  const links = parameter.encoding
  if (links === undefined ? parameter.checks !== selector.checks : !canInlineEncoding(parameter)) return undefined
  if (links !== undefined) {
    const source = links[links.length - 1].to
    if (source._tag !== "String" || source.checks !== selector.checks) return undefined
  }
  const initializers: Array<string> = []
  let regExps = 0
  const declareRegExp: DeclareRegExp = (regExp) => {
    const name = `re${regExps++}`
    initializers.push(`const ${name}=/${regExp.source}/${regExp.flags}`)
    return name
  }
  const loop: Array<string> = ["const k=keys[j]"]
  if (selector.checks !== undefined) {
    const selected = inlineChecks(selector.checks, "", "k", declareRegExp, undefined)
    if (selected === undefined) return undefined
    // Source checks pass for every selected key.
    loop.push(`if(!o.disableChecks&&!(${selected.expression}))continue`)
  }
  loop.push("let k2=k")
  if (links !== undefined) {
    initializers.push("const kp=R.parameterFromPropertyKey(ast.indexSignatures[0].parameter)")
    const chain: Array<string> = []
    for (let linkIndex = links.length - 1; linkIndex >= 0; linkIndex--) {
      const transformation = links[linkIndex].transformation
      if (transformation._tag === "Transformation" && transformation.decode._tag === "Transform") {
        const transform = `t${linkIndex}`
        initializers.push(`const ${transform}=kp.encoding[${linkIndex}].transformation.decode.transform`)
        chain.push(`try{k2=${transform}(k2)}catch(e){return stepEntry(i,o,k,R.die(e))}`, "if(k2===R.missing)break key")
      }
      const target = linkIndex === 0 ? parameter : links[linkIndex - 1].to
      const targetPath = linkIndex === 0 ? "kp" : `kp.encoding[${linkIndex - 1}].to`
      chain.push(
        `if(!(${
          inlineTypePredicate(target, "k2", targetPath)
        }))return stepEntry(i,o,k,R.invalidEncoding(kp,${linkIndex},k,k2,o))`
      )
    }
    loop.push(`key:{${chain.join(";")}}`)
  }
  const valuePath = "ast.indexSignatures[0].type"
  const parse = "const r=(vp??=getIndexes()[0].value)(v,o);" +
    "if(R.isSameExit(r))x=v;else if(!R.effectIsExit(r))return resumeEntry(i,o,out,keys,j,k,k2,v,r,run);" +
    "else if(r._tag===\"Success\")x=r[R.args];else return stepEntry(i,o,k,r)"
  loop.push("const v=i[k]", "let x")
  const guard = inlineTypeGuard(signature.type, "v", valuePath, declareRegExp)
  if (guard !== undefined) {
    loop.push(`if(${guard})x=v;else{${parse}}`)
  } else if (getEmission(signature.type) !== "unsupported") {
    initializers.push(`const dv=${renderOperation(emitOperation(signature.type, "decode", valuePath))}`)
    // A rejected value is parsed again for diagnostics, like `decode`.
    loop.push(`x=dv(v,o);if(x===R.invalid){${parse}}`)
  } else {
    loop.push(parse)
  }
  loop.push(
    "if(k2!==R.missing&&x!==R.missing){if(k2===\"__proto__\")Object.defineProperty(out,k2,{value:x,writable:true,enumerable:true,configurable:true});else out[k2]=x}"
  )
  return `function({ast,getIndexes,fallback,stepEntry,resumeEntry}){${initializers.join(";")};let vp;` +
    `const run=(i,o,out,keys,j)=>{for(;j<keys.length;j++){${loop.join(";")}}};` +
    "return (function(i,o){try{if(i===R.missing)return R.missingExit;" +
    "if(o.errors===\"all\"||o.onExcessProperty!==void 0||(o.concurrency!==void 0&&o.concurrency!==1))return fallback(i,o);" +
    "if(typeof i!==\"object\"||i===null||Array.isArray(i))return R.invalidType(ast,i,o);" +
    "const out={},t=run(i,o,out,Object.keys(i),0);return t===void 0?R.succeed(out):t" +
    "}catch(e){return R.die(e)}})}"
}

type ObjectMode = "decode" | "make"

const emitObject = (ast: SchemaAST.Objects, mode: ObjectMode): string => {
  const initializers: Array<string> = []
  const transforms = new Map<object, string>()
  const bindTransform = (transform: object, path: string): string => {
    let name = transforms.get(transform)
    if (name === undefined) {
      name = `t${transforms.size}`
      transforms.set(transform, name)
      initializers.push(`const ${name}=${path}`)
    }
    return name
  }
  let regExps = 0
  const declareRegExp: DeclareRegExp = (regExp) => {
    const name = `re${regExps++}`
    initializers.push(`const ${name}=/${regExp.source}/${regExp.flags}`)
    return name
  }
  let usesInlinePropertyHandler = false
  let usesInlinePropertyFailure = false
  let usesInlineSourceFailure = false
  let usesFallbackProperty = false
  const kinds = ast.propertySignatures.map((property, index) =>
    canInlineEncoding(property.type)
      ? "encoding"
      : typeof property.name === "symbol"
      ? "generic"
      : inlineTypeGuard(property.type, "x", `ast.propertySignatures[${index}].type`, () => "r") !== undefined
      ? "type"
      // An Array with a fast decoder keeps it, and selects detailed elements after it fails.
      : mode === "decode" && isInlineArray(property.type) && getEmission(property.type) === "unsupported"
      ? "array"
      : "generic"
  )
  const allEncoding = ast.propertySignatures.every((property, index) =>
    typeof property.name !== "symbol" && kinds[index] === "encoding"
  )
  // Without parsers on the successful path, the properties are resolved lazily.
  const lazyProperties = allEncoding || kinds.every((kind) => kind === "type" || kind === "array")
  const descriptorOf = (index: number) => lazyProperties ? `p(${index})` : `properties[${index}]`
  // A Struct without its own checks or encodings is the parser of a Suspend
  // that returns it, so directly recursive elements call it without a wrapper.
  const recursive = ast.checks === undefined && ast.encoding === undefined && getEncodingChecks(ast) === undefined
  if (lazyProperties) initializers.push("const p=i=>getProperties()[i]")
  // The parse state is only needed by diagnostics and suspended parsers.
  const state = "(st??={ast,input:i,out,options:o,issues:void 0})"
  const statements = [
    "if(i===R.missing)return R.missingExit",
    "if(o.errors===\"all\"||o.onExcessProperty!==void 0||(o.concurrency!==void 0&&o.concurrency!==1))return fallback(i,o)",
    "if(typeof i!==\"object\"||i===null||Array.isArray(i))return R.invalidType(ast,i,o)",
    lazyProperties ? "const out={}" : "const properties=getProperties(),out={}",
    "let r,t,value,st"
  ]
  ast.propertySignatures.forEach((property, index) => {
    const key = typeof property.name === "symbol" ? `properties[${index}].name` : JSON.stringify(String(property.name))
    const present = propertyPresence("i", key, property.name)
    const handle =
      `if(R.isSameExit(r)){if(h${index}){${assignProperty("out", key, `v${index}`, property.name)}}}else{` +
      `if(!R.effectIsExit(r))return resume(${state},${index},r);` +
      `if(r._tag==="Success"&&(value=r[R.args])!==R.missing){${assignProperty("out", key, "value", property.name)}}` +
      `else{t=step(${state},p${index},r);if(t)return t}}`
    const propertyPath = `ast.propertySignatures[${index}].type`
    const type = property.type
    if (kinds[index] === "type") {
      usesInlinePropertyHandler = true
      usesFallbackProperty = true
      // Unit values are read once, keeping the source independent of them.
      let typePath = propertyPath
      if (type._tag === "Literal" || type._tag === "UniqueSymbol") {
        typePath = `u${index}`
        initializers.push(`const ${typePath}=${propertyPath}`)
      }
      const guard = (value: string) => inlineTypeGuard(type, value, typePath, declareRegExp)!
      const slow = (value: string) => `t=fallbackProperty(${state},${index},h${index},${value},o);if(t)return t`
      const read = `const h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`
      if (mode === "make") {
        // A child with a compiled entry constructs its own values.
        initializers.push(`const g${index}=resolve(${propertyPath}).compiled===void 0`)
        const fast = `if(g${index}&&h${index}&&${guard(`v${index}`)}){${
          assignProperty("out", key, `v${index}`, property.name)
        }}else{${slow(`v${index}`)}}`
        if (type.context?.constructorDefault === undefined) {
          statements.push(read, fast)
        } else {
          // A successful default is immutable: unwrap it once, and validate
          // it for every construction, like the interpreter.
          initializers.push(
            `const dd${index}=${propertyPath}.context.constructorDefault,` +
              `ok${index}=R.effectIsExit(dd${index})&&dd${index}._tag==="Success"&&dd${index}[R.args]!==R.missing,` +
              `dv${index}=ok${index}?dd${index}[R.args]:void 0`
          )
          statements.push(
            read,
            `if(g${index}&&(v${index}===R.missing||v${index}===void 0)){if(ok${index}&&${guard(`dv${index}`)}){${
              assignProperty("out", key, `dv${index}`, property.name)
            }}else{${slow(`v${index}`)}}}else ${fast}`
          )
        }
      } else if (isOptional(type) || propertyNeedsPresenceCheck(property.name, type)) {
        statements.push(
          read,
          `if(h${index}&&${guard(`v${index}`)}){${assignProperty("out", key, `v${index}`, property.name)}}else{${
            slow(`v${index}`)
          }}`
        )
      } else {
        // A required value that rejects `undefined`: test presence only on failure.
        statements.push(
          `const v${index}=i[${key}]`,
          `if(${guard(`v${index}`)}){${assignProperty("out", key, `v${index}`, property.name)}}else{` +
            `const h${index}=${present};${slow(`h${index}?v${index}:R.missing`)}}`
        )
      }
      return
    }
    if (kinds[index] === "array") {
      usesInlinePropertyHandler = true
      usesFallbackProperty = true
      const elementPath = `${propertyPath}.rest[0]`
      initializers.push(
        `let el${index}`,
        `const element${index}=()=>{const e=${elementPath};return ${
          recursive ? `e._tag==="Suspend"&&resolve(e).compiled===void 0&&e.thunk()===ast?self:` : ""
        }R.lazyParser(resolve,e,"parser")}`
      )
      const loop = [
        `const item=v${index}[x]`,
        `const e=(el${index}??=element${index}())(item,o)`,
        `if(R.isSameExit(e)&&item!==R.missing){a${index}[x]=item;continue}`,
        `if(R.effectIsExit(e)&&e._tag==="Success"&&(value=e[R.args])!==R.missing){a${index}[x]=value;continue}`,
        `r=R.continueArray(${propertyPath},el${index},v${index},o,a${index},x,e,${descriptorOf(index)}.parser);break`
      ]
      statements.push(
        `const h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`,
        `if(Array.isArray(v${index})){const n${index}=v${index}.length,a${index}=new Array(n${index});r=void 0;` +
          `for(let x=0;x<n${index};x++){${loop.join(";")}}` +
          `if(r===void 0){${assignProperty("out", key, `a${index}`, property.name)}}` +
          `else{t=handle(${state},${index},${descriptorOf(index)},h${index},v${index},r);if(t)return t}}` +
          `else{t=fallbackProperty(${state},${index},h${index},v${index},o);if(t)return t}`
      )
      return
    }
    if (kinds[index] === "encoding") {
      const encodedType = type as SchemaAST.AST & { readonly encoding: SchemaAST.Encoding }
      usesInlinePropertyHandler = true
      const descriptor = lazyProperties ? `p(${index})` : `p${index}`
      const handleInline = `t=handle(${state},${index},${descriptor},h${index},v${index},r);if(t)return t`
      const links = encodedType.encoding
      const sourceAst = links[links.length - 1].to
      const sourcePath = `${propertyPath}.encoding[${links.length - 1}].to`
      const source = inlineTypePredicate(sourceAst, `v${index}`, sourcePath)!
      const sourceChecks = sourceAst.checks !== undefined
      if (sourceChecks) initializers.push(`const s${index}=${sourcePath}`)
      const sourceInline = sourceChecks
        ? inlineChecks(
          sourceAst.checks!,
          `${sourcePath}.checks`,
          `v${index}`,
          declareRegExp,
          undefined,
          sourceAst._tag === "Number"
        )
        : undefined
      const checkSource = !sourceChecks
        ? ""
        : sourceInline === undefined
        ? `const c${index}=R.getCheckIssues(s${index},v${index},false,o);`
        : `const c${index}=o.disableChecks||${sourceInline.expression}?void 0:R.getCheckIssues(s${index},v${index},false,o);`
      // Share cold diagnostics without adding a call to the successful path.
      if (lazyProperties && links.length === 1 && property.name !== "__proto__") {
        usesInlinePropertyFailure = true
        usesFallbackProperty = true
        const transformation = links[0].transformation
        let decoded = `v${index}`
        if (transformation._tag === "Transformation" && transformation.decode._tag === "Transform") {
          const transform = bindTransform(
            transformation.decode.transform,
            `${propertyPath}.encoding[0].transformation.decode.transform`
          )
          decoded = `${transform}(v${index})`
        }
        const predicate = inlineTypePredicate(type, `x${index}`, propertyPath)!
        let run = `const x${index}=${decoded};` +
          `if(x${index}!==R.missing&&(${predicate})){out[${key}]=x${index}}` +
          `else{t=invalid(${state},${index},h${index},v${index},x${index},o);if(t)return t}`
        if (sourceChecks) {
          usesInlineSourceFailure = true
          run = `${checkSource}if(c${index}===void 0){${run}}` +
            `else{t=invalidSource(${state},${index},h${index},v${index},c${index},o);if(t)return t}`
        }
        statements.push(
          `const h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`,
          `if(v${index}!==R.missing&&(${source})){${run}}` +
            `else{t=fallbackProperty(${state},${index},h${index},v${index},o);if(t)return t}`
        )
        return
      }
      const fast: Array<string> = [`let x${index}=v${index};r=void 0;l${index}:{`]
      if (sourceChecks) {
        fast.push(
          `${checkSource}if(c${index}!==void 0){r=R.invalidEncodingChecks(${descriptor}.type,v${index},c${index},o);break l${index}}`
        )
      }
      for (let linkIndex = links.length - 1; linkIndex >= 0; linkIndex--) {
        const transformation = links[linkIndex].transformation
        if (transformation._tag === "Transformation" && transformation.decode._tag === "Transform") {
          const transform = bindTransform(
            transformation.decode.transform,
            `${propertyPath}.encoding[${linkIndex}].transformation.decode.transform`
          )
          fast.push(`x${index}=${transform}(x${index})`)
        }
        const targetPath = linkIndex === 0
          ? propertyPath
          : `${propertyPath}.encoding[${linkIndex - 1}].to`
        const target = linkIndex === 0 ? type : links[linkIndex - 1].to
        const predicate = inlineTypePredicate(target, `x${index}`, targetPath)!
        fast.push(
          `if(x${index}===R.missing){r=R.missingExit;break l${index}}else if(!(${predicate})){r=R.invalidEncoding(${descriptor}.type,${linkIndex},v${index},x${index},o);break l${index}}`
        )
      }
      fast.push(
        `};if(r!==void 0){${handleInline}}else{${assignProperty("out", key, `x${index}`, property.name)}}`
      )
      const run = `if(v${index}!==R.missing&&(${source})){${
        fast.join(";")
      }}else{r=${descriptor}.parser(v${index},o);${handleInline}}`
      statements.push(
        lazyProperties
          ? `const h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`
          : `const p${index}=properties[${index}],h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`,
        run
      )
      return
    }
    statements.push(
      `const p${index}=properties[${index}],h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`,
      `r=p${index}.parser(v${index},o)`,
      handle
    )
  })
  statements.push("return R.succeed(out)")
  if (usesInlinePropertyHandler) {
    initializers.unshift(inlinePropertyHandler)
  }
  if (usesFallbackProperty) {
    initializers.push(
      `const fallbackProperty=(state,index,present,input,o)=>{const property=${
        lazyProperties ? "p(index)" : "getProperties()[index]"
      };return handle(state,index,property,present,input,property.parser(input,o))}`
    )
  }
  if (usesInlinePropertyFailure) {
    initializers.push(
      "const invalid=(state,index,present,input,output,o)=>{const property=p(index);return handle(state,index,property,present,input,output===R.missing?R.missingExit:R.invalidEncoding(property.type,0,input,output,o))}"
    )
  }
  if (usesInlineSourceFailure) {
    initializers.push(
      "const invalidSource=(state,index,present,input,issues,o)=>{const property=p(index);return handle(state,index,property,present,input,R.invalidEncodingChecks(property.type,input,issues,o))}"
    )
  }
  return `function({ast,getProperties,fallback,resume,step}){${initializers.join(";")};const self=(function(i,o){try{${
    statements.join(";")
  }}catch(e){return R.die(e)}});return self}`
}

const isInlineArray = (ast: SchemaAST.AST): ast is SchemaAST.Arrays =>
  ast._tag === "Arrays" && ast.elements.length === 0 && ast.rest.length === 1 && ast.checks === undefined &&
  ast.encoding === undefined && getEncodingChecks(ast) === undefined
