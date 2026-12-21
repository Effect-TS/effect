/**
 * The lexer module converts raw command-line arguments into the token stream
 * consumed by the unstable CLI parser. It recognizes long options
 * (`--name` / `--name=value`), short options (`-x`), clustered short options
 * (`-abc`), option values supplied with `=`, and positional values.
 *
 * The `--` delimiter is handled before tokenization: everything after it is
 * returned as trailing operands so values that look like options are preserved
 * exactly. A lone `-` is also preserved as a value instead of being interpreted
 * as an option, as are negative numbers such as `-3` or `-3.70` and
 * leading-dash strings that cannot form valid option names or short option
 * clusters (for example `"- check PR #123"`, `"-- hello"`, or `"---"`).
 */

/**
 * Metadata linking tokens expanded from a multi-character short option cluster
 * (for example `-abc` or `-vn=3`) back to their source argument.
 *
 * @internal
 */
export interface ShortOptionCluster {
  readonly raw: string
  readonly index: number
  readonly length: number
}

/**
 * @internal
 */
export type Token =
  | { _tag: "LongOption"; name: string; raw: string; value?: string }
  | { _tag: "ShortOption"; flag: string; raw: string; value?: string; cluster?: ShortOptionCluster }
  | { _tag: "Value"; value: string }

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
 * Formats a token as an argument. Short option clusters become one argument
 * per flag.
 *
 * @internal
 */
export const formatToken = (token: Token): string => {
  if (token._tag === "Value") return token.value
  if (token._tag === "LongOption") return token.raw
  // Numeric aliases need long-option syntax to avoid becoming negative numbers.
  const flag = negativeNumberRegex.test(token.raw) ? `--${token.flag}` : token.raw
  return token.value === undefined ? flag : `${flag}=${token.value}`
}

const negativeNumberRegex = /^-(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const whitespaceRegex = /\s/
const shortOptionClusterRegex = /^[\p{L}\p{N}?]+$/u

const isValidLongOptionName = (name: string): boolean =>
  name.length > 0 && !name.startsWith("-") && !whitespaceRegex.test(name)

const lexTokens = (args: ReadonlyArray<string>): ReadonlyArray<Token> => {
  const tokens: Array<Token> = []

  for (const arg of args) {
    if (!arg.startsWith("-") || negativeNumberRegex.test(arg)) {
      tokens.push({ _tag: "Value", value: arg })
    } else if (arg.startsWith("--")) {
      const equalIndex = arg.indexOf("=")
      const name = equalIndex === -1 ? arg.slice(2) : arg.slice(2, equalIndex)
      if (!isValidLongOptionName(name)) {
        tokens.push({ _tag: "Value", value: arg })
      } else if (equalIndex !== -1) {
        tokens.push({ _tag: "LongOption", name, raw: arg, value: arg.slice(equalIndex + 1) })
      } else {
        tokens.push({ _tag: "LongOption", name, raw: arg })
      }
    } else if (arg.length > 1) {
      const flags = arg.slice(1)
      const equalIndex = flags.indexOf("=")
      const flagChars = equalIndex === -1 ? flags : flags.slice(0, equalIndex)
      if (!shortOptionClusterRegex.test(flagChars)) {
        tokens.push({ _tag: "Value", value: arg })
      } else {
        const chars = Array.from(flagChars)
        const inlineValue = equalIndex === -1 ? undefined : flags.slice(equalIndex + 1)
        const isCluster = chars.length > 1
        for (let index = 0; index < chars.length; index++) {
          const ch = chars[index]
          const isLast = index === chars.length - 1
          tokens.push({
            _tag: "ShortOption",
            flag: ch,
            raw: `-${ch}`,
            ...(isLast && inlineValue !== undefined ? { value: inlineValue } : {}),
            ...(isCluster ? { cluster: { raw: arg, index, length: chars.length } } : {})
          })
        }
      }
    } else {
      tokens.push({ _tag: "Value", value: arg })
    }
  }

  return tokens
}
