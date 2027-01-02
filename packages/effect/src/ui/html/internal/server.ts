/**
 * Server HTML: the tree, the head tags and the `<html>` / `<body>` attributes
 * as escaped strings.
 */
import type { ServerSink } from "../../internal/services.ts"
import * as View from "../../View.ts"
import * as Head from "../HtmlHead.ts"
import * as elements from "./elements.ts"
import * as headAttributes from "./headAttributes.ts"
import * as markers from "./markers.ts"
import * as url from "./url.ts"

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

const voidTags: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr"
])

/**
 * HTML elements whose content the HTML parser reads as text: escaped text
 * (`textarea`, `title`) or raw text. Markers or tags inside them would become
 * part of the text, so the server writes only their text. These rules do not
 * apply to elements in the SVG or MathML namespace.
 *
 * @internal
 */
export const textOnlyTags: ReadonlySet<string> = new Set([
  "textarea",
  "title",
  "script",
  "style",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript"
])

const escapedTextTags: ReadonlySet<string> = new Set(["textarea", "title"])

/** Elements whose first newline the HTML parser drops. */
const newlineTags: ReadonlySet<string> = new Set(["pre", "textarea", "listing"])

// Child parsing contexts can differ from the parent element's namespace at integration points.
const HtmlContent = 0
const SvgContent = 1
const MathContent = 2
/** A MathML text integration point: HTML content, but `mglyph` and `malignmark` stay MathML. */
const MathText = 3
/** An `annotation-xml` that isn't an HTML integration point: MathML content, but `svg` is SVG. */
const Annotation = 4

/**
 * Resolve an element's namespace from its parent's child parsing context.
 * `name` must be ASCII lowercase, matching the HTML parser's tag names.
 */
const namespaceOf = (content: number, name: string): number => {
  if (content === SvgContent || content === MathContent) return content
  if (content === Annotation) return name === "svg" ? SvgContent : MathContent
  if (content === MathText && (name === "mglyph" || name === "malignmark")) return MathContent
  return name === "svg" ? SvgContent : name === "math" ? MathContent : HtmlContent
}

/** Child parsing context for an SVG or MathML element. `name` must be ASCII lowercase. */
const foreignContent = (
  namespace: number,
  name: string,
  attrs: Readonly<Record<string, string>>
): number => {
  if (namespace === SvgContent) {
    return name === "foreignobject" || name === "desc" || name === "title" ? HtmlContent : SvgContent
  }
  switch (name) {
    case "mi":
    case "mo":
    case "mn":
    case "ms":
    case "mtext":
      return MathText
    case "annotation-xml": {
      let encoding = ""
      for (const key in attrs) {
        if (elements.attributeName(key, false) === "encoding") encoding = elements.asciiLower(attrs[key]!)
      }
      return encoding === "text/html" || encoding === "application/xhtml+xml" ? HtmlContent : Annotation
    }
  }
  return MathContent
}

// Most text and values need no escaping, and are returned as they are without a replace.
const textSpecial = /[&<>]/
const attributeSpecial = /[&"<>]/

const escapeText = (text: string): string =>
  textSpecial.test(text)
    ? text.replace(/[&<>]/g, (char) => char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;")
    : text

/** @internal */
export const escapeAttribute = (value: string): string =>
  attributeSpecial.test(value)
    ? value.replace(
      /[&"<>]/g,
      (char) =>
        char === "&"
          ? "&amp;"
          : char === "\""
          ? "&quot;"
          : char === "<"
          ? "&lt;"
          : "&gt;"
    )
    : value

/**
 * An element's attributes, with its controlled properties written as the
 * attributes that give the same initial state. Other properties are set when
 * the client adopts the element.
 */
const elementAttributes = (
  tag: string,
  attrs: Readonly<Record<string, string>>,
  props: Readonly<Record<string, unknown>>,
  svg: boolean
): Map<string, string> => {
  const out = new Map<string, string>()
  for (const [name, value] of Object.entries(attrs)) {
    const normalized = elements.attributeName(name, svg)
    if (normalized === undefined) continue
    if (url.blockedAttribute(tag, normalized, value)) out.delete(normalized)
    else out.set(normalized, value)
  }
  if (elements.isCustomTag(tag)) return out
  for (const [name, value] of Object.entries(props)) {
    switch (name) {
      case "value":
        if (tag !== "textarea" && tag !== "select" && value !== undefined) {
          out.set("value", String(value))
        }
        break
      case "checked":
      case "selected":
      case "open":
        // Only `true`: a modal dialog's `"modal"` has no attribute, so it renders closed until hydration.
        if (value === true) out.set(name, "")
        else out.delete(name)
        break
      default:
        if (url.blockedProperty(tag, name, value)) {
          out.delete(name.toLowerCase())
        }
    }
  }
  return out
}

const written = (attributes: Map<string, string>): string => {
  let out = ""
  for (const [name, value] of attributes) {
    out += value === "" ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`
  }
  return out
}

/** An option's implicit value is its text with ASCII whitespace stripped and collapsed. */
const optionValue = (text: string): string => text.replace(/[\t\n\f\r ]+/g, " ").replace(/^ | $/g, "")

/**
 * The text of a text-only element. A textarea with no children shows its
 * value. Raw text that could end the element early is left out; the client
 * builds the children anyway.
 */
const textContent = (tag: string, text: string): string => {
  if (escapedTextTags.has(tag)) return escapeText(text)
  return new RegExp(`</${tag}|<!--`, "i").test(text) ? "" : text
}

/**
 * An element's attributes as HTML, for one with no property and no alias among its attribute names, as
 * most are. `undefined` for any other: `elementAttributes` writes those.
 */
const plainAttributes = (
  tag: string,
  attrs: Readonly<Record<string, string>>,
  props: Readonly<Record<string, unknown>>,
  svg: boolean
): string | undefined => {
  if (props !== View.noFields) {
    for (const _ in props) return undefined
  }
  if (tag === "option") return undefined
  if (attrs === View.noFields) return ""
  let out = ""
  for (const name in attrs) {
    if (elements.attributeName(name, svg) !== name) return undefined
    const value = attrs[name]!
    if (url.blockedAttribute(tag, name, value)) continue
    out += value === "" ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`
  }
  return out
}

/** The list of options being written, which `Frame` restores when an element that changes it closes. */
interface ControlledSelect {
  /** One per select, its value cleared after the first match. Later markup could still hide a selected option. */
  readonly match: { value: string | undefined }
  /** Whether an optgroup is open. The list skips one nested in another. */
  readonly grouped: boolean
}

/** Follow the HTML list of options. A nested select starts its own list and void elements skip children. */
const optionList = (select: ControlledSelect, name: string): ControlledSelect | undefined => {
  switch (name) {
    case "option":
    case "datalist":
    case "selectedcontent":
    case "template":
      return undefined
    case "optgroup":
      return select.grouped ? undefined : { match: select.match, grouped: true }
  }
  return select
}

/**
 * An open element whose end needs more than its closing tag. Most elements
 * have none.
 */
interface Frame {
  readonly parent: Frame | undefined
  readonly depth: number
  /** What was written before the element's content, which `out` holds until its end. */
  readonly before: string
  /** The enclosing element's text so far, when this one gathers its own. */
  readonly text: string | undefined
  readonly gathers: boolean
  readonly select: ControlledSelect | undefined
  readonly kind: "void" | "text" | undefined
  readonly value: unknown
  /** An option whose value is its text: its attributes, written once the text is known. */
  readonly option: Map<string, string> | undefined
}

/** The tags whose element needs a `Frame` wherever it is. Built for the first write, so a client leaves it out. */
let framedTags: ReadonlySet<string> | undefined

// What a tape holds before the values of each call: `Open` has three, the others one.
const Text = 0
const Open = 1
const Close = 2
const Enter = 3
const Leave = 4

/**
 * Takes a server tree as it is walked, and writes it as HTML when `html` is called.
 *
 * The walk only keeps the texts, the tags and paths, and each element's `attrs` and `props` as the
 * objects they are. Nothing of those two is read before `html`, which is called once the render's Scope
 * has closed.
 *
 * @internal
 */
export const makeWriter = (): ServerSink & { readonly html: () => string } => {
  const tape: Array<unknown> = []
  return {
    html: () => write(tape),
    text(value) {
      tape.push(Text, value)
    },
    open(tag, attrs, props) {
      tape.push(Open, tag, attrs, props)
    },
    close(tag) {
      tape.push(Close, tag)
    },
    enter(path) {
      tape.push(Enter, path)
    },
    leave(path) {
      tape.push(Leave, path)
    }
  }
}

const write = (tape: ReadonlyArray<any>): string => {
  const framed = framedTags ??= new Set([
    ...voidTags,
    ...textOnlyTags,
    ...newlineTags,
    "select"
  ])
  let out = ""
  let depth = 0
  let frame: Frame | undefined
  /** The text under the nearest element that needs it: a text-only one, or an option without a value. */
  let text: string | undefined
  /** Whether the innermost open element has a `Frame` and no children yet. */
  let bare = false
  /**
   * Whether what is written is left out: inside a void or a text-only element, of which only the text
   * is kept. Nothing of an element is read there.
   */
  let skips = false
  /** The controlled select whose list of options is being traversed. */
  let select: ControlledSelect | undefined
  /** How the parser reads the innermost open element's children. */
  let content = HtmlContent
  /** Parent contexts to restore on close, including for elements skipped during writing. */
  const contents: Array<number> = []
  for (let at = 0; at < tape.length;) {
    switch (tape[at++]) {
      case Text: {
        const value: string = tape[at++]
        bare = false
        if (text !== undefined) text += value
        if (!skips) out += escapeText(value)
        break
      }
      case Enter: {
        const path: string = tape[at++]
        bare = false
        if (!skips) out += markers.open(path)
        break
      }
      case Leave: {
        const path: string = tape[at++]
        if (!skips) out += markers.close(path)
        break
      }
      case Open: {
        const tag: string = tape[at++]
        const attrs: Readonly<Record<string, string>> = tape[at++]
        const props: Readonly<Record<string, unknown>> = tape[at++]
        depth++
        bare = false
        contents.push(content)
        if (skips) break
        const name = elements.asciiLower(tag)
        const namespace = namespaceOf(content, name)
        content = namespace === HtmlContent ? HtmlContent : foreignContent(namespace, name, attrs)
        const svg = namespace === SvgContent
        let inside: ControlledSelect | undefined = select !== undefined && namespace === HtmlContent
          ? optionList(select, name)
          : select
        const html = elements.htmlOf(props) ?? ""
        if (html !== "") {
          if (text !== undefined) {
            throw new Error("Html.innerHtmlUnsafe inside a controlled option requires an explicit value attribute")
          }
          if (inside !== undefined) {
            throw new Error("Html.innerHtmlUnsafe cannot hide options inside a controlled select")
          }
        }
        const plain = plainAttributes(name, attrs, props, svg)
        if (namespace !== HtmlContent || (select === undefined && !framed.has(name))) {
          out += `<${tag}${plain ?? written(elementAttributes(tag, attrs, props, svg))}>${html}`
          // Read for nothing: every element's `value` is read once, whether or not its tag writes it.
          void props.value
          break
        }
        out += `<${tag}`
        let option: Map<string, string> | undefined
        if (plain !== undefined) out += `${plain}>`
        else {
          const attributes = elementAttributes(name, attrs, props, svg)
          if (
            name === "option" && select?.match.value !== undefined &&
            !Object.hasOwn(props, "selected")
          ) {
            const value = attributes.get("value")
            if (value === undefined) option = attributes
            else if (value === select.match.value) {
              attributes.set("selected", "")
              select.match.value = undefined
            }
          }
          if (option === undefined) out += `${written(attributes)}>`
        }
        const kind = voidTags.has(tag)
          ? "void"
          : textOnlyTags.has(tag)
          ? "text"
          : undefined
        const value = kind === "void" ? undefined : props.value
        if (name === "select") {
          inside = value === undefined ? undefined : { match: { value: String(value) }, grouped: false }
        }
        if (kind !== undefined || option !== undefined || inside !== select || newlineTags.has(tag)) {
          const gathers = kind === "text" || option !== undefined
          frame = {
            parent: frame,
            depth,
            before: out,
            text,
            gathers,
            select,
            kind,
            value,
            option
          }
          out = ""
          bare = true
          skips = kind !== undefined
          if (gathers) text = ""
          select = inside
        }
        out += html
        break
      }
      case Close: {
        const tag: string = tape[at++]
        content = contents.pop()!
        const open = frame
        if (open === undefined || open.depth !== depth) {
          depth--
          if (!skips) out += `</${tag}>`
          break
        }
        depth--
        // No element inside one that skips has a `Frame`, so the one around this doesn't skip.
        skips = false
        if (open.kind === "void") out = open.before
        else {
          let before = open.before
          if (open.option !== undefined) {
            if (optionValue(text!) === open.select!.match.value) {
              open.option.set("selected", "")
              open.select!.match.value = undefined
            }
            before += `${written(open.option)}>`
          }
          let inner = open.kind === "text"
            ? textContent(
              tag,
              bare && tag === "textarea" && open.value !== undefined
                ? String(open.value)
                : text!
            )
            : out
          if (newlineTags.has(tag) && inner.startsWith("\n")) {
            inner = `\n${inner}`
          }
          out = `${before}${inner}</${tag}>`
        }
        frame = open.parent
        // A script's text is no part of an enclosing option's value.
        if (open.gathers) {
          text = open.text === undefined || tag === "script"
            ? open.text
            : open.text + text
        }
        select = open.select
        bare = false
        break
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Head
// ---------------------------------------------------------------------------

const tag = (
  name: string,
  pairs: ReadonlyArray<readonly [string, string]>
): string =>
  `<${name}${
    headAttributes.normalize(pairs).map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`).join("")
  } ${Head.marker}>`

/**
 * The folded head of a root as an `HtmlHead`: a host-neutral root's `Head.Head` holds only the title.
 *
 * @internal
 */
export const htmlHead = (head: unknown): Head.HtmlHead => {
  const value = head as Partial<Head.HtmlHead> | undefined
  return value !== undefined && value.meta !== undefined
    ? value as Head.HtmlHead
    : { ...Head.empty, title: value?.title }
}

/** @internal */
export const headTags = (head: Head.HtmlHead, nonce?: string | undefined): string => {
  let out = head.title === undefined
    ? ""
    : `<title ${Head.marker}>${escapeText(head.title)}</title>`
  for (const entry of head.meta) out += tag("meta", Head.attributes(entry))
  for (const entry of head.links) out += tag("link", Head.attributes(entry))
  const styleTag = tag("style", nonce ? [["nonce", nonce]] : [])
  for (const entry of head.styles) out += `${styleTag}${headAttributes.styleText(entry.css)}</style>`
  // The JSON is canonical, with `<` escaped, so it can't end the script.
  for (const entry of head.jsonLd) {
    out += `${tag("script", [["type", "application/ld+json"]])}${entry.json}</script>`
  }
  return out
}

/** The attributes the head sets on `<html>`, in the order the browser host lists them in the marker. */
/** @internal */
export const htmlOwned = (
  head: Head.HtmlHead
): ReadonlyArray<readonly [string, string]> => [
  ...(head.html.lang === undefined ? [] : [["lang", head.html.lang] as const]),
  ...(head.html.dir === undefined ? [] : [["dir", head.html.dir] as const]),
  ...bodyOwned({ ...head, body: head.html })
]

/** @internal */
export const bodyOwned = (
  head: Head.HtmlHead
): ReadonlyArray<readonly [string, string]> => [
  ...(head.body.class.length === 0
    ? []
    : [["class", head.body.class.join(" ")] as const]),
  ...headAttributes.data(head.body.data)
]

/** Escaped attributes, plus the marker listing their names; empty when the head sets none. */
/** @internal */
export const attributes = (
  pairs: ReadonlyArray<readonly [string, string]>
): string => {
  const normalized = headAttributes.normalize(pairs)
  return normalized.length === 0 ? "" : [
    ...normalized.map(([name, value]) => `${name}="${escapeAttribute(value)}"`),
    `${Head.marker}="${escapeAttribute(normalized.map(([name]) => name).join(" "))}"`
  ].join(" ")
}
