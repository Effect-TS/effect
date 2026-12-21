import * as Predicate from "../../Predicate.ts"
import type { CompiledDecoder } from "../../schema/SchemaCompiler.ts"
import type { runtime } from "../../schema/SchemaCompiler/runtime.ts"
import * as SchemaAST from "../../SchemaAST.ts"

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
  readonly constants: Map<unknown, string>
  readonly regexConstants: Map<string, RegExp>
  next: number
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
  const cached = emitter.constants.get(value)
  if (cached !== undefined) return cached
  const name = `C[${emitter.bindings.length}]`
  emitter.bindings.push({ value, reference })
  emitter.constants.set(value, name)
  return name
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

const literalReferences = (ast: SchemaAST.AST, path: string): Map<unknown, string> | undefined => {
  switch (ast._tag) {
    case "Null":
      return new Map([[null, "null"]])
    case "Undefined":
      return new Map([[undefined, "void 0"]])
    case "Literal":
      return new Map([[ast.literal, `${path}.literal`]])
    case "UniqueSymbol":
      return new Map([[ast.symbol, `${path}.symbol`]])
    case "Enum": {
      const references = new Map<unknown, string>()
      ast.enums.forEach((entry, index) => {
        if (!references.has(entry[1])) references.set(entry[1], `${path}.enums[${index}][1]`)
      })
      return references
    }
    default:
      return undefined
  }
}

const emitLiterals = (
  references: ReadonlyMap<unknown, string>,
  input: string,
  emitter: Emitter,
  useComparisons = true
): string => {
  if (useComparisons && !references.has(NaN) && references.size > 0 && references.size <= 4) {
    return [...references].map(([value, reference]) =>
      `${input}===${value === null ? "null" : value === undefined ? "void 0" : constant(emitter, value, reference)}`
    ).join("||")
  }
  const values = constant(emitter, new Set(references.keys()), `new Set([${[...references.values()].join(",")}])`)
  return `${values}.has(${input})`
}

type InlineCheck = (input: string, emitter: Emitter) => string

const getInlineCheck = (check: SchemaAST.Check<any>, astTag: SchemaAST.AST["_tag"]): InlineCheck | undefined => {
  if (check._tag === "FilterGroup") return getInlineChecks(check.checks, astTag)
  const representation = check.annotations?.representation
  if (representation === undefined || (representation.schemas?.length ?? 0) !== 0) return undefined
  const { id, payload } = representation
  const number = astTag === "Number"
  const length = astTag === "String" || astTag === "Arrays"
  // Built-in identities declare the filter's behavior, just as they do for
  // schema source generation. Defer emission until every check is supported.
  switch (id) {
    case "effect/schema/isFinite":
      return number && payload === null ? (input) => `Number.isFinite(${input})` : undefined
    case "effect/schema/isInt":
      return number && payload === null ? (input) => `Number.isSafeInteger(${input})` : undefined
    case "effect/schema/isGreaterThan":
      return number && Predicate.isObject(payload) && Predicate.isNumber(payload.exclusiveMinimum) &&
          Number.isFinite(payload.exclusiveMinimum)
        ? (input) => `(${input}>${payload.exclusiveMinimum})`
        : undefined
    case "effect/schema/isGreaterThanOrEqualTo":
      return number && Predicate.isObject(payload) && Predicate.isNumber(payload.minimum) &&
          Number.isFinite(payload.minimum)
        ? (input) => `(${input}>=${payload.minimum})`
        : undefined
    case "effect/schema/isLessThan":
      // Order.Number places NaN below finite numbers; negate the opposite comparison to preserve that order.
      return number && Predicate.isObject(payload) && Predicate.isNumber(payload.exclusiveMaximum) &&
          Number.isFinite(payload.exclusiveMaximum)
        ? (input) => `!(${input}>=${payload.exclusiveMaximum})`
        : undefined
    case "effect/schema/isLessThanOrEqualTo":
      return number && Predicate.isObject(payload) && Predicate.isNumber(payload.maximum) &&
          Number.isFinite(payload.maximum)
        ? (input) => `!(${input}>${payload.maximum})`
        : undefined
    case "effect/schema/isPattern": {
      if (
        astTag !== "String" || !Predicate.isObject(payload) || !Predicate.isString(payload.source) ||
        !Predicate.isString(payload.flags)
      ) return undefined
      const { source, flags } = payload
      try {
        const pattern = new RegExp(source, flags)
        if (pattern.source !== source || pattern.flags !== flags) return undefined
      } catch {
        return undefined
      }
      return (input, emitter) => {
        const rx = regexConstant(emitter, source, flags)
        return flags.includes("g") || flags.includes("y")
          ? `(${rx}.lastIndex=0,${rx}.test(${input}))`
          : `${rx}.test(${input})`
      }
    }
    case "effect/schema/isStartingWith":
      return astTag === "String" && Predicate.isObject(payload) && Predicate.isString(payload.startsWith)
        ? (input) => `${input}.startsWith(${JSON.stringify(payload.startsWith)})`
        : undefined
    case "effect/schema/isMinLength":
      return length && Predicate.isObject(payload) && Predicate.isNumber(payload.minLength) &&
          Number.isInteger(payload.minLength) && payload.minLength >= 0
        ? (input) => `(${input}.length>=${payload.minLength})`
        : undefined
    case "effect/schema/isMaxLength":
      return length && Predicate.isObject(payload) && Predicate.isNumber(payload.maxLength) &&
          Number.isInteger(payload.maxLength) && payload.maxLength >= 0
        ? (input) => `(${input}.length<=${payload.maxLength})`
        : undefined
    case "effect/schema/isBetweenLength":
      return length && Predicate.isObject(payload) && Predicate.isNumber(payload.minimum) &&
          Number.isInteger(payload.minimum) && payload.minimum >= 0 && Predicate.isNumber(payload.maximum) &&
          Number.isInteger(payload.maximum) && payload.maximum >= 0
        ? (input) => `(${input}.length>=${payload.minimum}&&${input}.length<=${payload.maximum})`
        : undefined
    default:
      return undefined
  }
}

const getInlineChecks = (checks: SchemaAST.Checks, astTag: SchemaAST.AST["_tag"]): InlineCheck | undefined => {
  const emitters = checks.map((check) => getInlineCheck(check, astTag))
  return emitters.every((emit) => emit !== undefined)
    ? (input, emitter) => emitters.map((emit) => emit(input, emitter)).join("&&")
    : undefined
}

const regexConstant = (emitter: Emitter, source: string, flags: string): string => {
  const cacheKey = `${flags}\0${source}`
  let cached = emitter.regexConstants.get(cacheKey)
  if (cached === undefined) {
    cached = new RegExp(source, flags)
    emitter.regexConstants.set(cacheKey, cached)
  }
  return constant(emitter, cached, `new RegExp(${JSON.stringify(source)},${JSON.stringify(flags)})`)
}

const emitInlineChecks = (
  checks: SchemaAST.Checks,
  input: string,
  emitter: Emitter,
  astTag: SchemaAST.AST["_tag"]
): string | undefined => getInlineChecks(checks, astTag)?.(input, emitter)

const flattenUnionMembers = (
  ast: SchemaAST.Union,
  path: string,
  out: Array<{ readonly ast: SchemaAST.AST; readonly path: string }> = []
): ReadonlyArray<{ readonly ast: SchemaAST.AST; readonly path: string }> => {
  for (let i = 0; i < ast.types.length; i++) {
    const member = ast.types[i]
    const memberPath = `${path}.types[${i}]`
    if (
      ast.options?.mode !== "oneOf" &&
      member._tag === "Union" &&
      member.options?.mode !== "oneOf" &&
      member.checks === undefined &&
      getEncodingChecks(member) === undefined &&
      member.encoding === undefined
    ) {
      flattenUnionMembers(member, memberPath, out)
    } else {
      out.push({ ast: member, path: memberPath })
    }
  }
  return out
}

const canInlineUnionMember = (ast: SchemaAST.AST, operation: Operation): boolean => {
  if (ast.encoding !== undefined || getEncodingChecks(ast) !== undefined) return false
  return ast._tag === "Enum" ||
    (ast._tag === "Void"
      ? operation === "is" && ast.checks === undefined
      : inlineTypePredicate(ast, "i", "ast") !== undefined)
}

const emitInlineUnionMember = (
  ast: SchemaAST.AST,
  input: string,
  emitter: Emitter,
  path: string,
  operation: Operation
): string => {
  let base: string
  switch (ast._tag) {
    case "Void":
      base = "true"
      break
    case "Literal":
      base = `${input}===${
        typeof ast.literal === "string" && ast.literal.length <= 64
          ? JSON.stringify(ast.literal)
          : constant(emitter, ast.literal, `${path}.literal`)
      }`
      break
    case "UniqueSymbol":
      base = `${input}===${constant(emitter, ast.symbol, `${path}.symbol`)}`
      break
    case "Enum": {
      base = `(${emitLiterals(literalReferences(ast, path)!, input, emitter, operation === "is")})`
      break
    }
    default:
      base = inlineTypePredicate(ast, input, path)!
  }
  if (ast.checks === undefined) return base
  const checks = emitInlineChecks(ast.checks, input, emitter, ast._tag)
  return checks === undefined
    ? `(${base}&&!K(${constant(emitter, ast, path)},${input},0,o))`
    : `(${base}&&((o!==D&&o.disableChecks)||(${checks})))`
}

// Keep tag selection local to the union that owns it. Flattening a nested
// choice here could read a discriminator before an earlier alternative wins.
const isObjectChoice = (ast: SchemaAST.AST): boolean =>
  ast._tag === "Objects"
    ? ast.propertySignatures.length > 0
    : ast._tag === "Union" && ast.types.length > 0 && ast.types.every(isObjectChoice)

const objectChoice = (ast: SchemaAST.Union, input: string, emitter: Emitter, lines: Array<string>) => {
  if (
    ast.options?.mode === "oneOf" || !ast.types.length || ast.types.length > 6 ||
    !ast.types.every(isObjectChoice)
  ) return
  const tags = ast.types.map(SchemaAST.collectSentinels)
  const key = tags[0][0]?.key
  if (key === undefined) {
    if (!tags.every((s) => !s.length)) return
    const isObject = variable(emitter)
    lines.push(`const ${isObject}=typeof ${input}==="object"&&${input}!==null&&!Array.isArray(${input})`)
    return ast.types.map(() => isObject)
  }
  if (
    typeof key !== "string" || SchemaAST.requiresOwnProperty(key) ||
    !tags.every((s) =>
      s.length === 1 && s[0].key === key && typeof s[0].literal === "string" && s[0].literal.length <= 64
    )
  ) return
  const tag = variable(emitter)
  const k = JSON.stringify(key)
  // Match getCandidateIndex, including the order of the property traps on a proxy.
  const present = `Object.prototype.hasOwnProperty.call(${input},${k})||${k} in ${input}`
  lines.push(
    `const ${tag}=((typeof ${input}==="object"&&${input}!==null)||typeof ${input}==="function")&&(${present})?${input}[${k}]:R.missing`
  )
  // Inline only the tags used for routing. Ordinary literals remain bindings so
  // AOT can share a factory across schemas with different literal values.
  return tags.map(([s]) => {
    const literal = JSON.stringify(s.literal)
    emitter.constants.set(s.literal, literal)
    return `${tag}===${literal}`
  })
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
    statements.push(`if(K(${constant(emitter, ast, path)},${input},1,o))return ${invalid}`)
  }
  if (ast.checks === undefined) return operation === "decode" ? output : "true"
  const checked = variable(emitter)
  const inlineChecks = emitInlineChecks(ast.checks, checked, emitter, ast._tag)
  statements.push(
    `const ${checked}=${output}`,
    inlineChecks !== undefined
      ? `if((o===D||!o.disableChecks)&&!(${inlineChecks}))return ${invalid}`
      : `if(K(${constant(emitter, ast, path)},${checked},0,o))return ${invalid}`
  )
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
    : constant(
      emitter,
      new Set(getExpectedKeys(ast)),
      `new Set(${runtimeReference("getExpectedKeys")}(${path}))`
    )
  for (let signatureIndex = 0; signatureIndex < ast.indexSignatures.length; signatureIndex++) {
    const signature = ast.indexSignatures[signatureIndex]
    const signaturePath = `${path}.indexSignatures[${signatureIndex}]`
    const parameter = signature.parameter
    if (
      output === undefined &&
      parameter._tag === "String" &&
      parameter.checks === undefined &&
      parameter.encoding === undefined &&
      (signature.type._tag === "Unknown" || signature.type._tag === "Any") &&
      signature.type.checks === undefined &&
      getEncodingChecks(signature.type) === undefined &&
      signature.type.encoding === undefined
    ) {
      continue
    }
    const keys = variable(emitter)
    const index = variable(emitter)
    const key = variable(emitter)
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
          : `if(!${fixedKeys}.has(${key})&&!${fixedKeys}.has(${decodedKey})){${assign}}`
      )
    }
    statements.push(`for(let ${index}=0;${index}<${keys}.length;${index}++){${loop.join(";")}}`)
  }
}

// Write the leading fields together, then add optional keys in declaration order.
// Detailed decoders must also distinguish a missing key from an invalid value.
const emitFields = (
  ast: SchemaAST.Objects,
  input: string,
  output: string | undefined,
  statements: Array<string>,
  emitter: Emitter,
  path: string,
  operation: Operation,
  detailed?: {
    readonly missing: (key: string, index: number) => string
    readonly visit: (
      type: SchemaAST.AST,
      input: string,
      path: string,
      key: string,
      lines: Array<string>
    ) => string | undefined
  }
): boolean => {
  let prefix: Array<string> | undefined = output === undefined ? undefined : []
  for (let i = 0; i < ast.propertySignatures.length; i++) {
    const { name, type } = ast.propertySignatures[i]
    const optional = isOptional(type)
    if (detailed && (typeof name !== "string" || name === "__proto__" || optional && type.encoding)) return false
    if (prefix && optional) {
      statements.push(`const ${output}={${prefix.join(",")}}`)
      prefix = undefined
    }
    const p = `${path}.propertySignatures[${i}]`
    const key = propertyKey(emitter, name, p + ".name")
    const v = variable(emitter)
    const code = [`const ${v}=${input}[${key}]`]
    if (detailed && optional) code.push(`if(${v}!==R.missing){`)
    const value = detailed
      ? detailed.visit(type, v, p + ".type", key, code)
      : emit(type, v, code, emitter, operation, p + ".type")
    if (value === undefined) return false
    if (prefix) {
      const field = typeof name === "string" && name !== "__proto__" ? key : `[${key}]`
      prefix.push(`${field}:${value}`)
    } else if (output !== undefined) code.push(assignProperty(output, key, value, name))
    if (detailed && optional) code.push("}")
    const present = propertyPresence(input, key, name)
    if (optional) statements.push(`if(${present}){${code.join(";")}}`)
    else {
      if (detailed || propertyNeedsPresenceCheck(name, type)) {
        statements.push(
          `if(!(${present}))${detailed ? detailed.missing(key, i) : "return " + failureExpression(operation)}`
        )
      }
      statements.push(code.join(";"))
    }
  }
  if (prefix) statements.push(`const ${output}={${prefix.join(",")}}`)
  return true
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
      // Small enum comparisons help guards; retain Set lookups when decoding objects.
      const predicate = emitLiterals(literalReferences(ast, path)!, input, emitter, operation === "is")
      statements.push(`if(!(${predicate}))return ${invalid}`)
      return input
    }
    case "UniqueSymbol": {
      const value = constant(emitter, ast.symbol, `${path}.symbol`)
      statements.push(`if(${input}!==${value})return ${invalid}`)
      return input
    }
    case "Literal": {
      const value = constant(emitter, ast.literal, `${path}.literal`)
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
      statements.push(`if(${length}<${minimumElementLength + tailLength})return ${invalid}`)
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
      const index = variable(emitter)
      const restStatements: Array<string> = []
      const value = variable(emitter)
      restStatements.push(`const ${value}=${input}[${index}]`)
      const decoded = emit(ast.rest[0], value, restStatements, emitter, operation, `${path}.rest[0]`)
      if (output !== undefined) restStatements.push(`${output}[${index}]=${decoded}`)
      statements.push(
        `for(let ${index}=${elementLength};${index}<${length}-${tailLength};${index}++){${restStatements.join(";")}}`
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
      const object = constant(emitter, ast, path)
      const strict = `o!==D&&o.onExcessProperty==="error"`
      const indexKeys = ast.indexSignatures.length > 0 ? variable(emitter) : undefined
      if (indexKeys !== undefined) {
        statements.push(
          `const ${indexKeys}=${strict}?${object}.indexSignatures.map(p=>G(${input},p.parameter,o)):void 0`
        )
      }
      statements.push(
        `if(${indexKeys ?? strict}&&E(${object},${input},${indexKeys ?? "void 0"}))return ${invalid}`
      )
      const output = needsValue ? variable(emitter) : undefined
      emitFields(ast, input, output, statements, emitter, path, operation)
      if (indexKeys !== undefined) emitIndexes(ast, input, output, statements, emitter, operation, path, indexKeys)
      return output ?? input
    }
    case "Union": {
      const members = flattenUnionMembers(ast, path)
      const literals = members.map(({ ast, path }) =>
        ast.checks === undefined && getEncodingChecks(ast) === undefined && ast.encoding === undefined
          ? literalReferences(ast, path)
          : undefined
      )
      if (literals.every((values) => values !== undefined)) {
        const references = new Map<unknown, string>()
        for (const values of literals) {
          for (const [value, reference] of values) {
            if (!references.has(value)) references.set(value, reference)
          }
        }
        if (ast.options?.mode === "oneOf") {
          const counts = new Map<unknown, number>()
          for (const values of literals) {
            for (const value of values.keys()) {
              counts.set(value, (counts.get(value) ?? 0) + 1)
            }
          }
          const entries = [...counts].map(([value, count]) => `[${references.get(value)},${count}]`)
          const lookup = constant(emitter, counts, `new Map([${entries.join(",")}])`)
          statements.push(`if(${lookup}.get(${input})!==1)return ${invalid}`)
        } else {
          statements.push(`if(!(${emitLiterals(references, input, emitter)}))return ${invalid}`)
        }
        return input
      }
      if (ast.options?.mode !== "oneOf" && members.every((entry) => canInlineUnionMember(entry.ast, operation))) {
        const checks = members.map((entry) => emitInlineUnionMember(entry.ast, input, emitter, entry.path, operation))
        statements.push(`if(!(${checks.join("||")}))return ${invalid}`)
        return input
      }
      const choice = objectChoice(ast, input, emitter, statements)
      if (choice) {
        const output = variable(emitter)
        statements.push(`let ${output}=${invalid}`)
        ast.types.forEach((type, i) => {
          const decoder = emitDecoderHelper(type, emitter, operation, `${path}.types[${i}]`)
          statements.push(`if(${output}===${invalid}&&${choice[i]})${output}=${decoder}(${input},o)`)
        })
        statements.push(`if(${output}===${invalid})return ${invalid}`)
        return output
      }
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

const makeEmitter = (): Emitter => ({
  statements: [],
  helpers: [],
  initializers: [],
  decoderHelpers: new Map(),
  unionHelpers: new Map(),
  bindings: [],
  constants: new Map(),
  regexConstants: new Map(),
  next: 0
})

const emitOperation = (ast: SchemaAST.AST, operation: Operation, path = "ast"): GeneratedOperation => {
  const emitter = makeEmitter()
  const output = emit(ast, "i", emitter.statements, emitter, operation, path)
  const bindings = {
    K: "getCheckIssues",
    T: "matchesTemplateLiteral",
    U: "getCandidateIndex",
    G: "getIndexSignatureKeys",
    D: "defaultParseOptions",
    E: "hasExcessProperties"
  } as const
  const source = `"use strict";${runtimeBindings(operation === "decode" ? { I: "invalid", ...bindings } : bindings)}${
    emitter.helpers.join(";")
  };${emitter.initializers.join(";")};return function(i,o){${emitter.statements.join(";")};return ${output}}`
  return { source, bindings: emitter.bindings }
}

/** @internal */
export type DecoderOperation = keyof CompiledDecoder

const renderOperation = (emitted: GeneratedOperation): string =>
  `(function(C,R){${emitted.source}})([${emitted.bindings.map((binding) => binding.reference).join(",")}],R)`

/** @internal */
export function generate(ast: SchemaAST.AST, operation: DecoderOperation, root = true): string | undefined {
  if (operation === "make") {
    if (!shouldCompileMake(ast)) return undefined
    if (ast._tag === "Objects") {
      return `if(ast.propertySignatures.some(p=>resolve(p.type).compiled!==void 0))return;return ${
        renderOperation(emitOperation(ast, "decode"))
      }`
    }
    const element = renderOperation(emitOperation(ast.rest[0], "decode", "ast.rest[0]"))
    return `const e=resolve(ast.rest[0]),m=e.compiled===void 0?${element}:e.make;if(m===void 0)return;` +
      "return function(i,o){if(i===R.missing)return R.missing;if(!Array.isArray(i))return R.invalid;" +
      "const out=new Array(i.length);for(let x=0;x<i.length;x++){const v=m(i[x],o);" +
      "if(v===R.invalid||v===R.missing)return R.invalid;out[x]=v}" +
      "return R.getCheckIssues(ast,out,false,o)?R.invalid:out}"
  }
  if (operation === "is" || operation === "decode") {
    if (!shouldCompileParser(ast)) return undefined
    const emission = getEmission(ast)
    if (emission === "unsupported" || operation === "is" && emission !== "is") return undefined
    return "return " + renderOperation(emitOperation(ast, operation))
  }
  if (operation === "decodeEffect") {
    if (root) {
      const single = generateSinglePass(ast)
      if (single) return single
    }
    const encoding = emitEncoding(ast)
    if (encoding !== undefined) return encoding
  }
  const object = ast._tag === "Objects" && ast.propertySignatures.length > 0 &&
      ast.indexSignatures.length === 0 && ast.propertySignatures.length <= maxGeneratedNodes
    ? emitObject(ast, operation === "decodeEffect" ? ",m" : "")
    : "undefined"
  if (operation === "makeEffect") return `return R.make(ast,resolve,${object})`
  const checkpoint = ast.encoding !== undefined && getEmission(ast, 0, true) !== "unsupported"
    ? `()=>${renderOperation(emitOperation(ast, "decode"))}`
    : "undefined"
  return `return R.decode(ast,resolve,${object},${getEmission(ast) !== "unsupported"},${checkpoint})`
}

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
  const success = ast.checks === undefined ? "R.succeed(value)" : "R.check(ast,value,o)"
  const sourceChecks = link.to.checks === undefined
    ? ""
    : "const issues=R.getCheckIssues(from,i,false,o);" +
      "if(issues!==void 0)return R.invalidEncodingChecks(ast,i,issues,o,m);"
  return `const transform=ast.encoding[0].transformation.decode.transform,from=ast.encoding[0].to;return function(i,o,m){try{
    if(i===R.missing)return R.missingExit;
    if(!(${source}))return R.invalidEncoding(ast,1,i,i,o,m);
    ${sourceChecks}const value=transform(i);
    if(value===R.missing)return R.missingExit;
    if(!(${target}))return R.invalidEncoding(ast,0,i,value,o);
    return ${success}
  }catch(e){return R.die(e)}}`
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

// Single-pass synchronous decoding. The error path receives the failed value and
// its enclosing inputs, so it never needs to repeat a completed conversion.
/** @internal */
export const generateSinglePass = (ast: SchemaAST.AST): string | undefined => {
  if (
    !(ast._tag === "Arrays" ||
      ast._tag === "Objects" && ast.propertySignatures.some((p) => !canInlineEncoding(p.type))) ||
    getEmission(ast) !== "unsupported"
  ) return
  const emitter = makeEmitter()
  // Bound expansion of repeated subtrees. Error paths include the full stack of containers.
  let budget = 256
  let converted = false
  const slots: Array<string> = []
  const visit = (
    lines: Array<string>,
    node: SchemaAST.AST,
    input: string,
    path: string,
    parents: string,
    depth: number,
    owner: string,
    failure: (s: string, empty?: boolean) => string = (s) => `return fail(o,${s})`
  ): string | undefined => {
    if (
      --budget < 0 || depth > 32 || getEncodingChecks(node) || node._tag === "Suspend" || node._tag === "Declaration"
    ) return
    const refAst = constant(emitter, node, path)
    const err = (x: string, reason = "type") => failure(`${refAst},${x},"${reason}"${parents}`)
    const output = variable(emitter)
    let slot = owner
    const capture = (init: boolean) => {
      slot = variable(emitter)
      slots.push(slot)
      lines.push(
        `if(${slot}===void 0){${slot}=${owner === "root" ? "root" : owner + ".child(" + refAst + ")"}${
          init ? ";" + slot + ".init()" : ""
        }}`
      )
    }
    if (node._tag === "Union") {
      capture(false)
      if (!node.types.length || node.checks || node.options?.mode === "oneOf" || getEmission(node) === "unsupported") {
        return
      }
      const size = getFacts(node)!.nodes
      if (size > 64 || size > budget) return
      budget -= size
      const members = flattenUnionMembers(node, path)
      if (
        members.length &&
        members.every((m) =>
          canInlineUnionMember(m.ast, "decode") && !needsPresenceCheck(m.ast) && m.ast._tag !== "Symbol" &&
          m.ast._tag !== "UniqueSymbol" && (!m.ast.checks || getInlineChecks(m.ast.checks, m.ast._tag))
        )
      ) {
        // Resolve each newly successful alternative once. This preserves which
        // child registrations are visible if a later call needs the parser.
        const checks = members.map((m) => {
          const seen = variable(emitter)
          slots.push(seen)
          const guard = emitInlineUnionMember(m.ast, input, emitter, m.path, "decode")
          return `((${guard})&&(${seen}===true||(${slot}.parse(${input},o),${seen}=true)))`
        })
        lines.push(`if(!(${checks.join("||")}))${failure(`${refAst},${input},${slot}.parse(${input},o)${parents}`)}`)
        return input
      }
      const choice = objectChoice(node, input, emitter, lines)
      if (!choice) return
      const union = variable(emitter)
      const errors: Array<string> = []
      lines.push(`let ${output};${union}:{`)
      for (let j = 0; j < node.types.length; j++) {
        const type = node.types[j]
        const ref = `${path}.types[${j}]`
        const name = variable(emitter), label = variable(emitter)
        lines.push(`let ${name};if(${choice[j]}){${label}:{`)
        const decoded = visit(
          lines,
          type,
          input,
          ref,
          "",
          depth + 1,
          slot,
          (args, empty) => `{${name}=${empty ? "null" : `[${args}]`};break ${label}}`
        )
        if (!decoded) return
        lines.push(`${output}=${decoded};break ${union}}}`)
        errors.push(name)
      }
      if (!parents) {
        lines.push(
          `if(${errors.map((n) => n + "===void 0").join("&&")})${failure(`${refAst},${input},[]${parents}`, true)}`
        )
      }
      lines.push(`${failure(`${refAst},${input},[${errors.join(",")}]${parents}`)}}`)
      return output
    }
    if (node._tag === "Arrays") {
      if (node.encoding || node.checks || node.elements.length || node.rest.length !== 1 || isOptional(node.rest[0])) {
        return
      }
      const j = variable(emitter), item = variable(emitter)
      lines.push(`if(!Array.isArray(${input}))${err(input)}`)
      capture(true)
      lines.push(
        `const ${output}=new Array(${input}.length)`,
        `for(let ${j}=0;${j}<${output}.length;${j}++){const ${item}=${input}[${j}]`
      )
      const decoded = visit(
        lines,
        node.rest[0],
        item,
        path + ".rest[0]",
        `,[${refAst},${input},${j}]${parents}`,
        depth + 1,
        slot,
        failure
      )
      if (!decoded) return
      lines.push(`${output}[${j}]=${decoded}}`)
      return output
    }
    if (node._tag === "Objects") {
      if (node.encoding || node.checks || (!node.propertySignatures.length && !node.indexSignatures.length)) return
      lines.push(`if(typeof ${input}!=="object"||${input}===null||Array.isArray(${input}))${err(input)}`)
      capture(true)
      if (
        !emitFields(node, input, output, lines, emitter, path, "decode", {
          missing: (key, index) =>
            failure(
              `${refAst}.propertySignatures[${index}].type,R.missing,"type",[${refAst},${input},${key}]${parents}`
            ),
          visit: (type, arg, p, key, code) =>
            visit(code, type, arg, p, `,[${refAst},${input},${key}]${parents}`, depth + 1, slot, failure)
        })
      ) return
      if (node.indexSignatures.length) {
        const index = node.indexSignatures[0]
        if (
          node.propertySignatures.length || node.indexSignatures.length !== 1 || index.parameter._tag !== "String" ||
          index.parameter.checks || index.parameter.encoding || index.type.encoding
        ) return
        const keys = variable(emitter), k = variable(emitter), key = variable(emitter), arg = variable(emitter)
        lines.push(
          `const ${keys}=Object.keys(${input});for(let ${k}=0;${k}<${keys}.length;${k}++){const ${key}=${keys}[${k}],${arg}=${input}[${key}];if(${arg}===R.missing)continue`
        )
        const decoded = visit(
          lines,
          index.type,
          arg,
          path + ".indexSignatures[0].type",
          `,[${refAst},${input},${key}]${parents}`,
          depth + 1,
          slot,
          failure
        )
        if (!decoded) return
        lines.push(
          `if(${key}==="__proto__")Object.defineProperty(${output},${key},{value:${decoded},writable:true,enumerable:true,configurable:true});else ${output}[${key}]=${decoded}}`
        )
      }
      return output
    }
    const test = (a: SchemaAST.AST, x: string, p: string, encoded = false) => {
      const base = a._tag === "Literal"
        ? `${x}===${constant(emitter, a.literal, p + ".literal")}`
        : inlineTypePredicate(a, x, p)
      if (!base || needsPresenceCheck(a) || a._tag === "Symbol" || a._tag === "UniqueSymbol" || getEncodingChecks(a)) {
        return false
      }
      lines.push(`if(!(${base}))${err(x, encoded ? "source" : "type")}`)
      if (a.checks) {
        const checked = emitInlineChecks(a.checks, x, emitter, a._tag)
        if (!checked) return false
        lines.push(`if(!(${checked}))${err(x, encoded ? "sourceCheck" : "check")}`)
      }
      return true
    }
    if (!node.encoding) return test(node, input, path) ? input : undefined
    const link = node.encoding[0]
    if (
      node.encoding.length !== 1 || link.to.encoding || link.transformation._tag !== "Transformation" ||
      link.transformation.decode._tag !== "Transform" || !test(link.to, input, path + ".encoding[0].to", true)
    ) return
    converted = true
    const transform = constant(
      emitter,
      link.transformation.decode.transform,
      path + ".encoding[0].transformation.decode.transform"
    )
    lines.push(`const ${output}=(0,${transform})(${input})`)
    return test(node, output, path) ? output : undefined
  }
  const out = visit(emitter.statements, ast, "i", "ast", "", 0, "root")
  if (!out || !converted) return
  return `const D=R.defaultParseOptions,C=[${emitter.bindings.map((b) => b.reference).join(",")}];let ${
    slots.join(",")
  };return singlePass(ast,resolve,(root,fail)=>function(i,o,m,d,j){
    try{${emitter.statements.join(";")};return R.succeed(${out},d,j)}catch(e){return R.die(e)}
  })`
}

const emitObject = (ast: SchemaAST.Objects, modeArg: string): string => {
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
  let usesInlinePropertyHandler = false
  let usesInlinePropertyFailure = false
  let usesInlineSourceFailure = false
  const lazyProperties = ast.propertySignatures.every((property) =>
    typeof property.name !== "symbol" && canInlineEncoding(property.type)
  )
  if (lazyProperties) initializers.push("const p=i=>getProperties()[i]")
  const statements = [
    "if(i===R.missing)return R.missingExit",
    "if(o.errors===\"all\"||o.onExcessProperty!==void 0||(o.concurrency!==void 0&&o.concurrency!==1))return fallback(i,o)",
    "if(typeof i!==\"object\"||i===null||Array.isArray(i))return R.invalidType(ast,i,o)",
    lazyProperties ? "const out={}" : "const properties=getProperties(),out={}",
    "const state={ast,input:i,out,options:o,issues:void 0,mode:m}",
    "let r,t,prop,h,v"
  ]
  ast.propertySignatures.forEach((property, index) => {
    const key = typeof property.name === "symbol" ? `properties[${index}].name` : JSON.stringify(String(property.name))
    const present = propertyPresence("i", key, property.name)
    const propertyPath = `ast.propertySignatures[${index}].type`
    if (canInlineEncoding(property.type)) {
      usesInlinePropertyHandler = true
      const descriptor = lazyProperties ? `p(${index})` : `p${index}`
      const handleInline = `t=handle(state,${index},${descriptor},h${index},v${index},r);if(t)return t`
      const links = property.type.encoding
      const sourceAst = links[links.length - 1].to
      const sourcePath = `${propertyPath}.encoding[${links.length - 1}].to`
      const source = inlineTypePredicate(sourceAst, `v${index}`, sourcePath)!
      const sourceChecks = sourceAst.checks !== undefined
      if (sourceChecks) initializers.push(`const s${index}=${sourcePath}`)
      const checkSource = sourceChecks ? `const c${index}=R.getCheckIssues(s${index},v${index},false,o);` : ""
      // Share cold diagnostics without adding a call to the successful path.
      if (lazyProperties && links.length === 1 && property.name !== "__proto__") {
        usesInlinePropertyFailure = true
        const transformation = links[0].transformation
        let decoded = `v${index}`
        if (transformation._tag === "Transformation" && transformation.decode._tag === "Transform") {
          const transform = bindTransform(
            transformation.decode.transform,
            `${propertyPath}.encoding[0].transformation.decode.transform`
          )
          decoded = `${transform}(v${index})`
        }
        const predicate = inlineTypePredicate(property.type, `x${index}`, propertyPath)!
        let run = `const x${index}=${decoded};` +
          `if(x${index}!==R.missing&&(${predicate})){out[${key}]=x${index}}` +
          `else{t=invalid(state,${index},h${index},v${index},x${index},o);if(t)return t}`
        if (sourceChecks) {
          usesInlineSourceFailure = true
          run = `${checkSource}if(c${index}===void 0){${run}}` +
            `else{t=invalidSource(state,${index},h${index},v${index},c${index},o);if(t)return t}`
        }
        statements.push(
          `const h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`,
          `if(v${index}!==R.missing&&(${source})){${run}}` +
            `else{t=fallbackProperty(state,${index},h${index},v${index},o);if(t)return t}`
        )
        return
      }
      const fast: Array<string> = [`let x${index}=v${index};r=void 0;l${index}:{`]
      if (sourceChecks) {
        fast.push(
          `${checkSource}if(c${index}!==void 0){r=R.invalidEncodingChecks(${descriptor}.type,v${index},c${index},o,m);break l${index}}`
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
        const target = linkIndex === 0 ? property.type : links[linkIndex - 1].to
        const predicate = inlineTypePredicate(target, `x${index}`, targetPath)!
        fast.push(
          `if(x${index}===R.missing){r=R.missingExit;break l${index}}else if(!(${predicate})){r=R.invalidEncoding(${descriptor}.type,${linkIndex},v${index},x${index},o,m);break l${index}}`
        )
      }
      fast.push(
        `};if(r!==void 0){${handleInline}}else{${assignProperty("out", key, `x${index}`, property.name)}}`
      )
      const run = `if(v${index}!==R.missing&&(${source})){${
        fast.join(";")
      }}else{r=${descriptor}.parser(v${index},o,m);${handleInline}}`
      statements.push(
        lazyProperties
          ? `const h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`
          : `const p${index}=properties[${index}],h${index}=${present},v${index}=h${index}?i[${key}]:R.missing`,
        run
      )
    } else {
      // Still run the field parser. Defaults and custom decoders can produce a value for a missing key.
      // A missing optional result needs no deletion unless an earlier field wrote the same key.
      const needsStep = isOptional(property.type) ? ` if(r!==R.missingExit||${key} in out)` : ""
      statements.push(
        `prop=properties[${index}];r=prop.parser((h=${present})?(v=i[${key}]):R.missing,o${modeArg})`,
        `if(!R.effectIsExit(r))return resume(state,${index},r)`,
        `if(R.isSameExit(r)?h:r._tag==="Success"&&(v=r[R.args])!==R.missing){${
          assignProperty("out", key, "v", property.name)
        }}` +
          `else${needsStep}{t=step(state,prop,r);if(t)return t}`
      )
    }
  })
  statements.push("return R.succeed(out,d,j)")
  if (usesInlinePropertyHandler) {
    initializers.unshift(inlinePropertyHandler)
  }
  if (usesInlinePropertyFailure) {
    initializers.push(
      "const invalid=(state,index,present,input,output,o)=>{const property=p(index);return handle(state,index,property,present,input,output===R.missing?R.missingExit:R.invalidEncoding(property.type,0,input,output,o))}",
      "const fallbackProperty=(state,index,present,input,o)=>{const property=p(index);return handle(state,index,property,present,input,property.parser(input,o,state.mode))}"
    )
  }
  if (usesInlineSourceFailure) {
    initializers.push(
      "const invalidSource=(state,index,present,input,issues,o)=>{const property=p(index);return handle(state,index,property,present,input,R.invalidEncodingChecks(property.type,input,issues,o,state.mode))}"
    )
  }
  return `function({ast,getProperties,fallback,resume,step}){${initializers.join(";")};return function(i,o,m,d,j){try{${
    statements.join(";")
  }}catch(e){return R.die(e)}}}`
}
