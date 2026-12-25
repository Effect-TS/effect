/**
 * The lexer module converts raw command-line arguments into the token stream
 * consumed by the unstable CLI parser. It recognizes long options
 * (`--name` / `--name=value`), short options (`-x`), clustered short options
 * (`-abc`), option values supplied with `=`, and positional values.
 *
 * The `--` delimiter is handled before tokenization: everything after it is
 * returned as trailing operands so values that look like options are preserved
 * exactly. A lone `-` is also preserved as a value instead of being interpreted
 * as an option, as are negative numbers such as `-3` or `-3.70` and text with
 * whitespace before any `=`, such as `- item`.
 *
 * A cluster stays a single token because only the parser knows which flags are
 * defined, and therefore whether `-abc` is a cluster or a mistyped option.
 */
/**
 * A lexed argument. For options, `raw` is the option as typed, without any
 * inline value.
 *
 * @internal
 */
export type Token =
  | { _tag: "LongOption"; name: string; raw: string; value?: string }
  | ShortOption
  | { _tag: "Value"; value: string }

/**
 * A short option, or a cluster when `flag` has more than one character.
 *
 * @internal
 */
export type ShortOption = { _tag: "ShortOption"; flag: string; raw: string; value?: string }

/**
 * @internal
 */
export interface LexResult {
  readonly tokens: ReadonlyArray<Token>
  readonly trailingOperands: ReadonlyArray<string>
}

/**
 * @internal
 */
export function lex(argv: ReadonlyArray<string>): LexResult {
  const endIndex = argv.indexOf("--")

  if (endIndex === -1) {
    // No -- delimiter, lex everything normally
    return {
      tokens: lexTokens(argv),
      trailingOperands: []
    }
  }

  // Split at -- delimiter
  return {
    tokens: lexTokens(argv.slice(0, endIndex)),
    trailingOperands: argv.slice(endIndex + 1)
  }
}

/**
 * Formats a token as an argument.
 *
 * @internal
 */
export const formatToken = (token: Token): string => {
  if (token._tag === "Value") return token.value
  // Numeric aliases need long-option syntax to avoid becoming negative numbers.
  const flag = token._tag === "ShortOption" && negativeNumberRegex.test(token.raw)
    ? `--${token.flag}`
    : token.raw
  return token.value === undefined ? flag : `${flag}=${token.value}`
}

const negativeNumberRegex = /^-(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

const lexTokens = (args: ReadonlyArray<string>): ReadonlyArray<Token> => args.map(lexToken)

const lexToken = (arg: string): Token => {
  const isLong = arg.startsWith("--")
  const equalIndex = arg.indexOf("=")
  const raw = equalIndex === -1 ? arg : arg.slice(0, equalIndex)
  const name = raw.slice(isLong ? 2 : 1)

  // Option names never contain whitespace, so text such as "- item" is a value.
  if (!arg.startsWith("-") || name === "" || /\s/.test(name) || negativeNumberRegex.test(arg)) {
    return { _tag: "Value", value: arg }
  }

  const inline = equalIndex === -1 ? undefined : { value: arg.slice(equalIndex + 1) }
  return isLong
    ? { _tag: "LongOption", name, raw, ...inline }
    : { _tag: "ShortOption", flag: name, raw, ...inline }
}

/**
 * Splits a short option cluster into one token per flag, giving any inline
 * value to the last flag. Returns `undefined` when the token is not a cluster.
 *
 * @internal
 */
export const splitCluster = (token: Token): Array<ShortOption> | undefined => {
  if (token._tag !== "ShortOption" || token.flag.length === 1) return undefined
  // Split by code point, so a single astral character is not a cluster.
  const flags = Array.from(token.flag)
  if (flags.length === 1) return undefined
  return flags.map((flag, i) => ({
    _tag: "ShortOption",
    flag,
    raw: `-${flag}`,
    ...(i === flags.length - 1 && token.value !== undefined && { value: token.value })
  }))
}
