/**
 * Parses Markdown source into a `Markdown.Document`, with no dependencies.
 *
 * The parser follows CommonMark and adds GFM tables, strikethrough,
 * autolinks and task lists, `::Name` and `:::Name` block islands, and
 * `:Name[label]{key="value"}` inline islands. Strict parsing reports the
 * construct and line for unsupported syntax: raw HTML, reference links and
 * images, footnotes, leaf directive labels, a block island written inside
 * a line, nesting more than 100 levels deep, and URLs that fail
 * `Markdown.isAllowedUrl`. A bare `:name` in prose, such as `10:30`, is text.
 * HTML comments are omitted outside code.
 *
 * Block quotes, list items, container islands, emphasis, strong,
 * strikethrough, links and labelled inline islands share the 100-level
 * nesting limit. Strict parsing throws a `ParseError` with the offending line.
 *
 * `parseMarkdownLenient` recovers unsupported syntax as text and returns
 * diagnostics alongside the document.
 *
 * It is a pure function of a string, so it runs in a build, a script, a
 * server or a browser. The Vite plugin in `effect/ui/html/MarkdownVite`
 * runs it for every `.md` import.
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Data from "../../Data.ts"
import * as Option from "../../Option.ts"
import * as Result from "../../Result.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import type * as SchemaIssue from "../../SchemaIssue.ts"
import { parse, splitFrontmatter, unsupported } from "./internal/markdown.ts"
import type * as Markdown from "./Markdown.ts"

/**
 * One construct that strict parsing rejects: its 1-based line, and a message
 * that names the construct and the line.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Problem {
  readonly line: number
  readonly message: string
}

/**
 * Markdown source that is outside the vocabulary or fails the options'
 * schemas. `line` is the 1-based line of the problem, and `message` names
 * the construct and the line.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.0
 */
export class ParseError extends Data.TaggedError("ParseError")<Problem> {}

/**
 * The frontmatter schema: a struct over string fields, including schemas
 * derived from one with `Schema.brand`, `Schema.refine`, `Schema.decodeTo`,
 * or `Schema.Class`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type FrontmatterDefinition =
  | Markdown.IslandDefinition
  | (Schema.ConstraintDecoder<unknown> & {
    readonly Encoded: Readonly<Record<string, string | undefined>>
  })

type FrontmatterType<F extends FrontmatterDefinition | undefined> = [Exclude<F, undefined>] extends [never] ? never
  : Exclude<F, undefined>["Type"]

/**
 * Options for `parseMarkdown`, `parseMarkdownWithFrontmatter`,
 * `parseMarkdownLenient` and the Vite plugin.
 *
 * **Details**
 *
 * `islands` lists the block islands (`::Name` and `:::Name`) and
 * `inlineIslands` the inline ones (`:Name[label]{...}`). With either set,
 * both lists are closed, and a missing one is empty: an island whose name
 * isn't listed for its position, an attribute its schema doesn't declare, or
 * a value its schema rejects is a problem. With neither, any island parses.
 *
 * With `frontmatter`, a leading `---` block of flat `key: value` lines is
 * decoded with the schema and left out of the document. Without it, a
 * frontmatter block is a problem. Strict parsing throws on the first problem;
 * lenient parsing returns diagnostics and recovers the document.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Options<
  F extends FrontmatterDefinition | undefined = FrontmatterDefinition | undefined
> {
  readonly islands?: Markdown.IslandDefinitions | undefined
  readonly inlineIslands?: Markdown.IslandDefinitions | undefined
  readonly frontmatter?: F | undefined
}

/**
 * A parsed document and its decoded frontmatter value, when the source has a
 * frontmatter block and `frontmatter` is set.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Parsed<A = Readonly<Record<string, string>>> {
  readonly document: Markdown.Document
  readonly frontmatter: Option.Option<A>
}

/**
 * A recovered document, any valid decoded frontmatter value, and diagnostics in
 * source order.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface LenientParsed<A = Readonly<Record<string, string>>> extends Parsed<A> {
  readonly problems: ReadonlyArray<Problem>
}

const structFields = (value: unknown): ReadonlyArray<string> | undefined => {
  if (!Schema.isSchema(value)) {
    return undefined
  }
  const encoded = SchemaAST.toEncoded(value.ast)
  if (!SchemaAST.isObjects(encoded) || encoded.indexSignatures.length > 0) {
    return undefined
  }
  return encoded.propertySignatures
    .map((signature) => signature.name)
    .filter((name): name is string => typeof name === "string")
}

const checkIslands = (islands: Markdown.IslandDefinitions | undefined, noun: string) => {
  for (const [name, schema] of Object.entries(islands ?? {})) {
    if (structFields(schema) === undefined) {
      throw new Error(
        `${noun} "${name}" in the Markdown options must map to a Schema struct describing its attributes.`
      )
    }
  }
}

const checkOptions = <F extends FrontmatterDefinition | undefined>(
  options: Options<F>
): Options<F> => {
  checkIslands(options.islands, "Island")
  checkIslands(options.inlineIslands, "Inline island")
  if (options.frontmatter !== undefined && structFields(options.frontmatter) === undefined) {
    throw new Error(
      "The `frontmatter` Markdown option must be a Schema struct describing the frontmatter fields."
    )
  }
  return options
}

const fieldName = (issue: SchemaIssue.Issue): string | undefined => {
  let current: SchemaIssue.Issue = issue
  while (current._tag === "Encoding" || current._tag === "Composite") {
    current = current._tag === "Encoding" ? current.issue : current.issues[0]
  }
  return current._tag === "Pointer" && typeof current.path[0] === "string"
    ? current.path[0]
    : undefined
}

type FieldProblem =
  | {
    readonly _tag: "Unknown"
    readonly name: string
    readonly allowed: ReadonlyArray<string>
  }
  | {
    readonly _tag: "Invalid"
    readonly name: string | undefined
    readonly detail: string
  }

const decodeFields = <S extends FrontmatterDefinition>(
  schema: S,
  values: Readonly<Record<string, string>>
): Result.Result<S["Type"], FieldProblem> => {
  const allowed = structFields(schema) ?? []
  const unknown = Object.keys(values).find((name) => !allowed.includes(name))
  if (unknown !== undefined) {
    return Result.fail({ _tag: "Unknown", name: unknown, allowed })
  }
  const decoded = Schema.decodeUnknownResult(schema)(values)
  return Result.isFailure(decoded)
    ? Result.fail({
      _tag: "Invalid",
      name: fieldName(decoded.failure.issue),
      detail: decoded.failure.message
    })
    : Result.succeed(decoded.success)
}

const allowedText = (allowed: ReadonlyArray<string>, noun: string): string =>
  allowed.length === 0
    ? `It takes no ${noun}.`
    : `Allowed ${noun}: ${allowed.join(", ")}.`

const islandCheck = (
  islands: Markdown.IslandDefinitions,
  inlineIslands: Markdown.IslandDefinitions
) =>
(
  name: string,
  attributes: Readonly<Record<string, string>>,
  line: number,
  inline: boolean
): string | undefined => {
  const definitions = inline ? inlineIslands : islands
  const noun = inline ? "inline island" : "island"
  if (!Object.hasOwn(definitions, name)) {
    const allowed = Object.keys(definitions)
    const hint = inline && Object.hasOwn(islands, name)
      ? ` "${name}" is a block island: write \`::${name}\` on its own line.`
      : ""
    return `Unknown ${noun} "${name}" (line ${line}). ${
      allowed.length === 0 ? `No ${noun}s are declared.` : `Allowed ${noun}s: ${allowed.join(", ")}.`
    }${hint}`
  }
  const result = decodeFields(definitions[name], attributes)
  if (Result.isSuccess(result)) {
    return undefined
  }
  const problem = result.failure
  return problem._tag === "Unknown"
    ? `Unknown attribute "${problem.name}" for ${noun} "${name}" (line ${line}). ${
      allowedText(problem.allowed, "attributes")
    }`
    : `Invalid attributes for ${noun} "${name}" (line ${line}). ${problem.detail}`
}

const frontmatterEntry = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/

const unquote = (value: string): string =>
  value.length >= 2 && (value[0] === "\"" || value[0] === "'") &&
    value.endsWith(value[0])
    ? value.slice(1, -1)
    : value

const parseFrontmatter = <S extends FrontmatterDefinition>(
  lines: ReadonlyArray<string>,
  schema: S
): Result.Result<
  {
    readonly decoded: S["Type"]
    readonly raw: Readonly<Record<string, string>>
  },
  Problem
> => {
  const fields = new Map<string, string>()
  const fieldLines = new Map<string, number>()
  for (const [index, text] of lines.entries()) {
    if (text.trim() === "") {
      continue
    }
    const line = index + 2
    const entry = frontmatterEntry.exec(text)
    if (entry === null) {
      return Result.fail({
        line,
        message:
          `Invalid frontmatter entry (line ${line}). Frontmatter supports flat \`key: value\` pairs of strings only. Nesting, lists, and multi-line values are not supported.`
      })
    }
    if (fields.has(entry[1])) {
      return Result.fail({
        line,
        message: `Duplicate frontmatter field "${entry[1]}" (line ${line}).`
      })
    }
    fields.set(entry[1], unquote(entry[2].trim()))
    fieldLines.set(entry[1], line)
  }
  const values = Object.fromEntries(fields)
  const decoded = decodeFields(schema, values)
  if (Result.isSuccess(decoded)) {
    return Result.succeed({ decoded: decoded.success, raw: values })
  }
  const problem = decoded.failure
  const line = (problem.name === undefined ? undefined : fieldLines.get(problem.name)) ?? 1
  return Result.fail({
    line,
    message: problem._tag === "Unknown"
      ? `Unknown frontmatter field "${problem.name}" (line ${line}). ${allowedText(problem.allowed, "fields")}`
      : `Invalid frontmatter (line ${line}). ${problem.detail}`
  })
}

const parseLenientInternal = <F extends FrontmatterDefinition | undefined>(
  input: string,
  options: Options<F> = {}
): {
  readonly document: Markdown.Document
  readonly frontmatter: Option.Option<FrontmatterType<F>>
  readonly rawFrontmatter: Option.Option<Readonly<Record<string, string>>>
  readonly problems: ReadonlyArray<Problem>
} => {
  const { frontmatter, inlineIslands, islands } = checkOptions(options)
  const source = input.replace(/^\uFEFF/, "")
  const split = splitFrontmatter(source)
  const problems: Array<Problem> = []
  let decodedFrontmatter: Option.Option<FrontmatterType<F>> = Option.none()
  let rawFrontmatter: Option.Option<Readonly<Record<string, string>>> = Option.none()
  let body = source
  if (split !== undefined) {
    if (frontmatter === undefined) {
      problems.push({ line: 1, message: unsupported("yaml", 1) })
    } else {
      body = split.body
      const result = parseFrontmatter(split.lines, frontmatter)
      if (Result.isSuccess(result)) {
        decodedFrontmatter = Option.some(result.success.decoded as FrontmatterType<F>)
        rawFrontmatter = Option.some(result.success.raw)
      } else {
        problems.push(result.failure)
      }
    }
  }
  const parsed = parse(body, {
    island: islands === undefined && inlineIslands === undefined
      ? undefined
      : islandCheck(islands ?? {}, inlineIslands ?? {})
  })
  for (const { line, message } of parsed.problems) {
    problems.push({ line, message })
  }
  return {
    document: parsed.document,
    frontmatter: decodedFrontmatter,
    rawFrontmatter,
    problems
  }
}

/**
 * Parses Markdown source into a document, frontmatter fields and line
 * diagnostics. Unsupported syntax is recovered as text instead of throwing
 * a `ParseError`; invalid option schemas still throw.
 *
 * **When to use**
 *
 * Use when unsupported syntax should not prevent rendering the rest of the
 * document, such as a model's answer parsed repeatedly as it streams.
 *
 * **Details**
 *
 * Recovery preserves surrounding structure. For example, `<br>` becomes
 * text inside its table cell. Recovery depends on the construct:
 *
 * - Raw HTML, invalid inline islands and reference definitions become literal text.
 * - Reference links, reference images, footnote references and links or images
 *   with disallowed URLs retain their source delimiters as text. Markdown
 *   inside their labels still parses. Disallowed autolinks become literal text.
 * - An invalid block island becomes a paragraph containing its opening line, followed
 *   by its parsed blocks and, if present, a paragraph containing its closing line.
 * - Nesting beyond the shared 100-level limit produces a line diagnostic.
 *   Excess block markers and inline delimiters remain text; an inline island
 *   that exceeds the limit becomes literal text.
 * - Without a `frontmatter` schema, a frontmatter block is parsed as Markdown
 *   and reported as a problem. With a schema, the block is removed from the
 *   document; valid fields decode through the schema into `frontmatter`, and
 *   invalid fields produce a diagnostic with `frontmatter` set to `None`.
 *
 * The document always decodes with the `Markdown.Document` schema, and raw
 * HTML is always a `Text` node, which `Markdown.view` renders escaped.
 * `problems[0]` is the problem `parseMarkdown` throws for the same source.
 *
 * **Gotchas**
 *
 * Pass `islands: {}` to recover unregistered islands as text. Without
 * `islands` or `inlineIslands`, any valid `::Name` or `:Name[label]`
 * directive parses as an island, which renders nothing unless a view is
 * registered for it.
 *
 * **Example** (Parsing a streamed answer)
 *
 * ```ts import.meta.vitest
 * import { MarkdownParser } from "effect/ui/html"
 *
 * const { document, problems } = MarkdownParser.parseMarkdownLenient(
 *   "| Step | Note |\n| - | - |\n| 1 | first<br>second |",
 *   { islands: {} }
 * )
 *
 * document.blocks.map((block) => block._tag) // => ["Table"]
 * problems.map((problem) => problem.line) // => [3]
 * ```
 *
 * @see {@link parseMarkdown} for Markdown you author, which fails on the first problem.
 * @stability experimental
 * @category parsing
 * @since 4.2.0
 */
export const parseMarkdownLenient = <
  F extends FrontmatterDefinition | undefined = undefined
>(
  input: string,
  options?: Options<F>
): LenientParsed<FrontmatterType<F>> => {
  const { document, frontmatter, problems } = parseLenientInternal(input, options)
  return { document, frontmatter, problems }
}

/**
 * Parses Markdown source into a document and its decoded frontmatter value.
 * Throws a `ParseError` on anything outside the vocabulary.
 *
 * **Details**
 *
 * When the source has a frontmatter block and `options.frontmatter` is set,
 * `frontmatter` is `Some` holding the value decoded by that schema; otherwise
 * it is `None`.
 *
 * @stability experimental
 * @category parsing
 * @since 4.2.0
 */
export const parseMarkdownWithFrontmatter = <
  F extends FrontmatterDefinition | undefined = undefined
>(
  input: string,
  options?: Options<F>
): Parsed<FrontmatterType<F>> => {
  const { document, frontmatter, problems } = parseLenientInternal(input, options)
  if (problems.length > 0) {
    throw new ParseError(problems[0])
  }
  return { document, frontmatter }
}

/** @internal */
export const parseMarkdownWithRawFrontmatter = (
  input: string,
  options?: Options
): Parsed => {
  const { document, problems, rawFrontmatter } = parseLenientInternal(input, options)
  if (problems.length > 0) {
    throw new ParseError(problems[0])
  }
  return { document, frontmatter: rawFrontmatter }
}

/**
 * Parses Markdown source into a document. Throws a `ParseError` on anything
 * outside the vocabulary, and on frontmatter or islands that fail
 * `options`. A frontmatter block is checked and dropped; use
 * `parseMarkdownWithFrontmatter` to read it.
 *
 * **Example** (Parsing a post)
 *
 * ```ts import.meta.vitest
 * import { MarkdownParser } from "effect/ui/html"
 *
 * const document = MarkdownParser.parseMarkdown("# Hello\n\nSome *prose*.")
 *
 * document.blocks.map((block) => block._tag) // => ["Heading", "Paragraph"]
 * ```
 *
 * @see {@link parseMarkdownLenient} to recover unsupported syntax and collect diagnostics.
 * @stability experimental
 * @category parsing
 * @since 4.2.0
 */
export const parseMarkdown = (
  source: string,
  options?: Options
): Markdown.Document => parseMarkdownWithFrontmatter(source, options).document
