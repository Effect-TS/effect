/**
 * Markdown documents as data, and the fold that renders them with `h`.
 *
 * A `Document` is the block tree of one Markdown source: CommonMark without
 * raw HTML, plus GFM tables, strikethrough and task lists, and island
 * directives that render your own views. `MarkdownParser.parseMarkdown`
 * builds one, and the Vite plugin in `effect/ui/html/MarkdownVite` compiles
 * `.md` imports into its JSON form at build time, so no parser ships to the
 * browser. `decodeDocument` turns that JSON back into a `Document`, and
 * `view` renders it, with an override for any node and a view for each
 * island.
 *
 * **Example** (Rendering a compiled post)
 *
 * ```ts
 * import { Result } from "effect"
 * import { type Html, Markdown, MarkdownParser } from "effect/ui/html"
 *
 * const post = Result.getOrThrow(
 *   MarkdownParser.parseMarkdown("# Hello\n\nRead the [changelog](/changelog).")
 * )
 *
 * const Post = <Msg>(h: Html.H<Msg>) =>
 *   Markdown.view(h, post, {
 *     views: {
 *       Link: (h, link, content) => h.a.attr("href", link.url).class("underline").children(content)
 *     }
 *   }).class("prose")
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Data from "../../Data.ts"
import * as Effect from "../../Effect.ts"
import * as Option from "../../Option.ts"
import * as Predicate from "../../Predicate.ts"
import * as Schema from "../../Schema.ts"
import type * as SchemaAST from "../../SchemaAST.ts"
import type * as View from "../View.ts"
import type * as Html from "./Html.ts"
import { scheme } from "./internal/url.ts"

/**
 * Whether a link or image URL is allowed in a document: relative, or with the
 * `http:`, `https:`, `mailto:` or `tel:` scheme.
 *
 * **Details**
 *
 * ASCII control characters and spaces are ignored when reading the scheme,
 * as browsers ignore them, so `java\tscript:` is rejected like
 * `javascript:`.
 *
 * @stability experimental
 * @category predicates
 * @since 4.2.0
 */
export const isAllowedUrl = (url: string): boolean => {
  const found = scheme(url)
  return found === undefined || found === "http" || found === "https" ||
    found === "mailto" || found === "tel"
}

/** @internal */
export const unsupportedUrl = (url: string, line?: number): string =>
  `Unsupported URL scheme in "${url}"${
    line === undefined ? "" : ` (line ${line})`
  }. Link and image URLs may be relative, or use the http:, https:, mailto:, or tel: schemes.`

/**
 * A link or image URL that passes `isAllowedUrl`.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const Url: Schema.String = Schema.String.check(
  Schema.makeFilter((url: string) => isAllowedUrl(url) || unsupportedUrl(url))
)

const OptionalString = Schema.OptionFromNullOr(Schema.String)

/**
 * Plain text.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Text {
  readonly _tag: "Text"
  readonly value: string
}

/**
 * A code span.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface InlineCode {
  readonly _tag: "InlineCode"
  readonly value: string
}

/**
 * A hard line break.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface HardBreak {
  readonly _tag: "HardBreak"
}

/**
 * Emphasised content, `*like this*`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Emphasis {
  readonly _tag: "Emphasis"
  readonly content: ReadonlyArray<Inline>
}

/**
 * Strong content, `**like this**`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Strong {
  readonly _tag: "Strong"
  readonly content: ReadonlyArray<Inline>
}

/**
 * Struck-through content, `~~like this~~`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Strikethrough {
  readonly _tag: "Strikethrough"
  readonly content: ReadonlyArray<Inline>
}

/**
 * A link. Its `url` passes `isAllowedUrl`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Link {
  readonly _tag: "Link"
  readonly url: string
  readonly title: Option.Option<string>
  readonly content: ReadonlyArray<Inline>
}

/**
 * An image. Its `url` passes `isAllowedUrl`, and `alt` is the plain
 * text of its description.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Image {
  readonly _tag: "Image"
  readonly url: string
  readonly alt: string
  readonly title: Option.Option<string>
}

/**
 * An inline island: `:Name{key="value"}`, `:Name[label]` or
 * `:Name[label]{key="value"}` inside a line. `content` is its parsed label.
 * `view` renders it with the view registered for its name in
 * `inlineIslands`.
 *
 * @stability experimental
 * @category models
 * @since 4.3.0
 */
export interface InlineIsland {
  readonly _tag: "InlineIsland"
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly content: ReadonlyArray<Inline>
}

/**
 * Any inline node.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Inline =
  | Text
  | InlineCode
  | HardBreak
  | Emphasis
  | Strong
  | Strikethrough
  | Link
  | Image
  | InlineIsland

type Encoded<A> = A extends Option.Option<infer B> ? B | null
  : A extends object ? { readonly [K in keyof A]: Encoded<A[K]> }
  : A

/**
 * The JSON form of an inline node: each `Option` is its value or `null`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type InlineEncoded = Encoded<Inline>

/**
 * A place in the source: its 1-based line, and its UTF-16 offset from the
 * start of the string passed to the parser.
 *
 * @stability experimental
 * @category models
 * @since 4.2.3
 */
export interface Point {
  readonly line: number
  readonly offset: number
}

/**
 * Where a block or list item is in the source. `end` is exclusive, so
 * `source.slice(start.offset, end.offset)` is the text it covers.
 *
 * **Details**
 *
 * The parser adds positions when its `positions` option is on. Lines and
 * offsets count from the start of the source, including a byte order mark and
 * a frontmatter block.
 *
 * - A position starts at the block's first character, such as a list marker or
 *   an opening fence, after any indentation. Indented code includes its
 *   indentation.
 * - A position ends before trailing whitespace and blank lines, so `end.line`
 *   is the last line with text.
 * - Inside a quote or list item, the text of a block that spans several lines
 *   includes the `>` markers and indentation of the lines after its first.
 *
 * @stability experimental
 * @category models
 * @since 4.2.3
 */
export interface Position {
  readonly start: Point
  readonly end: Point
}

/**
 * Heading depth, `1` through `6`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

/**
 * A table column's alignment, from the delimiter row of the source.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Alignment = "None" | "Left" | "Center" | "Right"

/**
 * A heading.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Heading {
  readonly _tag: "Heading"
  readonly level: HeadingLevel
  readonly content: ReadonlyArray<Inline>
  readonly position?: Position
}

/**
 * A paragraph.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Paragraph {
  readonly _tag: "Paragraph"
  readonly content: ReadonlyArray<Inline>
  readonly position?: Position
}

/**
 * Highlighting over the original code text. Each pair in `runs` holds a
 * UTF-16 length and a one-based index into `classes`, or zero for plain text.
 *
 * @stability experimental
 * @category models
 * @since 4.2.4
 */
export interface CodeTokens {
  readonly classes: ReadonlyArray<string>
  readonly runs: ReadonlyArray<number>
}

/**
 * Lines of code split into text and CSS class pairs. An empty class name
 * marks plain text.
 *
 * @stability experimental
 * @category models
 * @since 4.2.4
 */
export type HighlightedLines = ReadonlyArray<ReadonlyArray<readonly [text: string, className: string]>>

/**
 * A fenced or indented code block. `language` is the first word of a
 * fence's info string and `meta` the rest.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface CodeBlock {
  readonly _tag: "CodeBlock"
  readonly language: Option.Option<string>
  readonly meta: Option.Option<string>
  readonly tokens?: CodeTokens
  readonly value: string
  readonly position?: Position
}

/**
 * One item of a list. `checked` is `Some(false)` for `- [ ]`,
 * `Some(true)` for `- [x]`, and `None` for an ordinary item. The default
 * view renders task items with disabled checkboxes.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ListItem {
  readonly _tag: "ListItem"
  readonly checked: Option.Option<boolean>
  readonly blocks: ReadonlyArray<Block>
  readonly position?: Position
}

/**
 * A bullet or ordered list. `startNumber` is an ordered list's first
 * number.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface List {
  readonly _tag: "List"
  readonly isOrdered: boolean
  readonly startNumber: Option.Option<number>
  readonly items: readonly [ListItem, ...Array<ListItem>]
  readonly position?: Position
}

/**
 * A block quote.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Blockquote {
  readonly _tag: "Blockquote"
  readonly blocks: ReadonlyArray<Block>
  readonly position?: Position
}

/**
 * A thematic break, `---`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ThematicBreak {
  readonly _tag: "ThematicBreak"
  readonly position?: Position
}

/**
 * One cell of a table row.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TableCell {
  readonly _tag: "TableCell"
  readonly content: ReadonlyArray<Inline>
}

/**
 * One row of a table.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TableRow {
  readonly _tag: "TableRow"
  readonly cells: ReadonlyArray<TableCell>
}

/**
 * A GFM table. In a parsed document, every body row has as many cells as the
 * header row, and `alignments` has one entry per column.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Table {
  readonly _tag: "Table"
  readonly alignments: ReadonlyArray<Alignment>
  readonly headerRow: TableRow
  readonly bodyRows: ReadonlyArray<TableRow>
  readonly position?: Position
}

/**
 * An island directive: `::Name{key="value"}` on its own line, or a
 * `:::Name` container around more blocks. `view` renders it with the view
 * registered for its name.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Island {
  readonly _tag: "Island"
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly blocks: ReadonlyArray<Block>
  readonly position?: Position
}

/**
 * Any block node.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Block =
  | Heading
  | Paragraph
  | CodeBlock
  | List
  | Blockquote
  | ThematicBreak
  | Table
  | Island

/**
 * The JSON form of a block node: each `Option` is its value or `null`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type BlockEncoded = Encoded<Block>

/**
 * A compiled Markdown document: the blocks of one source.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Document {
  readonly blocks: ReadonlyArray<Block>
}

/**
 * The JSON form of a `Document`, as the Vite plugin emits it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type DocumentEncoded = Encoded<Document>

/**
 * The schema of an inline node.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const Inline: Schema.Codec<Inline, InlineEncoded> = Schema.suspend(() =>
  Schema.Union([
    Schema.TaggedStruct("Text", { value: Schema.String }),
    Schema.TaggedStruct("InlineCode", { value: Schema.String }),
    Schema.TaggedStruct("HardBreak", {}),
    Schema.TaggedStruct("Emphasis", { content: Schema.Array(Inline) }),
    Schema.TaggedStruct("Strong", { content: Schema.Array(Inline) }),
    Schema.TaggedStruct("Strikethrough", { content: Schema.Array(Inline) }),
    Schema.TaggedStruct("Link", {
      url: Url,
      title: OptionalString,
      content: Schema.Array(Inline)
    }),
    Schema.TaggedStruct("Image", {
      url: Url,
      alt: Schema.String,
      title: OptionalString
    }),
    Schema.TaggedStruct("InlineIsland", {
      name: Schema.String,
      attributes: Schema.Record(Schema.String, Schema.String),
      content: Schema.Array(Inline)
    })
  ])
)

const PointSchema = Schema.Struct({ line: Schema.Number, offset: Schema.Number })

const position = Schema.optionalKey(Schema.Struct({ start: PointSchema, end: PointSchema }))

const TableRowSchema = Schema.TaggedStruct("TableRow", {
  cells: Schema.Array(
    Schema.TaggedStruct("TableCell", { content: Schema.Array(Inline) })
  )
})

/**
 * The schema of a block node.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const Block: Schema.Codec<Block, BlockEncoded> = Schema.suspend(() =>
  Schema.Union([
    Schema.TaggedStruct("Heading", {
      level: Schema.Literals([1, 2, 3, 4, 5, 6]),
      content: Schema.Array(Inline),
      position
    }),
    Schema.TaggedStruct("Paragraph", { content: Schema.Array(Inline), position }),
    Schema.TaggedStruct("CodeBlock", {
      language: OptionalString,
      meta: OptionalString,
      tokens: Schema.optionalKey(Schema.Struct({
        classes: Schema.Array(Schema.String),
        runs: Schema.Array(Schema.Number)
      })),
      value: Schema.String,
      position
    }),
    Schema.TaggedStruct("List", {
      isOrdered: Schema.Boolean,
      startNumber: Schema.OptionFromNullOr(Schema.Number),
      items: Schema.NonEmptyArray(
        Schema.TaggedStruct("ListItem", {
          checked: Schema.OptionFromNullOr(Schema.Boolean),
          blocks: Schema.Array(Block),
          position
        })
      ),
      position
    }),
    Schema.TaggedStruct("Blockquote", { blocks: Schema.Array(Block), position }),
    Schema.TaggedStruct("ThematicBreak", { position }),
    Schema.TaggedStruct("Table", {
      alignments: Schema.Array(
        Schema.Literals(["None", "Left", "Center", "Right"])
      ),
      headerRow: TableRowSchema,
      bodyRows: Schema.Array(TableRowSchema),
      position
    }),
    Schema.TaggedStruct("Island", {
      name: Schema.String,
      attributes: Schema.Record(Schema.String, Schema.String),
      blocks: Schema.Array(Block),
      position
    })
  ])
)

/**
 * The schema of a `Document`, with its JSON form as the encoded side.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const Document: Schema.Codec<Document, DocumentEncoded> = Schema.Struct({
  blocks: Schema.Array(Block)
})

const decodeUncached = Schema.decodeUnknownSync(Document)
const decoded = new WeakMap<object, Document>()

/**
 * Decodes the JSON form of a document, such as the default export of a
 * compiled `.md` module. Throws on anything outside the vocabulary,
 * including a URL that fails `isAllowedUrl`.
 *
 * **Details**
 *
 * The result is cached per input object, so calling it from a view decodes
 * a module once rather than on every render. Passing `options` skips the
 * cache.
 *
 * @stability experimental
 * @category decoding
 * @since 4.2.0
 */
export const decodeDocument = (
  input: unknown,
  options?: SchemaAST.ParseOptions
): Document => {
  if (options !== undefined || !Predicate.isObject(input)) {
    return decodeUncached(input, options)
  }
  const cached = decoded.get(input)
  if (cached !== undefined) {
    return cached
  }
  const document = decodeUncached(input)
  decoded.set(input, document)
  return document
}

/**
 * Encodes a document into its JSON form.
 *
 * @stability experimental
 * @category encoding
 * @since 4.2.0
 */
export const encodeDocument: (document: Document) => DocumentEncoded = Schema
  .encodeSync(Document)

/**
 * The plain text of inline content, without its formatting. An image is its
 * `alt`, an inline island is the text of its label, and a hard line break is
 * a space.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.4
 */
export const text = (inlines: ReadonlyArray<Inline>): string =>
  inlines.map((node) => {
    switch (node._tag) {
      case "Text":
      case "InlineCode":
        return node.value
      case "Image":
        return node.alt
      case "HardBreak":
        return " "
      default:
        return text(node.content)
    }
  }).join("")

/**
 * One heading of a document, as `headings` lists it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.4
 */
export interface HeadingEntry {
  readonly id: string
  readonly level: HeadingLevel
  readonly text: string
}

/**
 * Lists a document's headings in document order, including those inside
 * lists, block quotes and islands, for a table of contents.
 *
 * **Details**
 *
 * Each `id` is the one `view` renders with the `headingIds` option. It is in
 * the style of GitHub's heading anchors: the lowercase text without
 * punctuation, with a hyphen for each space, and with `-1`, `-2` and so on
 * added when an earlier heading has the same id. A heading without letters or
 * numbers gets `section`.
 *
 * **Gotchas**
 *
 * A heading inside an island is listed even when the island renders nothing
 * or leaves out its content, so other ids do not depend on the island views.
 *
 * **Example** (Listing the headings of a document)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { Markdown, MarkdownParser } from "effect/ui/html"
 *
 * const document = Result.getOrThrow(
 *   MarkdownParser.parseMarkdown("# Setup\n\n## With `pnpm`\n\n# Setup")
 * )
 *
 * Markdown.headings(document).map(({ id }) => id) // => ["setup", "with-pnpm", "setup-1"]
 * ```
 *
 * @stability experimental
 * @category getters
 * @since 4.2.4
 */
export const headings = (document: Document): Array<HeadingEntry> => {
  const entries: Array<HeadingEntry> = []
  // The last suffix tried for each id, so many equal headings stay linear.
  const suffixes = new Map<string, number>()
  const uniqueId = (content: string): string => {
    const slug = content.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\s-]/gu, "").replace(/\s/g, "-")
    const base = /[\p{L}\p{N}]/u.test(slug) ? slug : "section"
    let id = base
    let suffix = suffixes.get(base) ?? 0
    while (suffixes.has(id)) {
      id = `${base}-${++suffix}`
    }
    suffixes.set(base, suffix)
    suffixes.set(id, 0)
    return id
  }
  const visit = (blocks: ReadonlyArray<Block>): void => {
    for (const block of blocks) {
      switch (block._tag) {
        case "Heading": {
          const content = text(block.content)
          entries.push({ id: uniqueId(content), level: block.level, text: content })
          break
        }
        case "List":
          for (const item of block.items) visit(item.blocks)
          break
        case "Blockquote":
        case "Island":
          visit(block.blocks)
      }
    }
  }
  visit(document.blocks)
  return entries
}

/**
 * A highlighter changed the text of a code block.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.4
 */
export class HighlightError extends Data.TaggedError("HighlightError")<{
  readonly codeBlock: CodeBlock
}> {
  override get message() {
    const line = this.codeBlock.position?.start.line
    return `Highlighted text differs from the original code block${line === undefined ? "" : ` at line ${line}`}.`
  }
}

const withTokens = (
  block: CodeBlock,
  lines: HighlightedLines | undefined
): Effect.Effect<CodeBlock, HighlightError> => {
  const { tokens: _, ...plain } = block
  if (lines === undefined) return Effect.succeed(plain)
  const classes: Array<string> = []
  const runs: Array<number> = []
  let text = ""
  const add = (part: string, index: number) => {
    text += part
    if (runs[runs.length - 1] === index) runs[runs.length - 2] += part.length
    else runs.push(part.length, index)
  }
  lines.forEach((line, i) => {
    // A newline joins the preceding run.
    if (i > 0) add("\n", runs[runs.length - 1] ?? 0)
    for (const [part, name] of line) {
      // `push` returns the new length, which is the one-based index.
      if (part) add(part, name ? classes.indexOf(name) + 1 || classes.push(name) : 0)
    }
  })
  if (text !== block.value) return Effect.fail(new HighlightError({ codeBlock: block }))
  return Effect.succeed(classes.length > 0 ? { ...plain, tokens: { classes, runs } } : plain)
}

/**
 * Highlights every code block in document order, including blocks inside
 * lists, quotes and islands. Return `undefined` for plain code.
 *
 * **Details**
 *
 * Joining the returned lines with a newline must reproduce the original
 * text exactly or the effect fails with a `HighlightError`. A highlighter
 * that includes newlines in its tokens can return a single line.
 *
 * @see {@link codeLines}
 * @stability experimental
 * @category transforming
 * @since 4.2.4
 */
export const highlight = <E, R>(
  document: Document,
  f: (codeBlock: CodeBlock) => Effect.Effect<HighlightedLines | undefined, E, R>
): Effect.Effect<Document, E | HighlightError, R> => {
  const visit = <N extends { readonly blocks: ReadonlyArray<Block> }>(
    node: N
  ): Effect.Effect<N, E | HighlightError, R> =>
    Effect.map(Effect.forEach(node.blocks, visitBlock), (blocks) => ({ ...node, blocks }))
  const visitBlock = (block: Block): Effect.Effect<Block, E | HighlightError, R> => {
    switch (block._tag) {
      case "CodeBlock":
        return Effect.flatMap(f(block), (lines) => withTokens(block, lines))
      case "Blockquote":
      case "Island":
        return visit(block)
      case "List":
        return Effect.map(Effect.forEach(block.items, visit), (items) => ({ ...block, items }))
      default:
        return Effect.succeed(block)
    }
  }
  return visit(document)
}

/**
 * The attribute schema of one island: a struct over the directive's string
 * attributes. Use transforming fields, such as `Schema.NumberFromString`,
 * to decode past strings.
 *
 * @stability experimental
 * @category islands
 * @since 4.2.0
 */
export type IslandDefinition = Schema.Struct<Schema.Struct.Fields> & {
  readonly DecodingServices: never
  readonly EncodingServices: never
}

/**
 * Island attribute schemas by directive name. Pass one record to
 * `islandsFor`, and to the parser's `islands` or `inlineIslands` option
 * so that an unknown island or attribute fails the build.
 *
 * @stability experimental
 * @category islands
 * @since 4.2.0
 */
export type IslandDefinitions = Readonly<Record<string, IslandDefinition>>

/**
 * Rendered inline content, to pass to `children`.
 *
 * @stability experimental
 * @category views
 * @since 4.2.0
 */
export type InlineContent<Msg, R = never> = ReadonlyArray<
  View.Content<Msg, R> | string
>

/**
 * One view per node. A container's view receives its rendered content
 * after the node. A code block's view receives its occurrence index, in
 * document order, for ids that must differ per block. A heading's view
 * receives its id when the `headingIds` option is on.
 *
 * @stability experimental
 * @category views
 * @since 4.2.0
 */
export interface Views<Msg, R = never> {
  readonly Text: (h: Html.H<Msg>, text: Text) => View.Content<Msg, R> | string
  readonly InlineCode: (
    h: Html.H<Msg>,
    inlineCode: InlineCode
  ) => View.Content<Msg, R>
  readonly HardBreak: (
    h: Html.H<Msg>,
    hardBreak: HardBreak
  ) => View.Content<Msg, R>
  readonly Emphasis: (
    h: Html.H<Msg>,
    emphasis: Emphasis,
    content: InlineContent<Msg, R>
  ) => View.Content<Msg, R>
  readonly Strong: (
    h: Html.H<Msg>,
    strong: Strong,
    content: InlineContent<Msg, R>
  ) => View.Content<Msg, R>
  readonly Strikethrough: (
    h: Html.H<Msg>,
    strikethrough: Strikethrough,
    content: InlineContent<Msg, R>
  ) => View.Content<Msg, R>
  readonly Link: (
    h: Html.H<Msg>,
    link: Link,
    content: InlineContent<Msg, R>
  ) => View.Content<Msg, R>
  readonly Image: (h: Html.H<Msg>, image: Image) => View.Content<Msg, R>
  readonly Heading: (
    h: Html.H<Msg>,
    heading: Heading,
    content: InlineContent<Msg, R>,
    id?: string
  ) => View.Content<Msg, R>
  readonly Paragraph: (
    h: Html.H<Msg>,
    paragraph: Paragraph,
    content: InlineContent<Msg, R>
  ) => View.Content<Msg, R>
  readonly CodeBlock: (
    h: Html.H<Msg>,
    codeBlock: CodeBlock,
    occurrenceIndex: number
  ) => View.Content<Msg, R>
  readonly List: (
    h: Html.H<Msg>,
    list: List,
    items: ReadonlyArray<View.Content<Msg, R>>
  ) => View.Content<Msg, R>
  readonly ListItem: (
    h: Html.H<Msg>,
    listItem: ListItem,
    blocks: ReadonlyArray<View.Content<Msg, R>>
  ) => View.Content<Msg, R>
  readonly Blockquote: (
    h: Html.H<Msg>,
    blockquote: Blockquote,
    blocks: ReadonlyArray<View.Content<Msg, R>>
  ) => View.Content<Msg, R>
  readonly ThematicBreak: (
    h: Html.H<Msg>,
    thematicBreak: ThematicBreak
  ) => View.Content<Msg, R>
  readonly Table: (
    h: Html.H<Msg>,
    table: Table,
    headerRow: View.Content<Msg, R>,
    bodyRows: ReadonlyArray<View.Content<Msg, R>>
  ) => View.Content<Msg, R>
  readonly TableRow: (
    h: Html.H<Msg>,
    tableRow: TableRow,
    cells: ReadonlyArray<View.Content<Msg, R>>
  ) => View.Content<Msg, R>
  readonly TableCell: (
    h: Html.H<Msg>,
    tableCell: TableCell,
    content: InlineContent<Msg, R>,
    alignment: Alignment,
    isHeader: boolean
  ) => View.Content<Msg, R>
}

/**
 * The type of `defaultViews`: each view is generic, so an override can
 * call one at its own `Msg` and `R`.
 *
 * @stability experimental
 * @category views
 * @since 4.2.0
 */
export type DefaultViews = {
  readonly [K in keyof Views<unknown>]: <Msg, R = never>(
    ...args: Parameters<Views<Msg, R>[K]>
  ) => ReturnType<Views<Msg, R>[K]>
}

/**
 * Renders one island. It receives the directive's attributes, its rendered
 * content (the blocks of a `:::Name` container, the label of an inline
 * island, and nothing for `::Name`), and the occurrence index of its name
 * in document order, counted across block and inline islands, which makes a
 * child component's key unique. `undefined` renders nothing.
 *
 * **Gotchas**
 *
 * An inline island inside link text renders inside the `a`. A view that
 * returns a link or another interactive element there makes invalid HTML.
 *
 * @stability experimental
 * @category islands
 * @since 4.2.0
 */
export type IslandView<Msg, R = never> = (
  h: Html.H<Msg>,
  attributes: Readonly<Record<string, string>>,
  content: InlineContent<Msg, R>,
  occurrenceIndex: number
) => View.Content<Msg, R> | undefined

/**
 * Island views by directive name.
 *
 * @stability experimental
 * @category islands
 * @since 4.2.0
 */
export type Islands<Msg, R = never> = Readonly<
  Record<string, IslandView<Msg, R>>
>

/**
 * Overrides for `view` and `viewBlocks`. A node without an override
 * renders with `defaultViews`. `islands` renders block islands and
 * `inlineIslands` inline ones; build either with `islandsFor`. An island
 * without a view renders nothing and warns once per name.
 *
 * **Details**
 *
 * `InlineR` is the services the inline island views need, kept apart from
 * `R` so that the two records can need different services.
 *
 * `headingIds` gives each heading the `id` that `headings` lists for it, so
 * that `#anchor` links have a target. It is off by default. An override of
 * `Heading` receives the id as its last argument and sets it itself.
 *
 * @stability experimental
 * @category views
 * @since 4.2.0
 */
export interface ViewConfig<Msg, R = never, InlineR = R> {
  readonly views?: Partial<Views<Msg, R>> | undefined
  readonly islands?: Islands<Msg, R> | undefined
  readonly inlineIslands?: Islands<Msg, InlineR> | undefined
  readonly headingIds?: boolean | undefined
}

const textAlign = {
  None: undefined,
  Left: "left",
  Center: "center",
  Right: "right"
} as const

// A bad run makes the whole block plain. Positive integer lengths bound the
// number of nodes by the length of the original text.
const decodeRuns = ({ tokens, value }: CodeBlock): HighlightedLines[number] => {
  const plain = [[value, ""]] as const
  if (!tokens) return plain
  const { classes, runs } = tokens
  const out: Array<readonly [string, string]> = []
  let start = 0
  for (let i = 0; i < runs.length; i += 2) {
    const end = start + runs[i]
    const index = runs[i + 1]
    const name = index === 0 ? "" : classes[index - 1]
    if (!Number.isInteger(end) || end <= start || end > value.length || name === undefined) return plain
    out.push([value.slice(start, end), name])
    start = end
  }
  return start === value.length ? out : plain
}

const renderCode = <Msg>(h: Html.H<Msg>, block: CodeBlock) =>
  h.code.children(decodeRuns(block).map(([text, name]) => name ? h.span.class(name).children(text) : text))

/**
 * Renders a memoized `code` element with a span per styled run. Wrap it in
 * your own `pre` when overriding the default code block view.
 *
 * @see {@link codeLines} for line-based views
 * @stability experimental
 * @category views
 * @since 4.2.4
 */
export const code = <Msg>(h: Html.H<Msg>, block: CodeBlock): View.Node<Msg> => h.lazy(renderCode, block)

/**
 * Splits a code block into lines of styled and plain text, preserving empty
 * lines. Missing or invalid tokens give plain text.
 *
 * @see {@link code}
 * @stability experimental
 * @category decoding
 * @since 4.2.4
 */
export const codeLines = (block: CodeBlock): HighlightedLines => {
  const lines: Array<Array<readonly [string, string]>> = [[]]
  for (const [text, name] of decodeRuns(block)) {
    const parts = text.split("\n")
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([])
      if (parts[i]) lines[lines.length - 1].push([parts[i], name])
    }
  }
  return lines
}

/**
 * Unstyled semantic elements for every node. Call one from an override to
 * keep its element and change something around it.
 *
 * @stability experimental
 * @category views
 * @since 4.2.0
 */
export const defaultViews: DefaultViews = {
  Text: (_h, { value }) => value,
  InlineCode: (h, { value }) => h.code.children(value),
  HardBreak: (h) => h.br,
  Emphasis: (h, _emphasis, content) => h.em.children(content),
  Strong: (h, _strong, content) => h.strong.children(content),
  Strikethrough: (h, _strikethrough, content) => h.del.children(content),
  Link: (h, { title, url }, content) =>
    h.a.attr("href", url).attr("title", Option.getOrUndefined(title)).children(
      content
    ),
  Image: (h, { alt, title, url }) =>
    h.img.attr("src", url).attr("alt", alt).attr(
      "title",
      Option.getOrUndefined(title)
    ),
  // Cast to one builder type: `children` on a union of builders requires `unknown`.
  Heading: (h, { level }, content, id) => (h[`h${level}`] as typeof h.h1).attr("id", id).children(content),
  Paragraph: (h, _paragraph, content) => h.p.children(content),
  CodeBlock: (h, block) => h.pre.children(code(h, block)),
  List: (h, { isOrdered, startNumber }, items) =>
    isOrdered
      ? h.ol.attr(
        "start",
        Option.getOrUndefined(Option.map(startNumber, String))
      ).children(items)
      : h.ul.children(items),
  ListItem: (h, { checked }, blocks) =>
    h.li.children(
      Option.isSome(checked)
        ? [h.input.attr("type", "checkbox").disabled(true).checked(checked.value), ...blocks]
        : blocks
    ),
  Blockquote: (h, _blockquote, blocks) => h.blockquote.children(blocks),
  ThematicBreak: (h) => h.hr,
  Table: (h, _table, headerRow, bodyRows) => h.table.children(h.thead.children(headerRow), h.tbody.children(bodyRows)),
  TableRow: (h, _tableRow, cells) => h.tr.children(cells),
  // Cast for the same reason as `Heading`.
  TableCell: (h, _tableCell, content, alignment, isHeader) =>
    ((isHeader ? h.th : h.td) as typeof h.th)
      .style({ textAlign: textAlign[alignment] })
      .children(content)
}

const warned = new Set<string>()

const warnOnce = (key: string, message: () => string): void => {
  if (!warned.has(key)) {
    warned.add(key)
    // oxlint-disable-next-line no-console
    console.warn(message())
  }
}

/**
 * The services the island views need, collected from what each one returns.
 *
 * @stability experimental
 * @category islands
 * @since 4.2.0
 */
export type IslandRequirements<ViewsByName> = {
  readonly [Name in keyof ViewsByName]: ViewsByName[Name] extends (...args: ReadonlyArray<any>) => infer Content
    ? View.Requirements<Content>
    : never
}[keyof ViewsByName]

/**
 * Pairs island attribute schemas with typed island views. Each view
 * receives its attributes decoded through its schema. Attributes that fail
 * the schema render nothing and warn once per name.
 *
 * **Details**
 *
 * Pass the same definitions to the parser's `islands` or `inlineIslands`
 * option, so that bad attributes fail the build before they reach this
 * decode.
 *
 * @stability experimental
 * @category islands
 * @since 4.2.0
 */
export const islandsFor = <
  const Definitions extends IslandDefinitions,
  Msg,
  const ViewsByName extends {
    readonly [Name in keyof Definitions]: (
      h: Html.H<Msg>,
      attributes: Definitions[Name]["Type"],
      content: InlineContent<Msg>,
      occurrenceIndex: number
    ) => View.Content<Msg, any>
  }
>(
  definitions: Definitions,
  views: ViewsByName
): Islands<Msg, IslandRequirements<ViewsByName>> => {
  type R = IslandRequirements<ViewsByName>
  const islands: Record<string, IslandView<Msg, R>> = {}
  for (const name of Object.keys(definitions)) {
    const decode = Schema.decodeUnknownExit(definitions[name])
    const render = views[name] as unknown as (
      h: Html.H<Msg>,
      attributes: unknown,
      content: InlineContent<Msg, R>,
      occurrenceIndex: number
    ) => View.Content<Msg, R>
    islands[name] = (h, attributes, content, occurrenceIndex) => {
      const exit = decode(attributes)
      if (exit._tag === "Success") {
        return render(h, exit.value, content, occurrenceIndex)
      }
      warnOnce(
        `attributes:${name}`,
        () =>
          `[effect/ui/html/Markdown] Invalid attributes for island "${name}", so it renders nothing. Pass the island definitions to the parser's islands option to catch this at build time. ${exit.cause}`
      )
      return undefined
    }
  }
  return islands
}

/**
 * Renders a document's blocks, one node per top-level block, to place in
 * your own container. An island that renders nothing keeps its position as
 * an empty text node.
 *
 * @stability experimental
 * @category views
 * @since 4.2.0
 */
export const viewBlocks = <Msg, R = never, InlineR = R>(
  h: Html.H<Msg>,
  document: Document,
  config: ViewConfig<Msg, R, InlineR> = {}
): Array<View.Content<Msg, R | InlineR>> => {
  const views: Views<Msg, R> = { ...defaultViews, ...config.views }
  // The return type preserves both service requirements as `R | InlineR`.
  const inlineIslands = config.inlineIslands as Islands<Msg, any> | undefined
  const entries = config.headingIds === true ? headings(document) : []
  const occurrences = new Map<string, number>()
  const nextOccurrence = (key: string): number => {
    const index = occurrences.get(key) ?? 0
    occurrences.set(key, index + 1)
    return index
  }
  // Count hidden descendants so later indices stay stable. Traversal order
  // does not matter because only the final counts are used.
  const skip = (nodes: ReadonlyArray<Block | Inline>): void => {
    const stack = [nodes]
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      for (const node of next) {
        switch (node._tag) {
          case "CodeBlock":
            nextOccurrence("CodeBlock")
            break
          case "Island":
            nextOccurrence(`Island:${node.name}`)
            stack.push(node.blocks)
            break
          case "InlineIsland":
            nextOccurrence(`Island:${node.name}`)
            stack.push(node.content)
            break
          case "List":
            for (const item of node.items) stack.push(item.blocks)
            break
          case "Blockquote":
            stack.push(node.blocks)
            break
          case "Table":
            for (const row of [node.headerRow, ...node.bodyRows]) {
              for (const cell of row.cells) stack.push(cell.content)
            }
            break
          case "Heading":
            nextOccurrence("Heading")
            stack.push(node.content)
            break
          case "Paragraph":
          case "Emphasis":
          case "Strong":
          case "Strikethrough":
          case "Link":
            stack.push(node.content)
        }
      }
    }
  }
  const island = (
    node: Island | InlineIsland,
    islands: Islands<Msg, R> | undefined,
    option: "islands" | "inlineIslands",
    content: () => InlineContent<Msg, R>
  ): View.Content<Msg, R> | undefined => {
    const view = islands !== undefined && Object.hasOwn(islands, node.name) ? islands[node.name] : undefined
    if (view === undefined) {
      warnOnce(
        `${option}:${node.name}`,
        () =>
          `[effect/ui/html/Markdown] No island view registered for "${node.name}", so it renders nothing. Add it to the ${option} passed to Markdown.view.`
      )
      skip([node])
      return undefined
    }
    const occurrenceIndex = nextOccurrence(`Island:${node.name}`)
    return view(h, node.attributes, content(), occurrenceIndex)
  }
  const inlines = (nodes: ReadonlyArray<Inline>): InlineContent<Msg, R> => nodes.flatMap((node) => inline(node) ?? [])
  const inline = (node: Inline): View.Content<Msg, R> | string | undefined => {
    switch (node._tag) {
      case "Text":
        return views.Text(h, node)
      case "InlineCode":
        return views.InlineCode(h, node)
      case "HardBreak":
        return views.HardBreak(h, node)
      case "Emphasis":
        return views.Emphasis(h, node, inlines(node.content))
      case "Strong":
        return views.Strong(h, node, inlines(node.content))
      case "Strikethrough":
        return views.Strikethrough(h, node, inlines(node.content))
      case "Link":
        return views.Link(h, node, inlines(node.content))
      case "Image":
        return views.Image(h, node)
      case "InlineIsland":
        return island(node, inlineIslands, "inlineIslands", () => inlines(node.content))
    }
  }
  const row = (table: Table, tableRow: TableRow, isHeader: boolean) =>
    views.TableRow(
      h,
      tableRow,
      tableRow.cells.map((cell, column) =>
        views.TableCell(
          h,
          cell,
          inlines(cell.content),
          table.alignments[column] ?? "None",
          isHeader
        )
      )
    )
  const blocks = (nodes: ReadonlyArray<Block>): Array<View.Content<Msg, R>> =>
    nodes.flatMap((node) => block(node) ?? [])
  const block = (node: Block): View.Content<Msg, R> | undefined => {
    switch (node._tag) {
      case "Heading":
        return views.Heading(h, node, inlines(node.content), entries[nextOccurrence("Heading")]?.id)
      case "Paragraph":
        return views.Paragraph(h, node, inlines(node.content))
      case "CodeBlock":
        return views.CodeBlock(h, node, nextOccurrence("CodeBlock"))
      case "List":
        return views.List(
          h,
          node,
          node.items.map((item) => views.ListItem(h, item, blocks(item.blocks)))
        )
      case "Blockquote":
        return views.Blockquote(h, node, blocks(node.blocks))
      case "ThematicBreak":
        return views.ThematicBreak(h, node)
      case "Table":
        return views.Table(
          h,
          node,
          row(node, node.headerRow, true),
          node.bodyRows.map((body) => row(node, body, false))
        )
      case "Island":
        return island(node, config.islands, "islands", () => blocks(node.blocks))
    }
  }
  return document.blocks.map((node) => block(node) ?? h.text(""))
}

/**
 * Renders a document in a `div`. Every node renders with `defaultViews`
 * unless `config.views` overrides it, every block island with its view in
 * `config.islands`, and every inline island with its view in
 * `config.inlineIslands`.
 *
 * @stability experimental
 * @category views
 * @since 4.2.0
 */
export const view = <Msg, R = never, InlineR = R>(
  h: Html.H<Msg>,
  document: Document,
  config?: ViewConfig<Msg, R, InlineR>
): Html.Element<Msg, R | InlineR, Html.EventsOf<"div">, HTMLDivElement, "div"> =>
  h.div.children(viewBlocks(h, document, config))
