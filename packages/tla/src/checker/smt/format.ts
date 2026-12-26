import type { Builtin } from "../obligations/expression.ts"

const SPELLED: Record<string, string> = {
  "\\": "backslash_",
  "+": "plussign_",
  "-": "hyphen_",
  "*": "asterisk_",
  "/": "slash_",
  "%": "percentsign_",
  "^": "circumflexaccent_",
  "&": "ampersand_",
  "@": "atsign_",
  "#": "pound_",
  $: "dollarsign_",
  "(": "leftparenthesis_",
  ")": "rightparenthesis_",
  "|": "verticalbar_",
  ".": "period_",
  ":": "colon_",
  "?": "questionmark_",
  "!": "exclamationmark_",
  "<": "lessthansign_",
  ">": "greaterthansign_",
  "=": "equalsign_",
  " ": "space_",
  "[": "leftsquarebracket_",
  "]": "rightsquarebracket_",
  "{": "leftcurlybracket_",
  "}": "rightcurlybracket_",
  ",": "comma_",
  ";": "semicolon_",
  "\"": "quotationmark_",
  "'": "apostrophe_",
  "`": "graveaccent_"
}

const getHexCode = (character: string) => character.charCodeAt(0).toString(16)

// Deviation from tlapm: it leaves the characters it has no word for, such as an apostrophe.
const spell = (character: string) => SPELLED[character] ?? `u${getHexCode(character)}_`

// 0 = special, 1 = safe ASCII word/~, 2 = underscore '_'
const ASCII_CLASS = new Uint8Array(128)
for (let c = 65; c <= 90; c++) ASCII_CLASS[c] = 1
for (let c = 97; c <= 122; c++) ASCII_CLASS[c] = 1
for (let c = 48; c <= 57; c++) ASCII_CLASS[c] = 1
ASCII_CLASS[126] = 1 // '~'
ASCII_CLASS[95] = 2 // '_'

export const formatName = (name: string) => {
  const len = name.length
  let hasUnderscore = false
  for (let i = 0; i < len; i++) {
    const c = name.charCodeAt(i)
    const cls = c < 128 ? ASCII_CLASS[c] : 0
    if (cls === 1) continue
    if (cls === 2) {
      hasUnderscore = true
      continue
    }
    return `smt__${name.replace(/[^\w~]/g, spell).replaceAll("_", "__")}`
  }
  if (!hasUnderscore) return `smt__${name}`
  let out = "smt__"
  let last = 0
  let pos = name.indexOf("_")
  while (pos !== -1) {
    out += `${name.slice(last, pos)}__`
    last = pos + 1
    pos = name.indexOf("_", last)
  }
  return out + name.slice(last)
}

// Deviation from tlapm: a "|" in a string ends the label early, and the script runs what follows.
export const formatLabel = (label: string) =>
  label.includes("|") || label.includes("\\") ? label.replace(/[|\\]/g, spell) : label

export const TLA_PREFIX = formatName("TLA__")

const CODED_PREFIX = `${TLA_PREFIX}!`

const UNSPELLED = new Map(Object.entries(SPELLED).map((entry) => [entry[1], entry[0]]))

const SPELLED_WORDS = new RegExp(`(${[...UNSPELLED.keys()].join("|")})`, "g")

const hasPossibleSpelled = (text: string): boolean => {
  let idx = text.indexOf("_")
  while (idx !== -1) {
    if (idx >= 5) {
      const c1 = text.charCodeAt(idx - 1)
      const c2 = text.charCodeAt(idx - 2)
      if (
        (c1 === 110 && (c2 === 103 || c2 === 101 || c2 === 111)) || // gn, en, on
        (c1 === 104 && c2 === 115) || // sh
        (c1 === 107 && (c2 === 115 || c2 === 114)) || // sk, rk
        (c1 === 116 && c2 === 110) || // nt
        (c1 === 100 && (c2 === 110 || c2 === 111)) || // nd, od
        (c1 === 115 && c2 === 105) || // is
        (c1 === 114 && c2 === 97) || // ar
        (c1 === 101 && c2 === 99) // ce
      ) {
        return true
      }
    }
    idx = text.indexOf("_", idx + 1)
  }
  return false
}

export const KNOWN_TLA_NAMES = new Map<string, string>()

export const getTlaName = (symbol: string) => {
  const known = KNOWN_TLA_NAMES.get(symbol)
  if (known !== undefined) return known
  if (!symbol.startsWith(TLA_PREFIX)) return undefined
  if (symbol.charCodeAt(TLA_PREFIX.length) === 33) {
    return symbol
      .slice(CODED_PREFIX.length)
      .replace(/\.([0-9a-f]+)\./g, (_match, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
  }
  const rest = symbol.slice(TLA_PREFIX.length)
  if (!rest.includes("_")) return rest
  const unescaped = rest.replaceAll("__", "_")
  if (!hasPossibleSpelled(unescaped)) return unescaped
  return unescaped.replace(SPELLED_WORDS, (word) => UNSPELLED.get(word) ?? word)
}

export const tla = (name: string) => {
  const symbol = formatName(`TLA__${name}`)
  return getTlaName(symbol) === name
    ? symbol
    : `${CODED_PREFIX}${name.replace(/[\W_]/g, (character) => `.${getHexCode(character)}.`)}`
}

const registerKnownTla = (name: string) => {
  const sym = tla(name)
  KNOWN_TLA_NAMES.set(sym, name)
  return sym
}

export const MEM = registerKnownTla("Mem")
export const SET_EXT_TRIGGER = registerKnownTla("SetExtTrigger")
export const SUBSET_EQ = registerKnownTla("SubsetEq")
export const CUP = registerKnownTla("Cup")
export const CAP = registerKnownTla("Cap")
export const SET_MINUS = registerKnownTla("SetMinus")
export const SUBSET = registerKnownTla("Subset")
export const UNION = registerKnownTla("Union")
export const TT_IDV = registerKnownTla("Tt_Idv")
export const CAST_BOOL = registerKnownTla("Cast_Bool")
export const BOOL_SET = registerKnownTla("BoolSet")
export const STR_SET = registerKnownTla("StrSet")
export const INT_SET = registerKnownTla("IntSet")
export const NAT_SET = registerKnownTla("NatSet")
export const CAST_INT = registerKnownTla("Cast_Int")
export const PROJ_INT = registerKnownTla("Proj_Int")
export const INT_LTEQ = registerKnownTla("IntLteq")
export const INT_PLUS = registerKnownTla("IntPlus")
export const INT_MINUS = registerKnownTla("IntMinus")
export const INT_RANGE = registerKnownTla("IntRange")
export const FUN_APP = registerKnownTla("FunApp")
export const FUN_DOM = registerKnownTla("FunDom")
export const FUN_ISAFCN = registerKnownTla("FunIsafcn")
export const FUN_SET = registerKnownTla("FunSet")
export const FUN_EXCEPT = registerKnownTla("FunExcept")
export const TRIG_EQ = registerKnownTla("TrigEq_Set$Idv$")
export const IS_SET_OF = registerKnownTla("IsSetOf")
export const SEQ = registerKnownTla("Seq")
export const LEN = registerKnownTla("Len")
export const CAT = registerKnownTla("Cat")
export const APPEND = registerKnownTla("Append")
export const HEAD = registerKnownTla("Head")
export const TAIL = registerKnownTla("Tail")
export const SUB_SEQ = registerKnownTla("SubSeq")
export const TUPLE_0 = registerKnownTla("Tuple_0")
export const TUPLE_SYMS = Array.from({ length: 17 }, (_, n) => n === 0 ? TUPLE_0 : registerKnownTla(`Tuple_${n}`))
export const SET_ENUM_SYMS = Array.from({ length: 17 }, (_, n) => registerKnownTla(`SetEnum_${n}`))
export const PRODUCT_SYMS = Array.from({ length: 17 }, (_, n) => registerKnownTla(`Product_${n}`))
export const STRLIT_PREFIX = `${TLA_PREFIX}StrLit__`
export const isPlainStrLitSymbol = (sym: string): boolean => {
  const len = sym.length
  if (len <= STRLIT_PREFIX.length || !sym.startsWith(STRLIT_PREFIX)) return false
  for (let i = STRLIT_PREFIX.length; i < len; i++) {
    const c = sym.charCodeAt(i)
    if (c >= 128 || ASCII_CLASS[c] !== 1) return false
  }
  return true
}
export const tlaStrLit = (value: string): string => {
  const len = value.length
  for (let i = 0; i < len; i++) {
    const c = value.charCodeAt(i)
    if (c >= 128 || ASCII_CLASS[c] !== 1) return tla(`StrLit_${value}`)
  }
  return STRLIT_PREFIX + value
}
for (
  const extra of [
    "IntTimes",
    "IntExp",
    "IntQuotient",
    "IntRemainder",
    "IntUminus",
    "BSeq",
    "TIntPlus",
    "TIntMinus",
    "TIntTimes",
    "TIntUminus",
    "TIntLteq",
    "TIntLt",
    "TIntGteq",
    "TIntGt",
    "SetEnum_0",
    "SetEnum_1",
    "SetEnum_2",
    "SetEnum_3",
    "Tuple_1",
    "Tuple_2",
    "Tuple_3",
    "IntLit_0",
    "IntLit_1",
    "TIntLit_0",
    "TIntLit_1"
  ]
) {
  registerKnownTla(extra)
}

export const NATIVE_OPERATORS = new Map(
  [
    ["TIntPlus", "+"],
    ["TIntMinus", "-"],
    ["TIntTimes", "*"],
    ["TIntUminus", "-"],
    ["TIntLteq", "<="],
    ["TIntLt", "<"],
    ["TIntGteq", ">="],
    ["TIntGt", ">"]
  ].map((entry) => [tla(entry[0]), entry[1]])
)

export const BUILTIN_SYMBOLS: Partial<Record<Builtin, string>> = {
  Cup: CUP,
  Cap: CAP,
  Setminus: SET_MINUS,
  SUBSET,
  UNION,
  DOMAIN: FUN_DOM,
  Plus: INT_PLUS,
  Minus: INT_MINUS,
  Times: tla("IntTimes"),
  Exp: tla("IntExp"),
  Quotient: tla("IntQuotient"),
  Remainder: tla("IntRemainder"),
  Uminus: tla("IntUminus"),
  Range: INT_RANGE,
  Seq: SEQ,
  Len: LEN,
  BSeq: tla("BSeq"),
  Cat: CAT,
  Append: APPEND,
  Head: HEAD,
  Tail: TAIL,
  SubSeq: SUB_SEQ
}

export const getNames = (prefix: string, count: number) =>
  Array.from({ length: count }, (_value, index) => `${prefix}${index + 1}`)

export const getVariable = (name: string, depth: number, sort = "Idv") =>
  `${name}${sort === "Idv" ? "" : `:${sort}`}#${depth}`

export const getVariableSort = (variable: string) => /:(\w+)#\d+$/.exec(variable)?.[1]

export const getBinders = (variables: Array<string>, sort = "Idv") =>
  variables.map((variable) => `(${variable} ${getVariableSort(variable) ?? sort})`).join(" ")

export const forall = (
  variables: Array<string>,
  body: string,
  patterns: Array<Array<string>> = [],
  sort = "Idv"
) =>
  variables.length === 0
    ? body
    : `(forall (${getBinders(variables, sort)}) ${
      patterns.length === 0
        ? body
        : `(! ${body} ${patterns.map((pattern) => `:pattern (${pattern.join(" ")})`).join(" ")})`
    })`

export const conjoin = (items: Array<string>) =>
  items.length === 0 ? "true" : items.length === 1 ? items[0] : `(and ${items.join(" ")})`

export const disjoin = (items: Array<string>) =>
  items.length === 0 ? "false" : items.length === 1 ? items[0] : `(or ${items.join(" ")})`

export const call = (symbol: string, args: Array<string>) =>
  args.length === 0 ? symbol : `(${symbol} ${args.join(" ")})`

const IDV_ARG_LISTS = ["()", "(Idv)", "(Idv Idv)", "(Idv Idv Idv)", "(Idv Idv Idv Idv)"]

export const declare = (symbol: string, arity: number, sort = "Idv", argSort = "Idv") => {
  if (argSort === "Idv" && arity < IDV_ARG_LISTS.length) {
    return `(declare-fun ${symbol} ${IDV_ARG_LISTS[arity]} ${sort})`
  }
  return `(declare-fun ${symbol} (${Array.from({ length: arity }, () => argSort).join(" ")}) ${sort})`
}

export const getClosing = (text: string, from: number) => {
  let depth = 0
  for (let index = from; index < text.length; index++) {
    if (text[index] === "(") depth++
    if (text[index] === ")") depth--
    if (depth === 0) return index
  }
  return text.length
}

export const replaceTokens = (
  text: string,
  replacements: Map<string, string>,
  onlyPrefix?: string
) => {
  const len = text.length
  if (onlyPrefix !== undefined) {
    let pos = text.indexOf(onlyPrefix)
    if (pos === -1) return text
    const prefixLen = onlyPrefix.length
    let out = ""
    let lastEnd = 0
    while (pos !== -1) {
      if (
        pos === 0 ||
        text.charCodeAt(pos - 1) <= 32 ||
        text.charCodeAt(pos - 1) === 40 ||
        text.charCodeAt(pos - 1) === 41
      ) {
        let end = pos + prefixLen
        while (end < len) {
          const ch = text.charCodeAt(end)
          if (ch <= 32 || ch === 40 || ch === 41) break
          end++
        }
        const tok = text.slice(pos, end)
        const rep = replacements.get(tok)
        if (rep !== undefined && rep !== tok) {
          out += text.slice(lastEnd, pos) + rep
          lastEnd = end
        }
        pos = text.indexOf(onlyPrefix, end)
      } else {
        pos = text.indexOf(onlyPrefix, pos + prefixLen)
      }
    }
    return lastEnd === 0 ? text : out + text.slice(lastEnd)
  }
  let out = ""
  let lastEnd = 0
  let i = 0
  while (i < len) {
    const c = text.charCodeAt(i)
    if (c <= 32 || c === 40 || c === 41) {
      i++
      continue
    }
    const start = i++
    while (i < len) {
      const ch = text.charCodeAt(i)
      if (ch <= 32 || ch === 40 || ch === 41) break
      i++
    }
    const tok = text.slice(start, i)
    const rep = replacements.get(tok)
    if (rep !== undefined && rep !== tok) {
      out += text.slice(lastEnd, start) + rep
      lastEnd = i
    }
  }
  return lastEnd === 0 ? text : out + text.slice(lastEnd)
}

export const replaceToken = (text: string, token: string, replacement: string) =>
  replaceTokens(text, new Map([[token, replacement]]))
