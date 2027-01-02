import * as Option from "../../../Option.ts"
import * as Predicate from "../../../Predicate.ts"
import * as Result from "../../../Result.ts"
import * as Schema from "../../../Schema.ts"
import type * as SchemaIssue from "../../../SchemaIssue.ts"
import type * as Markdown from "../Markdown.ts"
import { isAllowedUrl, unsupportedUrl } from "../Markdown.ts"
import type * as MarkdownParser from "../MarkdownParser.ts"
import { entities } from "./markdownEntities.ts"

interface Problem {
  readonly line: number
  readonly column: number
  readonly message: string
}

interface Options {
  readonly island?:
    | ((
      name: string,
      attributes: Readonly<Record<string, string>>,
      line: number,
      inline: boolean
    ) => string | undefined)
    | undefined
}

const guidance = {
  yaml:
    "Frontmatter is not supported without a `frontmatter` schema in the Markdown options. Pass one to enable it, or keep document metadata in application code.",
  html: "Raw HTML is not part of the markdown vocabulary. Use an island directive to render custom views.",
  footnoteReference: "Footnotes are not supported.",
  footnoteDefinition: "Footnotes are not supported.",
  "leaf directive label":
    "Leaf directive labels (`::Name[label]`) are not supported. Pass information through attributes (`::Name{label=\"...\"}`) instead."
}

const maxNesting = 100
// Padding and resolved references can outgrow the source, so cap each for the whole document.
const maxPaddedCells = 0x10000
const minReferenceBudget = 0x10000

interface LinkTarget {
  readonly url: string
  readonly title: string | null
}

const unsupported = (
  type: keyof typeof guidance,
  line: number
): string => `Unsupported markdown node "${type}" (line ${line}). ${guidance[type]}`

const ESCAPABLE = "[!\"#$%&'()*+,./:;<=>?@[\\\\\\]^_`{|}~-]"
const ENTITY = "&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});"
const reEntityHere = new RegExp("^" + ENTITY)
const reEscapedOrEntity = new RegExp("\\\\(" + ESCAPABLE + ")|" + ENTITY, "g")
const reEscapable = new RegExp("^" + ESCAPABLE)
const TAG_NAME = "[A-Za-z][A-Za-z0-9-]*"
const ATTRIBUTE = "(?:\\s+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:\\s*=\\s*(?:[^\"'=<>`\\x00-\\x20]+|'[^']*'|\"[^\"]*\"))?)"
const reHtmlTag = new RegExp("^(?:<" + TAG_NAME + ATTRIBUTE + "*\\s*/?>|</" + TAG_NAME + "\\s*>)")
const reHtmlBlock =
  /^<(?:(?:script|pre|textarea|style)(?:\s|>|$)|!--|[?]|![A-Za-z]|!\[CDATA\[|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$))/i
const reThematicBreak = /^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$|^(?:-[ \t]*){3,}$/
const NAME = "[^\\s\\p{P}\\p{S}](?:[-_]*[^\\s\\p{P}\\p{S}])*"
// A label's text with one level of nested brackets, and an attribute block
// whose quoted values may hold `}`. Neither spans lines.
const LABEL = "(?:[^[\\]\\n]|\\[[^[\\]\\n]*\\])*"
const ATTRIBUTES = "\\{(?:\"[^\"\\n]*\"|'[^'\\n]*'|[^}\"'\\n])*\\}"
const reDirective = new RegExp(
  "^(:{2,})(" + NAME + ")(?:\\[(" + LABEL + ")\\])?(" + ATTRIBUTES + ")?[ \\t]*$",
  "u"
)
const reInlineIsland = new RegExp(":(" + NAME + ")", "uy")
const reLineEnd = /[ \t]*(?:\n|$)/y
const reMisplacedIsland = new RegExp(":{2,}(" + NAME + ")(\\[" + LABEL + "\\])?", "uy")
const reWordCharacter = /[^\s\p{P}\p{S}]/u
// Text up to the next character the inline parser acts on, or the next literal autolink.
const reText = /(?:[^\n\\`*_~[\]!<&:hw]+|(?!https?:\/\/|www\.)[hw])+/iy
const reScheme = /https?:\/\/|www\./iy
const reAutolinkBody = /(?:[^\s<\]]|\](?![([:\s]|$))*/y
const reDomain = /(?:[^\s\p{P}\p{S}]|[-._])*/uy
// Trailing punctuation and entity references are excluded from autolinks.
const TRAILING = "&[A-Za-z0-9]+;|[!\"&',.:>?*_~;)]"
const reTrailing = new RegExp(`(?:${TRAILING}|\\](?![([:\\s]|$))*(?=[\\s<]|\\](?=[([:\\s]|$)|$)`, "y")
const reIslandTrailing = new RegExp(`(?:${TRAILING})*(?=[\\s<\\]]|$)`, "y")
const reFootnoteDefinition = /^\[\^([^\]\s]+)\]:[^\n]*(?:\n|$)/
const reDefinition =
  /^\[((?:[^\\[\]]|\\[\s\S]){1,999})\]:[ \t]*\n?[ \t]*(?:<((?:[^<>\n\\]|\\.)*)>|([^\s<][^\s]*))(?:(?:[ \t]+|[ \t]*\n[ \t]*)("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\((?:\\[\s\S]|[^()\\])*\))[ \t]*(?:\n|$)|[ \t]*(?:\n|$))/
const reDelimiterRow = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/
const reEmailAutolink =
  /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/
// oxlint-disable-next-line no-control-regex
const reUriAutolink = /^<([A-Za-z][A-Za-z0-9.+-]{1,31}:[^<>\x00-\x20]*)>/
const rePunctuation = /^[\p{P}\p{S}]/u
const reSpaceOrPunctuation = /[\s\p{P}\p{S}]/u
const replacementCharacter = String.fromCharCode(0xfffd)

const malformedAttributes = (source: string | undefined, noun: string, name: string, line: number): string =>
  `Malformed attributes ${source} on ${noun} "${name}" (line ${line}). Write each attribute as name="value", separated by spaces.`

const isSpaceOrTab = (char: string | undefined): boolean => char === " " || char === "\t"

// Scans backwards: a `[...]+$` regex retries from every character of a run that ends early.
const trimEnd = (text: string, characters: string): string => {
  let end = text.length
  while (end > 0 && characters.includes(text[end - 1])) {
    end--
  }
  return text.slice(0, end)
}

// Unlike `String.prototype.trim`, keeps Unicode spaces such as U+00A0, which CommonMark treats as content.
const trim = (text: string, characters: string): string => {
  let start = 0
  while (start < text.length && characters.includes(text[start])) {
    start++
  }
  return trimEnd(text.slice(start), characters)
}
const reNonBlank = /[^ \t\n]/
const isBlank = (text: string): boolean => !reNonBlank.test(text)

const splitRow = (row: string): Array<string> => {
  // Leading spaces stay in the first cell, which is trimmed below.
  const trimmed = trimEnd(row, " \t").replace(/^[ \t]*\|/, "")
  const cells: Array<string> = []
  let current = ""
  let closed = false
  for (let i = 0; i < trimmed.length; i++) {
    closed = trimmed[i] === "|"
    if (trimmed[i] === "\\" && i + 1 < trimmed.length) {
      current += trimmed[i + 1] === "|" ? "|" : trimmed[i] + trimmed[i + 1]
      i++
    } else if (closed) {
      cells.push(current)
      current = ""
    } else {
      current += trimmed[i]
    }
  }
  if (!closed) {
    cells.push(current)
  }
  return cells.map((cell) => trim(cell, " \t"))
}

const decodeEntity = (entity: string): string => {
  const body = entity.slice(1, -1)
  if (body[0] !== "#") {
    return Object.hasOwn(entities, body) ? entities[body] : entity
  }
  const code = body[1] === "x" || body[1] === "X"
    ? parseInt(body.slice(2), 16)
    : parseInt(body.slice(1), 10)
  const invalid = code < 9 || code === 11 || (code > 13 && code < 32) ||
    (code > 126 && code < 160) ||
    (code > 0xd7ff && code < 0xe000) || (code > 0xfdcf && code < 0xfdf0) ||
    (code & 0xffff) > 0xfffd ||
    code > 0x10ffff
  return invalid ? replacementCharacter : String.fromCodePoint(code)
}

const unescape = (text: string): string =>
  text.replace(
    reEscapedOrEntity,
    (match, escaped: string | undefined) => escaped ?? decodeEntity(match)
  )

const reEntity = new RegExp(ENTITY, "g")
const reAttribute =
  /^(?:([#.])([^\s"#'.<=>`}]+)|([A-Za-z:_][\w.:-]*)(?:[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\s"'<=>`}]+)))?)/

const parseAttributes = (
  text: string | undefined
): Record<string, string> | undefined => {
  const attributes: Record<string, string> = {}
  let rest = text?.slice(1, -1).trimStart() ?? ""
  while (rest !== "") {
    const match = reAttribute.exec(rest)
    if (match === null) {
      return undefined
    }
    const [whole, shortcut, shortcutValue, name, double, single, bare] = match
    const key = shortcut === "#" ? "id" : shortcut === "." ? "class" : name
    const value = (shortcutValue ?? double ?? single ?? bare ?? "").replace(
      reEntity,
      decodeEntity
    )
    attributes[key] = key === "class" && Object.hasOwn(attributes, "class")
      ? `${attributes.class} ${value}`
      : value
    rest = rest.slice(whole.length)
    const gap = /^[ \t]*/.exec(rest)?.[0] ?? ""
    if (
      gap === "" && rest !== "" &&
      (shortcut === undefined || !/^[#.]/.test(rest))
    ) {
      return undefined
    }
    rest = rest.slice(gap.length)
  }
  return attributes
}

type BlockType =
  | "document"
  | "blockquote"
  | "item"
  | "directive"
  | "list"
  | "heading"
  | "thematicBreak"
  | "comment"
  | "paragraph"
  | "code"
  | "table"

const isContainer = (type: BlockType) =>
  type === "document" || type === "blockquote" || type === "item" ||
  type === "directive"

interface BlockNode {
  type: BlockType
  parent: BlockNode | undefined
  children: Array<BlockNode>
  open: boolean
  /** The number of enclosing block quotes, list items and islands, counting this one. */
  depth: number
  line: number
  text: string
  /**
   * Cached table header candidate; reading it from `text` would flatten the string on every line.
   */
  lastLine: string
  level: Markdown.HeadingLevel
  fenced: boolean
  fenceLength: number
  fenceChar: string
  fenceOffset: number
  info: string
  ordered: boolean
  start: number | null
  delimiter: string
  loose: boolean
  lastLineBlank: boolean
  lastLineChecked: boolean
  markerOffset: number
  padding: number
  leaf: boolean
  name: string
  label: string | undefined
  attributes: Record<string, string>
  header: Array<string>
  rows: Array<Array<string>>
  alignments: Array<Markdown.Alignment>
  /** The leading footnote definitions, kept as literal text. */
  definitions: string
  /** Opening directive line, retained for recovery. */
  source: string
  closing: string | undefined
  problem: string | undefined
}

/** Records where blocks are in the original input. The parser only has one when positions are asked for. */
const makeTracker = (input: string) => {
  // Counted from the original input, as the parser sees it without a byte order mark or frontmatter.
  const lineStarts = [input.length - stripBom(input).length]
  for (const { 0: end, index } of input.matchAll(/\r\n|\n|\r/g)) {
    lineStarts.push(index + end.length)
  }
  const positions = new Map<BlockNode, Markdown.Position>()
  /** The footnote definitions kept as text at the start of a paragraph. */
  const footnotes = new Map<BlockNode, Markdown.Position>()
  /** The lines of paragraphs, by line number. */
  const lines = new Map<number, Markdown.Position>()
  let line = 0
  let lineEnd: Markdown.Point = { line, offset: 0 }

  const pointAt = (offset: number): Markdown.Point => ({ line, offset: lineStarts[line - 1] + offset })
  const move = (point: Markdown.Point, by: number): Markdown.Point => ({ line: point.line, offset: point.offset + by })
  /** Extends a block and those around it to the end of the line. */
  const extend = (block: BlockNode | undefined) => {
    for (; block !== undefined; block = block.parent) {
      const position = positions.get(block)
      if (position !== undefined) {
        positions.set(block, { start: position.start, end: lineEnd })
      }
    }
  }
  const place = (
    node: Markdown.Block | Markdown.ListItem,
    start: Markdown.Point | undefined,
    end: Markdown.Point | undefined
  ) => {
    if (start !== undefined && end !== undefined) {
      Object.assign(node, { position: { start, end } })
    }
  }
  return {
    extend,
    /** Extends the blocks that the current line left open. */
    endLine(tip: BlockNode | undefined, blank: boolean) {
      // A line that is blank after its `>` markers belongs to the quote, not to the blocks in it.
      if (blank) {
        while (tip !== undefined && tip.type !== "blockquote") {
          tip = tip.parent
        }
      }
      extend(tip)
    },
    startLine(text: string) {
      line++
      lineEnd = pointAt(trimEnd(text, " \t").length)
    },
    open(block: BlockNode, offset: number) {
      positions.set(block, { start: pointAt(offset), end: lineEnd })
      extend(block.parent)
    },
    addLine(offset: number) {
      lines.set(line, { start: pointAt(offset), end: lineEnd })
    },
    /** Records that the next line of a paragraph is a footnote definition. */
    addFootnote(paragraph: BlockNode) {
      const added = lines.get(paragraph.line)
      if (added !== undefined) {
        footnotes.set(paragraph, { start: footnotes.get(paragraph)?.start ?? added.start, end: added.end })
      }
    },
    /** Drops a task marker from the paragraph line it ends on. */
    dropMarker(paragraph: BlockNode, marker: string) {
      const first = lines.get(paragraph.line)
      if (first !== undefined && !marker.includes("\n")) {
        lines.set(paragraph.line, { start: move(first.start, marker.length), end: first.end })
      }
    },
    placeBlock(node: Markdown.Block | Markdown.ListItem, block: BlockNode) {
      const position = positions.get(block)
      // Definitions and table headers are taken from paragraphs, so where these start depends on the lines left.
      const first = block.type === "paragraph" || block.type === "heading" || block.type === "table"
        ? lines.get(block.line)
        : undefined
      if (block.type === "paragraph") {
        const footnote = footnotes.get(block)
        const last = lines.get(block.line + countNewlines(block.text) - 1)
        place(node, (footnote ?? first)?.start, (block.text === "" ? footnote : last)?.end)
      } else {
        place(node, (first ?? position)?.start, position?.end)
      }
    },
    placeFootnotes(node: Markdown.Block, block: BlockNode) {
      const position = footnotes.get(block)
      place(node, position?.start, position?.end)
    },
    /** Places a node at some text on a block's first line, or on its last for a negative offset from the end. */
    placeText(node: Markdown.Block, block: BlockNode, offset: number, length: number) {
      const position = positions.get(block)
      if (position !== undefined) {
        const start = move(offset < 0 ? position.end : position.start, offset)
        place(node, start, move(start, length))
      }
    }
  }
}

interface ListMarker {
  readonly ordered: boolean
  readonly start: number | null
  readonly delimiter: string
  readonly width: number
}

// `literal` marks recovered source and escaped `@`s, which email autolinking skips.
// Empty literal text marks a removed delimiter, which no email address may span.
type RawText = { readonly _tag: "Text"; value: string; readonly literal?: true }
type RawInline =
  | RawText
  | { readonly _tag: "InlineCode"; readonly value: string }
  | { readonly _tag: "HardBreak" }
  | {
    readonly _tag: "Emphasis" | "Strong" | "Strikethrough"
    readonly content: Array<RawInline>
  }
  | {
    readonly _tag: "Link"
    readonly url: string
    readonly title: Option.Option<string>
    readonly content: Array<RawInline>
  }
  | {
    readonly _tag: "Image"
    readonly url: string
    readonly alt: string
    readonly title: Option.Option<string>
  }
  | {
    readonly _tag: "InlineIsland"
    readonly name: string
    readonly attributes: Readonly<Record<string, string>>
    readonly content: Array<RawInline>
  }

interface Delimiter {
  readonly char: string
  count: number
  readonly original: number
  readonly node: RawText
  readonly index: number
  previous: Delimiter | null
  next: Delimiter | null
  readonly canOpen: boolean
  readonly canClose: boolean
}

interface Bracket {
  readonly node: RawText
  readonly previous: Bracket | null
  readonly previousDelimiter: Delimiter | null
  readonly index: number
  readonly image: boolean
  /** The name of an inline island whose label this bracket opens. */
  readonly island: string | undefined
  bracketAfter: boolean
}

const textOf = (node: RawInline): string => {
  switch (node._tag) {
    case "Text":
    case "InlineCode":
      return node.value
    case "Image":
      return node.alt
    case "HardBreak":
      return ""
    default:
      return plainText(node.content)
  }
}

const plainText = (nodes: ReadonlyArray<RawInline>): string => nodes.map(textOf).join("")

// Keep literal text separate until email autolinking has finished.
const tidy = (nodes: ReadonlyArray<RawInline>, keepLiteral = false): Array<RawInline> => {
  const out: Array<RawInline> = []
  for (const node of nodes) {
    const last = out.at(-1)
    if (node._tag !== "Text") {
      out.push(
        "content" in node ? { ...node, content: tidy(node.content, keepLiteral) } : node
      )
    } else if (last?._tag === "Text" && (!keepLiteral || last.literal === node.literal)) {
      last.value += node.value
    } else if (node.value !== "" || (keepLiteral && node.literal)) {
      out.push(keepLiteral ? { ...node } : { _tag: "Text", value: node.value })
    }
  }
  return out
}

const reEmailLocal = /[-.\w+]/
const reEmailDomain = /[-\w]+(?:\.[-\w]+)+/y

const emails = (node: RawInline): Array<RawInline> => {
  if ("content" in node && node._tag !== "Link") {
    return [{ ...node, content: node.content.flatMap(emails) }]
  }
  if (node._tag !== "Text" || node.literal) {
    return [node]
  }
  const out: Array<RawInline> = []
  const value = node.value
  let index = 0
  let from = 0
  for (let at = value.indexOf("@"); at !== -1; at = value.indexOf("@", Math.max(at + 1, from))) {
    let start = at
    while (start > from && reEmailLocal.test(value[start - 1])) {
      start--
    }
    reEmailDomain.lastIndex = at + 1
    const domain = start < at ? reEmailDomain.exec(value)?.[0] : undefined
    if (domain === undefined) {
      continue
    }
    from = at + 1 + domain.length
    const before = value[start - 1]
    const after = value[from]
    if (
      before === "/" || /[-\d_]$/.test(domain) || after === "-" ||
      after === "_"
    ) {
      continue
    }
    if (start > index) {
      out.push({ _tag: "Text", value: value.slice(index, start) })
    }
    const address = value.slice(start, from)
    out.push({
      _tag: "Link",
      url: "mailto:" + address,
      title: Option.none(),
      content: [{ _tag: "Text", value: address }]
    })
    index = from
  }
  if (index < value.length) {
    out.push({ _tag: "Text", value: value.slice(index) })
  }
  return out
}

const nonEmpty = Option.liftPredicate((text: string) => text !== "")

// Lowering then raising the case folds a label as CommonMark matches it, so "ẞ" matches "SS".
const normalizeLabel = (label: string): string =>
  trim(label, " \t\n").replace(/[ \t\n]+/g, " ").toLowerCase().toUpperCase()

const countNewlines = (text: string): number => text.split("\n").length - 1

// The end of a bare link destination, or -1 when its parentheses are unbalanced.
const destinationEnd = (source: string, start: number): number => {
  let open = 0
  let end = start
  for (; end < source.length; end++) {
    const char = source[end]
    if (char === "\\" && reEscapable.test(source[end + 1] ?? "")) {
      end++
    } else if (char === "(") {
      // Bound repeated scans of nested destinations with a 32-level limit.
      if (++open > 32) {
        break
      }
    } else if (char === ")") {
      if (open === 0) {
        break
      }
      open--
    } else if (char <= " ") {
      break
    }
  }
  return open === 0 ? end : -1
}

const parse = (
  input: string,
  sourceLength: number,
  options: Options,
  tracker: ReturnType<typeof makeTracker> | undefined
): { readonly document: Markdown.Document; readonly problems: ReadonlyArray<Problem> } => {
  const problems: Array<Problem> = []
  const report = (type: keyof typeof guidance, line: number, column = 0) =>
    problems.push({ line, column, message: unsupported(type, line) })
  const reportTooDeep = (line: number, column: number) =>
    problems.push({
      line,
      column,
      message: `Markdown nested more than ${maxNesting} levels deep is not supported (line ${line}).`
    })
  let paddedCells = 0
  const definitions = new Map<string, LinkTarget>()
  let referenceBudget = Math.max(sourceLength, minReferenceBudget)
  // Inline wrapper depths, so each wrap checks only its direct children.
  const depths = new Map<RawInline, number>()
  const footnotes = new Set<string>()

  const lines = input.replace(/\0/g, replacementCharacter).split(/\r\n|\n|\r/)
  if (lines.at(-1) === "") {
    lines.pop()
  }
  const makeBlock = (
    type: BlockType,
    parent: BlockNode | undefined,
    line: number
  ): BlockNode => ({
    type,
    parent,
    children: [],
    open: true,
    depth: parent === undefined ? 0 : parent.depth + (isContainer(type) ? 1 : 0),
    line,
    text: "",
    lastLine: "",
    level: 1,
    fenced: false,
    fenceLength: 0,
    fenceChar: "",
    fenceOffset: 0,
    info: "",
    ordered: false,
    start: null,
    delimiter: "",
    loose: false,
    lastLineBlank: false,
    lastLineChecked: false,
    markerOffset: 0,
    padding: 0,
    leaf: false,
    name: "",
    label: undefined,
    attributes: {},
    header: [],
    rows: [],
    alignments: [],
    definitions: "",
    source: "",
    closing: undefined,
    problem: undefined
  })
  const document = makeBlock("document", undefined, 1)
  let tip: BlockNode | undefined = document
  let oldTip: BlockNode = document
  let lastMatched: BlockNode = document
  let allClosed = true
  // Outermost island to close if the comment cannot consume this line's fence.
  let deferredIsland: BlockNode | undefined
  let line = ""
  let lineNumber = 0
  let offset = 0
  let column = 0
  let nextNonspace = -1
  let nextNonspaceColumn = 0
  let indent = 0
  let indented = false
  let blank = false
  let partialTab = false

  const current = (): BlockNode => tip ?? document
  const findNextNonspace = () => {
    // The next nonspace column stays valid while consuming this whitespace run.
    if (offset <= nextNonspace) {
      indent = nextNonspaceColumn - column
      indented = indent >= 4
      return
    }
    let i = offset
    let columns = column
    for (; isSpaceOrTab(line[i]); i++) {
      columns += line[i] === " " ? 1 : 4 - (columns % 4)
    }
    blank = i >= line.length
    nextNonspace = i
    nextNonspaceColumn = columns
    indent = columns - column
    indented = indent >= 4
  }
  const advanceNextNonspace = () => {
    offset = nextNonspace
    column = nextNonspaceColumn
    partialTab = false
  }
  const advanceOffset = (count: number, columns: boolean) => {
    while (count > 0 && offset < line.length) {
      if (line[offset] === "\t") {
        const toTab = 4 - (column % 4)
        if (columns) {
          partialTab = toTab > count
          const advance = Math.min(count, toTab)
          column += advance
          offset += partialTab ? 0 : 1
          count -= advance
        } else {
          partialTab = false
          column += toTab
          offset += 1
          count -= 1
        }
      } else {
        partialTab = false
        offset += 1
        column += 1
        count -= 1
      }
    }
  }
  const advanceToEnd = () => {
    offset = line.length
    partialTab = false
  }
  const rest = () => line.slice(nextNonspace)
  const addLine = () => {
    const block = current()
    let padding = ""
    if (partialTab) {
      offset += 1
      padding = " ".repeat(4 - (column % 4))
    }
    block.lastLine = padding + line.slice(offset)
    block.text += block.lastLine + "\n"
    if (block.type === "paragraph") {
      tracker?.addLine(nextNonspace)
    }
  }
  const canContain = (parent: BlockNode, type: BlockType) =>
    parent.type === "list"
      ? type === "item"
      : isContainer(parent.type) && !parent.leaf && type !== "item"
  const acceptsLines = (type: BlockType) => type === "paragraph" || type === "code"

  const remove = (block: BlockNode) => {
    const siblings = block.parent?.children ?? []
    siblings.splice(siblings.lastIndexOf(block), 1)
  }

  const stripDefinition = (block: BlockNode, consumed: string) => {
    block.line += countNewlines(consumed)
    block.text = block.text.slice(consumed.length)
    if (block.text === "") {
      block.lastLine = ""
    }
  }
  const stripDefinitions = (block: BlockNode) => {
    for (;;) {
      const footnote = reFootnoteDefinition.exec(block.text)
      if (footnote !== null) {
        footnotes.add(normalizeLabel(footnote[1]))
        report("footnoteDefinition", block.line)
        block.definitions += footnote[0]
        tracker?.addFootnote(block)
        stripDefinition(block, footnote[0])
        continue
      }
      const definition = reDefinition.exec(block.text)
      if (
        definition === null || isBlank(definition[1]) ||
        (definition[3] !== undefined && destinationEnd(definition[3], 0) !== definition[3].length)
      ) {
        return
      }
      const label = normalizeLabel(definition[1])
      if (!definitions.has(label)) {
        definitions.set(label, {
          url: unescape(definition[2] ?? definition[3]),
          title: definition[4] === undefined ? null : unescape(definition[4].slice(1, -1))
        })
      }
      stripDefinition(block, definition[0])
    }
  }
  const finalize = (block: BlockNode) => {
    block.open = false
    if (block.type === "paragraph") {
      stripDefinitions(block)
      if (isBlank(block.text) && block.definitions === "") {
        remove(block)
      }
    } else if (block.type === "comment") {
      remove(block)
    } else if (block.type === "code" && block.fenced) {
      const newline = block.text.indexOf("\n")
      block.info = unescape(block.text.slice(0, newline).trimStart())
      block.text = block.text.slice(newline + 1)
    } else if (block.type === "code") {
      const end = trimEnd(block.text, " \t\n").length
      block.text = block.text.slice(0, block.text.indexOf("\n", end) + 1)
    } else if (block.type === "list") {
      let tight = true
      for (let i = 0; i < block.children.length && tight; i++) {
        const item = block.children[i]
        if (i < block.children.length - 1 && endsWithBlankLine(item)) {
          tight = false
          break
        }
        for (let j = 0; j < item.children.length - 1; j++) {
          if (endsWithBlankLine(item.children[j])) {
            tight = false
            break
          }
        }
      }
      block.loose = !tight
    }
    tip = block.parent
  }
  const endsWithBlankLine = (block: BlockNode): boolean => {
    let curr: BlockNode | undefined = block
    while (curr !== undefined) {
      if (curr.lastLineBlank) {
        return true
      }
      if ((curr.type === "list" || curr.type === "item") && !curr.lastLineChecked) {
        curr.lastLineChecked = true
        curr = curr.children.at(-1)
      } else {
        break
      }
    }
    return false
  }
  const markLastLineBlank = (block: BlockNode, value: boolean) => {
    for (let curr: BlockNode | undefined = block; curr !== undefined; curr = curr.parent) {
      curr.lastLineBlank = value
    }
  }
  const addChild = (
    type: BlockType,
    fields?: Partial<BlockNode>,
    start = nextNonspace
  ): BlockNode => {
    while (!canContain(current(), type)) {
      finalize(current())
    }
    const parent = current()
    const child = Object.assign(makeBlock(type, parent, lineNumber), fields)
    parent.children.push(child)
    tracker?.open(child, start)
    tip = child
    return child
  }
  const closeUnmatched = () => {
    if (allClosed) {
      return
    }
    while (oldTip !== lastMatched) {
      const parent = oldTip.parent ?? document
      finalize(oldTip)
      oldTip = parent
    }
    allClosed = true
  }

  const full = (container: BlockNode): boolean => {
    if (container.depth < maxNesting) {
      return false
    }
    reportTooDeep(lineNumber, offset)
    return true
  }
  const atBlockquote = () => !indented && line[nextNonspace] === ">"
  const blockquoteMarker = (): boolean => {
    if (!atBlockquote()) {
      return false
    }
    advanceNextNonspace()
    advanceOffset(1, false)
    if (isSpaceOrTab(line[offset])) {
      advanceOffset(1, true)
    }
    return true
  }

  const MATCHED = 0
  const NO_MATCH = 1
  const CONSUMED = 2
  const closeDirective = (block: BlockNode, fence: string) => {
    for (let open = tip; open !== undefined && open !== block; open = tip) {
      finalize(open)
    }
    block.closing = fence
    tracker?.extend(block)
    finalize(block)
  }
  const closingFence = () => indented ? undefined : /^:{3,}(?=[ \t]*$)/.exec(rest())?.[0]
  const endComment = (comment: BlockNode): boolean => {
    const end = line.indexOf("-->", offset)
    if (end === -1) {
      return false
    }
    advanceOffset(end + 3 - offset, false)
    findNextNonspace()
    if (blank) {
      tracker?.extend(comment)
      finalize(comment)
    }
    return !blank
  }
  const continues = (block: BlockNode): number => {
    switch (block.type) {
      case "document":
      case "list":
        return MATCHED
      case "heading":
      case "thematicBreak":
        return NO_MATCH
      case "paragraph":
        return blank ? NO_MATCH : MATCHED
      case "blockquote":
        return blockquoteMarker() ? MATCHED : NO_MATCH
      case "item":
        if (blank) {
          if (block.children.length === 0) {
            return NO_MATCH
          }
          advanceNextNonspace()
        } else if (indent >= block.markerOffset + block.padding) {
          advanceOffset(block.markerOffset + block.padding, true)
        } else {
          return NO_MATCH
        }
        return MATCHED
      case "comment":
        return endComment(block) ? NO_MATCH : CONSUMED
      case "code":
        if (block.fenced) {
          const closing = indent <= 3 && line[nextNonspace] === block.fenceChar
            ? /^(?:`{3,}|~{3,})(?=[ \t]*$)/.exec(rest())
            : null
          if (closing !== null && closing[0].length >= block.fenceLength) {
            tracker?.extend(block)
            finalize(block)
            return CONSUMED
          }
          for (
            let i = block.fenceOffset;
            i > 0 && isSpaceOrTab(line[offset]);
            i--
          ) {
            advanceOffset(1, true)
          }
        } else if (indent >= 4) {
          advanceOffset(4, true)
        } else if (blank) {
          advanceNextNonspace()
        } else {
          return NO_MATCH
        }
        return MATCHED
      case "table": {
        if (blank || indented || startsBlock()) {
          return NO_MATCH
        }
        const cells = splitRow(rest())
        const padding = Math.max(0, block.header.length - cells.length)
        if (paddedCells + padding > maxPaddedCells) {
          problems.push({
            line: lineNumber,
            column: offset,
            message:
              `Markdown table rows missing more than ${maxPaddedCells} cells in total are not supported (line ${lineNumber}).`
          })
          return NO_MATCH
        }
        paddedCells += padding
        block.rows.push(cells)
        return CONSUMED
      }
      case "directive": {
        if (block.leaf) {
          return NO_MATCH
        }
        const fence = closingFence()
        if (fence === undefined || fence.length < block.fenceLength) {
          return MATCHED
        }
        if (current().type === "comment") {
          deferredIsland ??= block
          return MATCHED
        }
        closeDirective(block, fence)
        return CONSUMED
      }
    }
  }

  const parseListMarker = (container: BlockNode): ListMarker | null => {
    const text = rest()
    const bullet = /^[*+-]/.exec(text)
    const ordered = bullet === null ? /^(\d{1,9})([.)])/.exec(text) : null
    const marker = bullet ?? ordered
    if (
      marker === null ||
      (ordered !== null && container.type === "paragraph" && ordered[1] !== "1")
    ) {
      return null
    }
    const after = line[nextNonspace + marker[0].length]
    if (after !== undefined && !isSpaceOrTab(after)) {
      return null
    }
    if (
      container.type === "paragraph" &&
      isBlank(line.slice(nextNonspace + marker[0].length))
    ) {
      return null
    }
    return {
      ordered: ordered !== null,
      start: ordered === null ? null : parseInt(ordered[1], 10),
      delimiter: marker[0].slice(-1),
      width: marker[0].length
    }
  }

  const NONE = 0
  const CONTAINER = 1
  const LEAF = 2
  const LEAF_CONSUMED = 3
  const starts: ReadonlyArray<(container: BlockNode) => number> = [
    (container) => {
      if (!atBlockquote() || full(container)) {
        return NONE
      }
      blockquoteMarker()
      closeUnmatched()
      addChild("blockquote")
      return CONTAINER
    },
    () => {
      const match = indented ? null : /^(#{1,6})(?:[ \t]+|$)/.exec(rest())
      if (match === null) {
        return NONE
      }
      advanceNextNonspace()
      advanceOffset(match[0].length, false)
      closeUnmatched()
      const text = line.slice(offset)
      // A closing sequence is a run of `#` that follows a space or stands alone.
      const closed = trimEnd(text, " \t")
      const opened = trimEnd(closed, "#")
      addChild("heading", {
        level: match[1].length as Markdown.HeadingLevel
      }).text = opened.length < closed.length && (opened === "" || isSpaceOrTab(opened.at(-1)))
        ? trimEnd(opened, " \t")
        : text
      advanceToEnd()
      return LEAF
    },
    () => {
      const match = indented ? null : /^`{3,}(?!.*`)|^~{3,}/.exec(rest())
      if (match === null) {
        return NONE
      }
      closeUnmatched()
      addChild("code", {
        fenced: true,
        fenceLength: match[0].length,
        fenceChar: match[0][0],
        fenceOffset: indent
      })
      advanceNextNonspace()
      advanceOffset(match[0].length, false)
      return LEAF
    },
    () => {
      if (indented || !line.startsWith("<!--", nextNonspace)) {
        return NONE
      }
      closeUnmatched()
      const comment = addChild("comment")
      advanceNextNonspace()
      advanceOffset(2, false)
      if (!endComment(comment)) {
        return LEAF_CONSUMED
      }
      finalize(comment)
      return CONTAINER
    },
    () => {
      if (!indented && reHtmlBlock.test(rest())) {
        report("html", lineNumber)
      }
      return NONE
    },
    (container) => {
      const match = indented || container.type !== "paragraph"
        ? null
        : /^(?:=+|-+)[ \t]*$/.exec(rest())
      if (match === null) {
        return NONE
      }
      closeUnmatched()
      stripDefinitions(container)
      if (isBlank(container.text)) {
        return NONE
      }
      container.type = "heading"
      container.level = match[0][0] === "=" ? 1 : 2
      advanceToEnd()
      return LEAF
    },
    () => {
      if (indented || !reThematicBreak.test(rest())) {
        return NONE
      }
      closeUnmatched()
      addChild("thematicBreak")
      advanceToEnd()
      return LEAF
    },
    (container) => {
      const marker = indented ? null : parseListMarker(container)
      if (marker === null || full(container)) {
        return NONE
      }
      const markerOffset = indent
      advanceNextNonspace()
      advanceOffset(marker.width, true)
      const startColumn = column
      const startOffset = offset
      let spaces = 0
      do {
        advanceOffset(1, true)
        spaces = column - startColumn
      } while (spaces < 5 && isSpaceOrTab(line[offset]))
      let padding = marker.width + spaces
      if (spaces >= 5 || spaces < 1 || offset >= line.length) {
        padding = marker.width + 1
        column = startColumn
        offset = startOffset
        if (isSpaceOrTab(line[offset])) {
          advanceOffset(1, true)
        }
      }
      closeUnmatched()
      const list = current()
      if (
        list.type !== "list" || list.ordered !== marker.ordered ||
        list.delimiter !== marker.delimiter
      ) {
        addChild("list", {
          ordered: marker.ordered,
          start: marker.start,
          delimiter: marker.delimiter
        })
      }
      addChild("item", { markerOffset, padding })
      return CONTAINER
    },
    (container) => {
      // Close a deferred island even if a list or quote ended the comment.
      // Otherwise, a fence after `-->` closes only directly enclosing islands.
      const fence = closingFence()
      if (fence === undefined) {
        return NONE
      }
      let island = deferredIsland
      for (
        let block = island === undefined ? container : undefined;
        block?.type === "directive";
        block = block.parent
      ) {
        if (fence.length >= block.fenceLength) {
          island = block
        }
      }
      if (island === undefined) {
        return NONE
      }
      closeUnmatched()
      closeDirective(island, fence)
      return LEAF_CONSUMED
    },
    (container) => {
      const match = indented ? null : reDirective.exec(rest())
      const leaf = match?.[1].length === 2
      if (match === null || (!leaf && full(container))) {
        return NONE
      }
      closeUnmatched()
      const attributes = parseAttributes(match[4])
      addChild("directive", {
        leaf,
        fenceLength: match[1].length,
        name: match[2],
        label: leaf && match[3] === "" ? undefined : match[3],
        attributes: attributes ?? {},
        source: rest().trimEnd(),
        problem: attributes === undefined
          ? malformedAttributes(match[4], "island", match[2], lineNumber)
          : undefined
      })
      advanceToEnd()
      return leaf ? LEAF : CONTAINER
    },
    (container) => {
      if (
        indented || container.type !== "paragraph" ||
        !reDelimiterRow.test(rest())
      ) {
        return NONE
      }
      const header = splitRow(container.lastLine)
      const delimiters = splitRow(rest())
      if (header.length !== delimiters.length) {
        return NONE
      }
      const paragraphLines = container.text.slice(0, -1).split("\n")
      closeUnmatched()
      container.text = paragraphLines.slice(0, -1).map((text) => text + "\n")
        .join("")
      const headerLine = container.line + paragraphLines.length - 1
      finalize(container)
      addChild("table", {
        line: headerLine,
        header,
        alignments: delimiters.map((cell) =>
          cell.startsWith(":")
            ? cell.endsWith(":") ? "Center" : "Left"
            : cell.endsWith(":")
            ? "Right"
            : "None"
        )
      })
      return LEAF_CONSUMED
    },
    () => {
      if (!indented || current().type === "paragraph" || blank) {
        return NONE
      }
      // The indentation is the syntax of this block, so its position includes it.
      const start = offset
      advanceOffset(4, true)
      closeUnmatched()
      addChild("code", undefined, start)
      return LEAF
    }
  ]
  const startsBlock = () => {
    const text = rest()
    return !indented &&
      (/^(?:>|#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|[*+-](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/
        .test(text) ||
        reThematicBreak.test(text) ||
        reDirective.test(text) ||
        reHtmlBlock.test(text))
  }

  for (const source of lines) {
    tracker?.endLine(tip, blank)
    tracker?.startLine(source)
    line = source
    lineNumber++
    offset = 0
    column = 0
    nextNonspace = -1
    blank = false
    partialTab = false
    oldTip = current()
    deferredIsland = undefined
    let container = document
    let consumed = false
    for (
      let child = container.children.at(-1);
      child?.open;
      child = container.children.at(-1)
    ) {
      findNextNonspace()
      const result = continues(child)
      if (result === CONSUMED) {
        consumed = true
      }
      if (result !== MATCHED) {
        break
      }
      container = child
    }
    if (consumed) {
      continue
    }
    allClosed = container === oldTip
    lastMatched = container
    let matchedLeaf = container.type !== "paragraph" &&
      acceptsLines(container.type)
    while (!matchedLeaf) {
      findNextNonspace()
      let result = NONE
      for (const start of starts) {
        result = blank ? NONE : start(container)
        if (result !== NONE) {
          break
        }
      }
      if (result === NONE) {
        break
      }
      container = current()
      matchedLeaf = result >= LEAF
      consumed = result === LEAF_CONSUMED
    }
    if (consumed) {
      continue
    }
    if (!allClosed && !blank && current().type === "paragraph") {
      addLine()
    } else {
      closeUnmatched()
      if (blank && container.children.length > 0) {
        container.children.at(-1)!.lastLineBlank = true
      }
      const containerType = container.type
      // Blank lines inside block quotes, fenced code, islands, or empty item headers do not loosen enclosing lists.
      const isLastLineBlank = blank && !(
        containerType === "blockquote" ||
        containerType === "directive" ||
        (containerType === "code" && container.fenced) ||
        (containerType === "item" && container.children.length === 0 && container.line === lineNumber)
      )
      markLastLineBlank(container, isLastLineBlank)
      if (acceptsLines(container.type)) {
        addLine()
      } else if (offset < line.length && !blank) {
        addChild("paragraph")
        advanceNextNonspace()
        addLine()
      }
    }
  }
  tracker?.endLine(tip, blank)
  for (let open = tip; open !== undefined; open = tip) {
    finalize(open)
  }

  const literalLinks = new WeakSet<RawInline>()
  const withoutLiteralLinks = (
    nodes: ReadonlyArray<RawInline>
  ): Array<RawInline> =>
    nodes.flatMap((node): Array<RawInline> =>
      !("content" in node)
        ? [node]
        : literalLinks.has(node)
        ? node.content
        : [{ ...node, content: withoutLiteralLinks(node.content) }]
    )

  const parseInlines = (
    subject: string,
    startLine: number,
    blockDepth: number,
    paragraph = false
  ): Array<RawInline> => {
    const nodes: Array<RawInline> = []
    const nest = (
      content: ReadonlyArray<RawInline>,
      index: number,
      start = 0
    ): number | undefined => {
      let depth = 1
      for (let i = start; i < content.length; i++) {
        depth = Math.max(depth, 1 + (depths.get(content[i]) ?? 0))
      }
      if (blockDepth + depth <= maxNesting) {
        return depth
      }
      reportTooDeep(lineAt(index), index)
      return undefined
    }
    let pos = 0
    let delimiters: Delimiter | null = null
    let brackets: Bracket | null = null
    let hardBreak = false
    // Index newlines once to avoid rescanning the prefix for each diagnostic.
    let newlines: Array<number> | undefined
    const lineAt = (index: number) => {
      newlines ??= Array.from(subject.matchAll(/\n/g), (found) => found.index)
      let low = 0
      let high = newlines.length
      while (low < high) {
        const middle = (low + high) >> 1
        if (newlines[middle] < index) {
          low = middle + 1
        } else {
          high = middle
        }
      }
      return startLine + low
    }
    // Callers move forward, so cached matches remain valid until passed; misses remain valid.
    const sought: Record<string, number> = {}
    const seek = (needle: string, from: number): number => {
      const found = sought[needle] ?? -2
      return found === -1 || found >= from ? found : (sought[needle] = subject.indexOf(needle, from))
    }
    const execAt = (pattern: RegExp, index: number) => {
      pattern.lastIndex = index
      return pattern.exec(subject)
    }
    // Cache each unquoted position's block end (or -1) to avoid rescanning overlapping blocks.
    const attributeEnds = new Map<number, number>()
    const attributesEnd = (start: number): number => {
      const scanned: Array<number> = []
      let at = start + 1
      let end = attributeEnds.get(at)
      while (end === undefined) {
        scanned.push(at)
        const char = subject[at]
        if (char === "\"" || char === "'") {
          do {
            at++
          } while (at < subject.length && subject[at] !== char && subject[at] !== "\n")
        }
        if (char === "}") {
          end = at + 1
        } else if (at >= subject.length || subject[at] === "\n") {
          end = -1
        } else {
          end = attributeEnds.get(++at)
        }
      }
      for (const position of scanned) {
        attributeEnds.set(position, end)
      }
      return end
    }
    // With an unclosed quote, stop at the first `}` so `parseAttributes` can report the error.
    const islandAttributes = (start: number): string | undefined => {
      if (subject[start] !== "{") {
        return undefined
      }
      let end = attributesEnd(start)
      if (end === -1) {
        const brace = seek("}", start)
        const newline = seek("\n", start)
        if (brace === -1 || (newline !== -1 && newline < brace)) {
          return undefined
        }
        end = brace + 1
      }
      return subject.slice(start, end)
    }
    const disallowed = (url: string, index: number): boolean => {
      if (isAllowedUrl(url)) {
        return false
      }
      const line = lineAt(index)
      problems.push({ line, column: index, message: unsupportedUrl(url, line) })
      return true
    }
    let hasLiteral = false
    // The start of the last backtick run of each length, found on first use.
    let lastRuns: Map<number, number> | undefined
    // Links cannot nest: a link opener before the opener of the last link is inactive.
    let linkEnd = -1
    // Open inline island labels.
    let islands = 0
    // Candidates at or before this index share an already rejected domain suffix.
    let rejectedDomain = -1
    const text = (value: string, literal = false): RawText => {
      const node: RawText = literal ? { _tag: "Text", value, literal } : { _tag: "Text", value }
      hasLiteral ||= literal
      nodes.push(node)
      return node
    }
    const match = (pattern: RegExp) => {
      const result = pattern.exec(subject.slice(pos))
      if (result !== null) {
        pos += result[0].length
      }
      return result
    }
    const removeDelimiter = (delimiter: Delimiter) => {
      if (delimiter.previous !== null) {
        delimiter.previous.next = delimiter.next
      }
      if (delimiter.next === null) {
        delimiters = delimiter.previous
      } else {
        delimiter.next.previous = delimiter.previous
      }
    }

    const delimiterRun = (char: string) => {
      const start = pos
      while (subject[pos] === char) {
        pos++
      }
      const count = pos - start
      const previousCode = subject.charCodeAt(start - 1)
      const before = start === 0
        ? "\n"
        : previousCode >= 0xdc00 && previousCode <= 0xdfff
        ? subject.slice(start - 2, start)
        : subject[start - 1]
      const after = pos >= subject.length
        ? "\n"
        : String.fromCodePoint(subject.codePointAt(pos) ?? 0)
      const afterSpace = /^\s/.test(after)
      const beforeSpace = /^\s/.test(before)
      const afterPunctuation = rePunctuation.test(after)
      const beforePunctuation = rePunctuation.test(before)
      const left = !afterSpace &&
        (!afterPunctuation || beforeSpace || beforePunctuation)
      const right = !beforeSpace &&
        (!beforePunctuation || afterSpace || afterPunctuation)
      const node = text(subject.slice(start, pos))
      if (char === "~" && count > 2) {
        return
      }
      const delimiter: Delimiter = {
        char,
        count,
        original: count,
        node,
        index: start,
        previous: delimiters,
        next: null,
        canOpen: char === "_" ? left && (!right || beforePunctuation) : left,
        canClose: char === "_" ? right && (!left || afterPunctuation) : right
      }
      if (delimiter.previous !== null) {
        delimiter.previous.next = delimiter
      }
      delimiters = delimiter
    }

    // Resolves the delimiters above `bottom`, whose nodes all sit at or after `base`.
    const processEmphasis = (bottom: Delimiter | null, base: number) => {
      // Without this, the walk below would cross every delimiter under `bottom`.
      if (delimiters === bottom) {
        return
      }
      // Restore nodes up to each closer so wrapping only splices the end of the array.
      const pending = nodes.splice(base)
      let read = 0
      const openersBottom: Record<string, Delimiter | null> = {}
      let closer: Delimiter | null = delimiters
      while (closer !== null && closer.previous !== bottom) {
        closer = closer.previous
      }
      while (closer !== null) {
        if (!closer.canClose) {
          closer = closer.next
          continue
        }
        const key = closer.char + (closer.canOpen ? "o" : "c") +
          (closer.original % 3)
        const stop = Object.hasOwn(openersBottom, key)
          ? openersBottom[key]
          : bottom
        let opener = closer.previous
        let found = false
        for (
          ;
          opener !== null && opener !== bottom && opener !== stop;
          opener = opener.previous
        ) {
          const oddMatch = (closer.canOpen || opener.canClose) &&
            closer.original % 3 !== 0 &&
            (opener.original + closer.original) % 3 === 0
          const sameLength = closer.char !== "~" ||
            opener.count === closer.count
          if (
            opener.char === closer.char && opener.canOpen && !oddMatch &&
            sameLength
          ) {
            found = true
            break
          }
        }
        const currentCloser: Delimiter = closer
        if (found) {
          while (pending[read] !== closer.node) {
            nodes.push(pending[read++])
          }
        }
        const from = found && opener !== null ? nodes.lastIndexOf(opener.node) : -1
        const depth = from === -1 ? undefined : nest(nodes, closer.index, from + 1)
        if (opener !== null && depth !== undefined) {
          const used = closer.char === "~"
            ? closer.count
            : closer.count >= 2 && opener.count >= 2
            ? 2
            : 1
          opener.count -= used
          closer.count -= used
          opener.node.value = opener.node.value.slice(used)
          closer.node.value = closer.node.value.slice(used)
          const content = nodes.splice(from + 1)
          const wrapper: RawInline = {
            _tag: closer.char === "~"
              ? "Strikethrough"
              : used === 2
              ? "Strong"
              : "Emphasis",
            content
          }
          depths.set(wrapper, depth)
          nodes.push(wrapper)
          while (closer.previous !== null && closer.previous !== opener) {
            removeDelimiter(closer.previous)
          }
          if (opener.count === 0) {
            removeDelimiter(opener)
          }
          if (closer.count === 0) {
            removeDelimiter(closer)
            closer = closer.next
          }
        } else {
          closer = closer.next
          openersBottom[key] = currentCloser.previous
          if (!currentCloser.canOpen) {
            removeDelimiter(currentCloser)
          }
        }
      }
      for (
        let top = delimiters;
        top !== null && top !== bottom;
        top = delimiters
      ) {
        removeDelimiter(top)
      }
      while (read < pending.length) {
        nodes.push(pending[read++])
      }
    }

    const spaces = () => match(/^[ \t]*(?:\n[ \t]*)?/)
    const linkDestination = (): string | null => {
      if (subject[pos] === "<") {
        const result = match(/^<((?:[^<>\n\\]|\\.)*)>/)
        return result === null ? null : unescape(result[1])
      }
      const start = pos
      const end = destinationEnd(subject, start)
      if (end === -1 || (end === start && subject[end] !== ")")) {
        return null
      }
      pos = end
      return unescape(subject.slice(start, end))
    }
    const linkTitle = (): string | null => {
      const result = match(
        /^(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|\(((?:\\[\s\S]|[^()\\])*)\))/
      )
      return result === null
        ? null
        : unescape(result[1] ?? result[2] ?? result[3])
    }
    const inlineLink = (): LinkTarget | null => {
      const start = pos
      pos++
      spaces()
      const url = linkDestination()
      if (url !== null) {
        const beforeTitle = pos
        spaces()
        const title = pos > beforeTitle ? linkTitle() : null
        spaces()
        if (subject[pos] === ")") {
          pos++
          return { url, title }
        }
      }
      pos = start
      return null
    }

    const closeBracket = () => {
      pos++
      const opener = brackets
      if (opener === null) {
        text("]")
        return
      }
      brackets = opener.previous
      if (opener.island !== undefined) {
        islands--
        const attributes = islandAttributes(pos)
        pos += attributes?.length ?? 0
        const from = nodes.lastIndexOf(opener.node)
        processEmphasis(opener.previousDelimiter, from + 1)
        const content = nodes.splice(from + 1)
        nodes.pop()
        inlineIsland(opener.island, attributes, opener.index, content)
        return
      }
      if (!opener.image && opener.index < linkEnd) {
        text("]")
        return
      }
      const afterBracket = pos
      let target = subject[pos] === "(" ? inlineLink() : null
      if (target === null) {
        const label = match(/^\[(?:[^\\[\]]|\\[\s\S]){0,999}\]/)
        const reference = label !== null && label[0].length > 2
          ? label[0].slice(1, -1)
          : opener.bracketAfter
          ? null
          : subject.slice(opener.index + 1, afterBracket - 1)
        if (
          reference !== null && reference.startsWith("^") &&
          footnotes.has(normalizeLabel(reference.slice(1)))
        ) {
          report("footnoteReference", lineAt(opener.index), opener.index)
        } else {
          target = reference === null ? null : definitions.get(normalizeLabel(reference)) ?? null
          if (target === null) {
            pos = afterBracket
            text("]")
            return
          }
          referenceBudget -= target.url.length + (target.title?.length ?? 0)
          if (referenceBudget < 0) {
            const line = lineAt(opener.index)
            problems.push({
              line,
              column: opener.index,
              message: `Reference links expand to more text than the document allows (line ${line}).`
            })
            target = null
          }
        }
      }
      const rejected = target !== null && disallowed(target.url, opener.index)
      const from = nodes.lastIndexOf(opener.node)
      processEmphasis(opener.previousDelimiter, from + 1)
      const depth = target === null || rejected || opener.image ? 0 : nest(nodes, opener.index, from + 1)
      if (target === null || depth === undefined) {
        // A footnote, a reference past the budget, or a link nested too deep keeps its source as text.
        text(subject.slice(afterBracket - 1, pos), true)
      } else if (opener.image) {
        const alt = plainText(nodes.splice(from + 1))
        nodes.pop()
        if (!rejected) {
          nodes.push({ _tag: "Image", url: target.url, alt, title: Option.fromNullOr(target.title) })
        } else {
          text(alt, true)
        }
      } else if (rejected) {
        // Only the label stays, between empty literals in place of its delimiters.
        nodes[from] = text("", true)
      } else {
        const content = nodes.splice(from + 1)
        nodes.pop()
        const link: RawInline = {
          _tag: "Link",
          url: target.url,
          title: Option.fromNullOr(target.title),
          content: withoutLiteralLinks(content)
        }
        depths.set(link, depth)
        nodes.push(link)
      }
      if (!opener.image) {
        linkEnd = opener.index
      }
    }
    const openBracket = (image: boolean, island?: string) => {
      const index = pos
      const opening = island === undefined ? image ? "![" : "[" : `:${island}[`
      pos += opening.length
      const node = text(opening)
      if (brackets !== null) {
        brackets.bracketAfter = true
      }
      if (island !== undefined) {
        islands++
      }
      brackets = {
        node,
        previous: brackets,
        previousDelimiter: delimiters,
        index: image ? index + 1 : index,
        image,
        island,
        bracketAfter: false
      }
    }
    // Only a labelled island, with `content`, counts toward the nesting budget.
    const inlineIsland = (
      name: string,
      source: string | undefined,
      start: number,
      content?: Array<RawInline>
    ) => {
      const line = lineAt(start)
      const attributes = parseAttributes(source)
      const problem = attributes === undefined
        ? malformedAttributes(source, "inline island", name, line)
        : options.island?.(name, attributes, line, true)
      if (problem !== undefined) {
        problems.push({ line, column: start, message: problem })
      }
      const depth = problem !== undefined ? undefined : content === undefined ? 0 : nest(content, start)
      if (depth === undefined) {
        text(subject.slice(start, pos), true)
      } else {
        const island: RawInline = { _tag: "InlineIsland", name, attributes: attributes ?? {}, content: content ?? [] }
        depths.set(island, depth)
        nodes.push(island)
      }
    }

    const codeSpan = () => {
      const ticks = match(/^`+/)?.[0] ?? ""
      if (lastRuns === undefined) {
        lastRuns = new Map()
        for (const run of subject.matchAll(/`+/g)) {
          lastRuns.set(run[0].length, run.index)
        }
      }
      // Skip the scan if no matching closer remains.
      if ((lastRuns.get(ticks.length) ?? -1) < pos) {
        text(ticks)
        return
      }
      const closing = /`+/g
      closing.lastIndex = pos
      for (
        let found = closing.exec(subject);
        found !== null;
        found = closing.exec(subject)
      ) {
        if (found[0].length !== ticks.length) {
          continue
        }
        const value = subject.slice(pos, found.index).replace(/\n/g, " ")
        const padded = /^ [\s\S]* $/.test(value) && /[^ ]/.test(value)
        nodes.push({
          _tag: "InlineCode",
          value: padded ? value.slice(1, -1) : value
        })
        pos = closing.lastIndex
        return
      }
      text(ticks)
    }
    const angle = () => {
      const email = match(reEmailAutolink)
      if (email !== null) {
        nodes.push({
          _tag: "Link",
          url: "mailto:" + email[1],
          title: Option.none(),
          content: [{ _tag: "Text", value: email[1] }]
        })
        return
      }
      const start = pos
      const uri = match(reUriAutolink)
      if (uri !== null && disallowed(uri[1], start)) {
        text(uri[1], true)
        return
      }
      if (uri !== null) {
        nodes.push({
          _tag: "Link",
          url: uri[1],
          title: Option.none(),
          content: [{ _tag: "Text", value: uri[1] }]
        })
        return
      }
      if (subject.startsWith("<!--", pos)) {
        const end = seek("-->", pos + 2)
        if (end !== -1) {
          pos = end + 3
          return
        }
      }
      // Processing instructions, CDATA and declarations end at their first terminator.
      const through = (terminator: string, from: number) => {
        const found = seek(terminator, from)
        return found === -1 ? undefined : subject.slice(pos, found + terminator.length)
      }
      const html = subject[pos + 1] === "?"
        ? through("?>", pos + 2)
        : subject[pos + 1] !== "!"
        ? match(reHtmlTag)?.[0]
        : subject.startsWith("[CDATA[", pos + 2)
        ? through("]]>", pos + 9)
        : /[A-Za-z]/.test(subject[pos + 2] ?? "")
        ? through(">", pos + 2)
        : undefined
      if (html !== undefined) {
        pos = start + html.length
        report("html", lineAt(start), start)
        text(html, true)
        return
      }
      pos++
      text("<")
    }
    // Reject invalid domains before scanning bodies to avoid overlapping scans.
    const validDomain = (scheme: string, start: number, inIsland: boolean): boolean => {
      const www = scheme.length === 4
      const before = subject[start - scheme.length - 1]
      if (
        (before !== undefined && (www ? !reSpaceOrPunctuation.test(before) : /[A-Za-z]/.test(before))) ||
        subject[start] === "." || start - 1 <= rejectedDomain
      ) {
        return false
      }
      let domain = execAt(reDomain, start)?.[0] ?? ""
      // Trimming the body's trailing punctuation reaches the domain only when nothing else follows it.
      const trailing = inIsland ? reIslandTrailing : reTrailing
      if (execAt(trailing, start + domain.length) !== null) {
        domain = trimEnd(domain, "._")
      }
      // Underscores are forbidden in the last two domain segments; `www` adds none.
      const tail = domain.lastIndexOf(".", domain.lastIndexOf(".") - 1)
      if (domain !== "" && !domain.includes("_", tail + 1)) {
        return true
      }
      // A `www.` up to the second-to-last dot has the same last two segments.
      rejectedDomain = start + tail
      return false
    }
    const literalAutolink = () => {
      const inIsland = islands > 0
      const scheme = execAt(reScheme, pos)?.[0] ?? ""
      const start = pos + scheme.length
      if (!validDomain(scheme, start, inIsland)) {
        pos = start
        text(scheme)
        return
      }
      let end = start
      if (inIsland) {
        // Keeps nested `[...]` pairs and ends at the unmatched `]` that closes the label.
        for (let depth = 0; end < subject.length && !/[\s<]/.test(subject[end]); end++) {
          if (subject[end] === "[") {
            depth++
          } else if (subject[end] === "]" && depth-- === 0) {
            break
          }
        }
      } else {
        end = start + execAt(reAutolinkBody, start)![0].length
      }
      let opens = 0
      let closes = 0
      for (let i = start; i < end; i++) {
        opens += subject[i] === "(" ? 1 : 0
        closes += subject[i] === ")" ? 1 : 0
      }
      while (end > start) {
        const char = subject[end - 1]
        if (char === ")" && closes > opens) {
          closes--
          end--
        } else if (char === ";") {
          // Drops an entity reference, or the `;` alone.
          let entity = end - 1
          while (entity > start && /[A-Za-z0-9]/.test(subject[entity - 1])) {
            entity--
          }
          end = entity < end - 1 && entity > start && subject[entity - 1] === "&" ? entity - 1 : end - 1
        } else if (char !== ")" && !(inIsland && char === "]") && `!"&',.:<>?]*_~`.includes(char)) {
          end--
        } else {
          break
        }
      }
      const source = subject.slice(pos, end)
      pos = end
      const link: RawInline = {
        _tag: "Link",
        url: (scheme.length === 4 ? "http://" : "") + source,
        title: Option.none(),
        content: [{ _tag: "Text", value: source }]
      }
      nodes.push(link)
      literalLinks.add(link)
    }
    const string = () => {
      let value = execAt(reText, pos)?.[0]
      if (value === undefined) {
        literalAutolink()
        return
      }
      pos += value.length
      if (subject[pos] === "\n") {
        hardBreak = value.endsWith("  ")
        value = trimEnd(value, " \t")
      }
      text(value)
    }
    // A block island written inline, with a label, attributes or both.
    const misplacedIsland = (start: number) => {
      const found = execAt(reMisplacedIsland, start)
      if (found === null) {
        return null
      }
      const end = start + found[0].length
      const attributes = subject[end] === "{" ? attributesEnd(end) : -1
      return attributes === -1 && found[2] === undefined
        ? null
        : { name: found[1], source: attributes === -1 ? found[0] : subject.slice(start, attributes) }
    }
    const mistyped = (source: string, message: (line: number) => string) => {
      const line = lineAt(pos)
      problems.push({ line, column: pos, message: message(line) })
      pos += source.length
      text(source, true)
    }
    const colon = () => {
      const start = pos
      const island = execAt(reInlineIsland, start)
      if (island !== null) {
        const [source, name] = island
        const next = start + source.length
        if (subject[next] === "[") {
          openBracket(false, name)
          return
        }
        const attributes = islandAttributes(next)
        if (attributes !== undefined) {
          pos = next + attributes.length
          inlineIsland(name, attributes, start)
          return
        }
        let lineStart = start
        while (isSpaceOrTab(subject[lineStart - 1])) {
          lineStart--
        }
        if (
          paragraph && (lineStart === 0 || subject[lineStart - 1] === "\n") && execAt(reLineEnd, next) !== null
        ) {
          mistyped(
            source,
            (line) =>
              `A line holding only "${source}" looks like a mistyped island (line ${line}). Write \`::${name}\` for a block island, or \`${source}{}\` for an inline island.`
          )
          return
        }
      }
      const misplaced = reWordCharacter.test(subject[start - 1] ?? "") ? null : misplacedIsland(start)
      if (misplaced !== null) {
        mistyped(
          misplaced.source,
          (line) =>
            `Block island "${misplaced.name}" is not on its own line (line ${line}). Block islands must be on their own line; write \`${
              misplaced.source.replace(/^:+/, ":")
            }\` for an inline island.`
        )
        return
      }
      pos++
      text(":")
    }

    while (pos < subject.length) {
      const char = subject[pos]
      if (char === "\n") {
        pos++
        if (hardBreak) {
          nodes.push({ _tag: "HardBreak" })
        } else {
          text("\n")
        }
        hardBreak = false
        match(/^[ \t]*/)
      } else if (char === "\\") {
        pos++
        if (subject[pos] === "\n") {
          pos++
          nodes.push({ _tag: "HardBreak" })
          match(/^[ \t]*/)
        } else if (reEscapable.test(subject[pos] ?? "")) {
          const escaped = subject[pos++]
          text(escaped, escaped === "@")
        } else {
          text("\\")
        }
      } else if (char === "`") {
        codeSpan()
      } else if (char === "*" || char === "_" || char === "~") {
        delimiterRun(char)
      } else if (char === "[") {
        openBracket(false)
      } else if (char === "!" && subject[pos + 1] === "[") {
        openBracket(true)
      } else if (char === "]") {
        closeBracket()
      } else if (char === "<") {
        angle()
      } else if (char === "&") {
        const entity = match(reEntityHere)
        if (entity === null) {
          pos++
        }
        const decoded = entity === null ? "&" : decodeEntity(entity[0])
        text(decoded, decoded === "@")
      } else if (char === ":" && subject[pos - 1] !== ":") {
        colon()
      } else if (char === ":" || char === "!") {
        pos++
        text(char)
      } else {
        string()
      }
    }
    processEmphasis(null, 0)
    return hasLiteral ? tidy(tidy(nodes, true).flatMap(emails)) : tidy(nodes).flatMap(emails)
  }

  const content = (block: BlockNode, paragraph = false) => {
    const leading = /^[ \t\n]*/.exec(block.text)?.[0] ?? ""
    return parseInlines(
      trimEnd(block.text.slice(leading.length), " \t\n"),
      block.line + leading.split("\n").length - 1,
      block.depth,
      paragraph
    )
  }
  const row = (
    table: BlockNode,
    cells: ReadonlyArray<string>,
    line: number
  ): Markdown.TableRow => ({
    _tag: "TableRow",
    // As in GFM, the header's width pads short rows and drops excess cells.
    cells: table.header.map((_, column) => ({
      _tag: "TableCell",
      content: parseInlines(cells[column] ?? "", line, table.depth)
    }))
  })
  const toListItem = (item: BlockNode): Markdown.ListItem => {
    const first = item.children[0]
    const marker = first?.type === "paragraph" && first.definitions === ""
      ? /^\[([ \txX])\][ \t\n]+(?=\S)/.exec(first.text)
      : null
    if (marker !== null) {
      first.line += countNewlines(marker[0])
      first.text = first.text.slice(marker[0].length)
      tracker?.dropMarker(first, marker[0])
    }
    const node: Markdown.ListItem = {
      _tag: "ListItem",
      checked: marker === null ? Option.none() : Option.some(marker[1].toLowerCase() === "x"),
      blocks: item.children.flatMap(toBlock)
    }
    tracker?.placeBlock(node, item)
    return node
  }
  const literalParagraph = (value: string): Markdown.Block => ({
    _tag: "Paragraph",
    content: [{ _tag: "Text", value }]
  })
  const toBlock = (block: BlockNode): Markdown.Block | Array<Markdown.Block> => {
    const node = convert(block)
    if (!Array.isArray(node)) {
      tracker?.placeBlock(node, block)
    }
    return node
  }
  const convert = (block: BlockNode): Markdown.Block | Array<Markdown.Block> => {
    switch (block.type) {
      case "heading": {
        const heading: Markdown.Block = { _tag: "Heading", level: block.level, content: content(block) }
        if (block.definitions === "") {
          return heading
        }
        const definitions = literalParagraph(trimEnd(block.definitions, " \t\n"))
        tracker?.placeFootnotes(definitions, block)
        tracker?.placeBlock(heading, block)
        return [definitions, heading]
      }
      case "thematicBreak":
        return { _tag: "ThematicBreak" }
      case "blockquote":
        return { _tag: "Blockquote", blocks: block.children.flatMap(toBlock) }
      case "code": {
        const info = /^(\S*)\s*([\s\S]*)$/.exec(block.info)
        const language = info?.[1] ?? ""
        const meta = info?.[2] ?? ""
        return {
          _tag: "CodeBlock",
          language: nonEmpty(language),
          meta: nonEmpty(meta),
          value: block.text.replace(/\n$/, "")
        }
      }
      case "list": {
        const [first, ...others] = block.children.map(toListItem)
        return {
          _tag: "List",
          isOrdered: block.ordered,
          startNumber: Option.fromNullOr(block.start),
          isLoose: block.loose,
          items: [first, ...others]
        }
      }
      case "table":
        return {
          _tag: "Table",
          alignments: block.alignments,
          headerRow: row(block, block.header, block.line),
          bodyRows: block.rows.map((cells, index) => row(block, cells, block.line + 2 + index))
        }
      case "directive": {
        const problem = block.problem ??
          (block.leaf && block.label !== undefined
            ? unsupported("leaf directive label", block.line)
            : options.island?.(block.name, block.attributes, block.line, false))
        if (problem !== undefined) {
          problems.push({ line: block.line, column: 0, message: problem })
          const opening = literalParagraph(block.source)
          tracker?.placeText(opening, block, 0, block.source.length)
          const nodes = [opening, ...block.children.flatMap(toBlock)]
          if (block.closing !== undefined) {
            const closing = literalParagraph(block.closing)
            tracker?.placeText(closing, block, -block.closing.length, block.closing.length)
            nodes.push(closing)
          }
          return nodes
        }
        const label: Array<Markdown.Block> = []
        if (block.label !== undefined) {
          const node: Markdown.Block = {
            _tag: "Paragraph",
            content: parseInlines(block.label, block.line, block.depth)
          }
          tracker?.placeText(node, block, block.source.indexOf("[") + 1, block.label.length)
          label.push(node)
        }
        return {
          _tag: "Island",
          name: block.name,
          attributes: block.attributes,
          blocks: [...label, ...block.children.flatMap(toBlock)]
        }
      }
      default: {
        const inlines = content(block, true)
        if (block.definitions === "") {
          return { _tag: "Paragraph", content: inlines }
        }
        if (inlines.length === 0) {
          return literalParagraph(trimEnd(block.definitions, " \t\n"))
        }
        return { _tag: "Paragraph", content: tidy([{ _tag: "Text", value: block.definitions }, ...inlines]) }
      }
    }
  }
  const blocks = document.children.flatMap(toBlock)
  // One construct can be reported twice, such as an HTML block and its tags.
  const messages = new Set<string>()
  const unique = problems
    .sort((a, b) => a.line - b.line || a.column - b.column)
    .filter(({ message }) => {
      const seen = messages.has(message)
      messages.add(message)
      return !seen
    })
  return { document: { blocks }, problems: unique }
}

const stripBom = (source: string): string => source.charCodeAt(0) === 0xfeff ? source.slice(1) : source

const frontmatterFence = /^---[ \t]*$/

const splitFrontmatter = (
  source: string
): { readonly lines: Array<string>; readonly body: string } | undefined => {
  if (!source.startsWith("---")) {
    return undefined
  }
  const lines = source.split(/\r\n|\n|\r/)
  if (!frontmatterFence.test(lines[0])) {
    return undefined
  }
  const end = lines.findIndex((line, index) => index > 0 && frontmatterFence.test(line))
  if (end === -1) {
    return undefined
  }
  return {
    lines: lines.slice(1, end),
    body: "\n".repeat(end + 1) + lines.slice(end + 1).join("\n")
  }
}

/** @internal */
export const hasFrontmatter = (source: string): boolean => splitFrontmatter(stripBom(source)) !== undefined

const frontmatterEntry = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/

const unquote = (value: string): string =>
  value.length >= 2 && (value[0] === "\"" || value[0] === "'") &&
    value.endsWith(value[0])
    ? value.slice(1, -1)
    : value

const parseFrontmatterLines = (
  lines: ReadonlyArray<string>
): Result.Result<Readonly<Record<string, string>>, MarkdownParser.Problem> => {
  const values: Record<string, string> = {}
  for (let index = 0; index < lines.length; index++) {
    const text = lines[index]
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
    if (Object.hasOwn(values, entry[1])) {
      return Result.fail({
        line,
        message: `Duplicate frontmatter field "${entry[1]}" (line ${line}).`
      })
    }
    values[entry[1]] = unquote(entry[2].trim())
  }
  return Result.succeed(values)
}

const isStruct = (value: unknown): boolean => Schema.isSchema(value) && "fields" in value

const checkIslands = (islands: Markdown.IslandDefinitions | undefined, noun: string) => {
  if (islands === undefined) {
    return
  }
  for (const name in islands) {
    if (Object.hasOwn(islands, name) && !isStruct(islands[name])) {
      throw new Error(
        `${noun} "${name}" in the Markdown options must map to a Schema struct describing its attributes.`
      )
    }
  }
}

/** @internal */
export const checkOptions = (options: MarkdownParser.Options): void => {
  checkIslands(options.islands, "Island")
  checkIslands(options.inlineIslands, "Inline island")
  if (options.frontmatter !== undefined && !isStruct(options.frontmatter)) {
    throw new Error(
      "The `frontmatter` Markdown option must be a Schema struct describing the frontmatter fields."
    )
  }
}

const fieldName = (issue: SchemaIssue.Issue): string | undefined => {
  const first = issue._tag === "Composite" ? issue.issues[0] : issue
  return first._tag === "Pointer" && typeof first.path[0] === "string"
    ? first.path[0]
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

const fieldDecoders = new WeakMap<
  Markdown.IslandDefinition,
  (input: unknown) => Result.Result<unknown, Schema.SchemaError>
>()

const decodeFields = (
  schema: Markdown.IslandDefinition,
  values: Readonly<Record<string, unknown>>
): Result.Result<unknown, FieldProblem> => {
  for (const name in values) {
    if (Object.hasOwn(values, name) && !Object.prototype.propertyIsEnumerable.call(schema.fields, name)) {
      return Result.fail({ _tag: "Unknown", name, allowed: Object.keys(schema.fields) })
    }
  }
  let decode = fieldDecoders.get(schema)
  if (decode === undefined) {
    decode = Schema.decodeUnknownResult(schema)
    fieldDecoders.set(schema, decode)
  }
  const decoded = decode(values)
  if (Result.isSuccess(decoded)) {
    return Result.succeed(decoded.success)
  }
  return Result.fail({
    _tag: "Invalid",
    name: fieldName(decoded.failure.issue),
    detail: decoded.failure.message
  })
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

interface ParsedFrontmatter<A = unknown> {
  readonly decoded: A
  readonly raw: Readonly<Record<string, unknown>>
}

const parseFrontmatterBlock = (
  lines: ReadonlyArray<string>,
  parse: NonNullable<MarkdownParser.Options["parseFrontmatter"]>
): Result.Result<Readonly<Record<string, unknown>>, MarkdownParser.Problem> => {
  const fail = (message: string) => Result.fail({ line: 1, message: `Invalid frontmatter block: ${message}` })
  // The blank first line stands in for the opening fence, so reported line numbers match the source.
  const parsed = parse("\n" + lines.join("\n"))
  if (Result.isFailure(parsed)) return fail(parsed.failure.message)
  const values = parsed.success ?? {}
  return Predicate.isObject(values)
    ? Result.succeed(values as Readonly<Record<string, unknown>>)
    : fail("Expected a mapping of fields.")
}

const parseFrontmatter = (
  lines: ReadonlyArray<string>,
  schema: Markdown.IslandDefinition,
  parse: MarkdownParser.Options["parseFrontmatter"]
): Result.Result<ParsedFrontmatter, MarkdownParser.Problem> =>
  Result.flatMap(
    parse === undefined ? parseFrontmatterLines(lines) : parseFrontmatterBlock(lines, parse),
    (values) =>
      Result.mapBoth(decodeFields(schema, values), {
        onSuccess: (decoded) => ({ decoded, raw: values }),
        onFailure: (problem) => {
          // The first field is on line 2; without a match this is the opening fence, line 1.
          const line = lines.findIndex((text) => text.startsWith(`${problem.name}:`)) + 2
          return {
            line,
            message: problem._tag === "Unknown"
              ? `Unknown frontmatter field "${problem.name}" (line ${line}). ${allowedText(problem.allowed, "fields")}`
              : `Invalid frontmatter (line ${line}). ${problem.detail}`
          }
        }
      })
  )

/** @internal */
export const parseDocument = <
  F extends Markdown.IslandDefinition | undefined = undefined
>(
  input: string,
  options: MarkdownParser.Options<F> = {}
): {
  readonly document: Markdown.Document
  readonly frontmatter: ParsedFrontmatter<Schema.Schema.Type<F>> | undefined
  readonly problems: ReadonlyArray<MarkdownParser.Problem>
} => {
  checkOptions(options)
  const { frontmatter: schema, inlineIslands, islands, positions } = options
  const source = stripBom(input)
  const split = splitFrontmatter(source)
  const problems: Array<MarkdownParser.Problem> = []
  let frontmatter: ParsedFrontmatter<Schema.Schema.Type<F>> | undefined
  let body = source
  if (split !== undefined) {
    if (schema === undefined) {
      problems.push({ line: 1, message: unsupported("yaml", 1) })
    } else {
      body = split.body
      const result = parseFrontmatter(split.lines, schema, options.parseFrontmatter)
      if (Result.isSuccess(result)) {
        frontmatter = result.success as ParsedFrontmatter<Schema.Schema.Type<F>>
      } else {
        problems.push(result.failure)
      }
    }
  }
  const parsed = parse(body, input.length, {
    island: islands === undefined && inlineIslands === undefined
      ? undefined
      : islandCheck(islands ?? {}, inlineIslands ?? {})
  }, positions === true ? makeTracker(input) : undefined)
  for (const { line, message } of parsed.problems) {
    problems.push({ line, message })
  }
  return { document: parsed.document, frontmatter, problems }
}
