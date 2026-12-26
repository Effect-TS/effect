/**
 * Parses Markdown source into a `Markdown.Document`, with no dependencies.
 *
 * The parser follows CommonMark and adds GFM tables, strikethrough,
 * autolinks and task lists, `::Name` and `:::Name` block islands, and
 * `:Name[label]{key="value"}` inline islands. Strict parsing reports the
 * construct and line for unsupported syntax: raw HTML, footnotes, leaf
 * directive labels, a block island written inside a line, nesting more than
 * 100 levels deep, and URLs that fail `Markdown.isAllowedUrl`. A bare
 * `:name` in prose, such as `10:30`, is text. HTML comments are omitted
 * outside code.
 *
 * Reference links and images, such as `[text][label]`, become ordinary
 * `Link` and `Image` nodes, and their definitions are dropped. A reference
 * without a definition is text. The URLs and titles that references add to a
 * document are limited to 65,536 characters, or to the length of the source if
 * that is longer.
 *
 * Block quotes, list items, container islands, emphasis, strong,
 * strikethrough, links and labelled inline islands share the 100-level
 * nesting limit.
 *
 * `parseMarkdown` and `parseMarkdownWithFrontmatter` return a `Result` that
 * fails with a `ParseError` naming the first problem and its line.
 * `parseMarkdownLenient` recovers unsupported syntax as text and returns
 * diagnostics alongside the document. `parseMarkdownWithPositions` does the
 * same and also returns where each block is in the source.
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
import type * as Schema from "../../Schema.ts"
import { makeTracker, parseDocument, type Tracker } from "./internal/markdown.ts"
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
 * The frontmatter schema: a struct over string fields.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type FrontmatterDefinition = Markdown.IslandDefinition

/**
 * Options for `parseMarkdown`, `parseMarkdownWithFrontmatter`,
 * `parseMarkdownLenient`, `parseMarkdownWithPositions` and the Vite plugin.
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
 * frontmatter block is a problem. Strict parsing fails with the first problem;
 * lenient parsing returns diagnostics and recovers the document.
 *
 * The flat format is not YAML: values are strings, lists, comments and
 * multi-line values are not supported, and a trailing `# comment` is part of
 * the value. To read another format, set `parseFrontmatter`, for example to
 * `Yaml.parse` from `effect/encoding`. It receives the text between the fences
 * after a blank line, so line numbers in its errors match the source. It must
 * succeed with an object of fields, or with `null` or `undefined` for an empty
 * block.
 *
 * **Gotchas**
 *
 * The schema decodes whatever `parseFrontmatter` returns. YAML reads
 * `order: 3` as a number, so use `Schema.Number` instead of
 * `Schema.NumberFromString`, and `title: 2026` fails `Schema.String` unless
 * the value is quoted.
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
  readonly parseFrontmatter?: ((block: string) => Result.Result<unknown, { readonly message: string }>) | undefined
}

/**
 * A parsed document and its decoded frontmatter value, when the source has a
 * frontmatter block and `frontmatter` is set.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Parsed<A = unknown> {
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
export interface LenientParsed<A = unknown> extends Parsed<A> {
  readonly problems: ReadonlyArray<Problem>
}

/**
 * A range of the source, as UTF-16 offsets into the string passed to the
 * parser: `source.slice(start, end)` is the text it covers.
 *
 * @stability experimental
 * @category models
 * @since 4.2.3
 */
export interface Position {
  readonly start: number
  readonly end: number
}

/**
 * A leniently parsed document with the position of each of its blocks and list
 * items, keyed by the node object.
 *
 * @stability experimental
 * @category models
 * @since 4.2.3
 */
export interface ParsedWithPositions<A = unknown> extends LenientParsed<A> {
  readonly positions: ReadonlyMap<Markdown.Block | Markdown.ListItem, Position>
}

const parseLenient = <F extends FrontmatterDefinition | undefined>(
  input: string,
  options: Options<F> | undefined,
  tracker?: Tracker
): LenientParsed<Schema.Schema.Type<F>> => {
  const { document, frontmatter, problems } = parseDocument(input, options, tracker)
  return {
    document,
    frontmatter: frontmatter === undefined ? Option.none() : Option.some(frontmatter.decoded),
    problems
  }
}

/**
 * Parses Markdown source into a document, frontmatter fields and line
 * diagnostics. Unsupported syntax is recovered as text instead of failing
 * with a `ParseError`; invalid option schemas still throw.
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
 * - Raw HTML, invalid inline islands and footnote definitions become literal text.
 * - Footnote references, and reference links and images past the document's
 *   limit, retain their source delimiters as text. Markdown inside their labels
 *   still parses.
 * - A link whose URL fails `Markdown.isAllowedUrl` is replaced by its parsed
 *   label, an image by its alt text, and an autolink by its URL as text. The
 *   diagnostic names the URL.
 * - An invalid block island becomes a paragraph containing its opening line, followed
 *   by its parsed blocks and, if present, a paragraph containing its closing line.
 * - Nesting beyond the shared 100-level limit produces a line diagnostic.
 *   Excess block markers and inline delimiters remain text; an inline island
 *   that exceeds the limit becomes literal text.
 * - Table body rows are padded with empty cells, or cut, to the header's width.
 *   A document can gain up to 65,536 padding cells. The row that would exceed
 *   the limit produces a line diagnostic and ends its table, and its text
 *   continues as a paragraph.
 * - Without a `frontmatter` schema, a frontmatter block is parsed as Markdown
 *   and reported as a problem. With a schema, the block is removed from the
 *   document; valid fields decode through the schema into `frontmatter`, and
 *   invalid fields produce a diagnostic with `frontmatter` set to `None`.
 *
 * The document always decodes with the `Markdown.Document` schema, and raw
 * HTML is always a `Text` node, which `Markdown.view` renders escaped.
 * `problems[0]` is the problem `parseMarkdown` fails with for the same source.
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
 * @see {@link parseMarkdownWithPositions} to also locate each block in the source.
 * @stability experimental
 * @category parsing
 * @since 4.2.0
 */
export const parseMarkdownLenient = <
  F extends FrontmatterDefinition | undefined = undefined
>(
  input: string,
  options?: Options<F>
): LenientParsed<Schema.Schema.Type<F>> => parseLenient(input, options)

/**
 * Parses Markdown source like `parseMarkdownLenient`, and also returns the
 * source position of every block and list item.
 *
 * **When to use**
 *
 * Use to point from a rendered document back to its source, such as edit links,
 * comments anchored to a block, or scroll sync between an editor and a preview.
 *
 * **Details**
 *
 * The document is the same one `parseMarkdownLenient` returns. `positions` has
 * an entry for the blocks and list items at every level, but not for inline
 * nodes, table rows or table cells.
 *
 * - Offsets count from the start of `input`, including a byte order mark and a
 *   frontmatter block.
 * - A position starts at the block's first character, such as a list marker or
 *   an opening fence, after any indentation. Indented code includes its
 *   indentation.
 * - A position ends before trailing whitespace and blank lines.
 * - Inside a quote or list item, the text of a block that spans several lines
 *   includes the `>` markers and indentation of the lines after its first.
 *
 * **Gotchas**
 *
 * `positions` is keyed by object identity, so look nodes up with the ones in
 * the returned `document`. A decoded or copied document has no positions.
 *
 * **Example** (Finding the source of each block)
 *
 * ```ts import.meta.vitest
 * import { MarkdownParser } from "effect/ui/html"
 *
 * const source = "# Notes\n\n- one\n- two\n"
 * const { document, positions } = MarkdownParser.parseMarkdownWithPositions(source)
 *
 * positions.get(document.blocks[1]) // => { start: 9, end: 20 }
 * source.slice(9, 20) // => "- one\n- two"
 * ```
 *
 * @see {@link parseMarkdownLenient} for the same result without positions.
 * @stability experimental
 * @category parsing
 * @since 4.2.3
 */
export const parseMarkdownWithPositions = <
  F extends FrontmatterDefinition | undefined = undefined
>(
  input: string,
  options?: Options<F>
): ParsedWithPositions<Schema.Schema.Type<F>> => {
  const tracker = makeTracker(input)
  return { ...parseLenient(input, options, tracker), positions: tracker.positions }
}

/**
 * Parses Markdown source into a document and its decoded frontmatter value.
 * Fails with a `ParseError` on anything outside the vocabulary, and on
 * frontmatter or islands that fail `options`.
 *
 * **Details**
 *
 * When the source has a frontmatter block and `options.frontmatter` is set,
 * `frontmatter` is `Some` holding the value decoded by that schema; otherwise
 * it is `None`.
 *
 * **Gotchas**
 *
 * Only the source can fail the `Result`. An `islands`, `inlineIslands` or
 * `frontmatter` option that isn't a `Schema` struct throws an `Error`.
 *
 * **Example** (Reading decoded frontmatter)
 *
 * ```ts import.meta.vitest
 * import { Option, Result, Schema } from "effect"
 * import { MarkdownParser } from "effect/ui/html"
 *
 * const Post = Schema.Struct({ title: Schema.String, order: Schema.NumberFromString })
 * const order = (source: string) =>
 *   Result.match(MarkdownParser.parseMarkdownWithFrontmatter(source, { frontmatter: Post }), {
 *     onFailure: (error) => `line ${error.line}`,
 *     onSuccess: ({ frontmatter }) => Option.map(frontmatter, (post) => post.order)
 *   })
 *
 * order("---\ntitle: Hello\norder: 3\n---\n\n# Hello") // => Option.some(3)
 * order("---\ntitle: Hello\nordr: 3\n---\n\n# Hello") // => "line 3"
 * ```
 *
 * **Example** (Reading YAML frontmatter)
 *
 * ```ts import.meta.vitest
 * import { Option, Result, Schema } from "effect"
 * import { Yaml } from "effect/encoding"
 * import { MarkdownParser } from "effect/ui/html"
 *
 * const { frontmatter } = Result.getOrThrow(
 *   MarkdownParser.parseMarkdownWithFrontmatter("---\ntags: [a, b]\norder: 3 # third\n---\n\n# Hello", {
 *     frontmatter: Schema.Struct({ tags: Schema.Array(Schema.String), order: Schema.Number }),
 *     parseFrontmatter: Yaml.parse
 *   })
 * )
 *
 * frontmatter // => Option.some({ tags: ["a", "b"], order: 3 })
 * ```
 *
 * @see {@link parseMarkdownLenient} to recover unsupported syntax and collect diagnostics.
 * @stability experimental
 * @category parsing
 * @since 4.2.0
 */
export const parseMarkdownWithFrontmatter = <
  F extends FrontmatterDefinition | undefined = undefined
>(
  input: string,
  options?: Options<F>
): Result.Result<Parsed<Schema.Schema.Type<F>>, ParseError> => {
  const { document, frontmatter, problems } = parseDocument(input, options)
  return problems.length > 0
    ? Result.fail(new ParseError(problems[0]))
    : Result.succeed({
      document,
      frontmatter: frontmatter === undefined ? Option.none() : Option.some(frontmatter.decoded)
    })
}

/**
 * Parses Markdown source into a document. Fails with a `ParseError` on
 * anything outside the vocabulary, and on frontmatter or islands that fail
 * `options`. A frontmatter block is checked and dropped; use
 * `parseMarkdownWithFrontmatter` to read it.
 *
 * **Details**
 *
 * Use `Result.getOrThrow` for Markdown you author, where a problem is a bug
 * to fix in the source. Lift the result with `Effect.fromResult` to handle
 * the `ParseError` as a typed failure.
 *
 * **Example** (Parsing a post)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { MarkdownParser } from "effect/ui/html"
 *
 * const document = Result.getOrThrow(
 *   MarkdownParser.parseMarkdown("# Hello\n\nSome *prose*.")
 * )
 *
 * document.blocks.map((block) => block._tag) // => ["Heading", "Paragraph"]
 * ```
 *
 * **Example** (Handling Markdown a user wrote)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { MarkdownParser } from "effect/ui/html"
 *
 * const check = (source: string) =>
 *   Result.match(MarkdownParser.parseMarkdown(source), {
 *     onFailure: (error) => `line ${error.line}`,
 *     onSuccess: (document) => `${document.blocks.length} blocks`
 *   })
 *
 * check("# Hello\n\nSome *prose*.") // => "2 blocks"
 * check("# Hello\n\n<br>") // => "line 3"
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
): Result.Result<Markdown.Document, ParseError> => {
  const { document, problems } = parseDocument(source, options)
  return problems.length > 0
    ? Result.fail(new ParseError(problems[0]))
    : Result.succeed(document)
}
