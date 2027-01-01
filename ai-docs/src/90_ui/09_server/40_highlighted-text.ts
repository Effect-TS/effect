/**
 * @title Highlighted search excerpts and code
 *
 * Render Pagefind matches and Shiki tokens as ordinary Effect UI nodes so the
 * same view works on the server, on browser mount and during hydration.
 */
// @vitest-environment happy-dom
/// <reference types="vitest/importMeta" />
import type { Html } from "effect/ui/html"

// Pass plain text straight to .children. Effect UI creates text nodes in the
// browser and escapes the text on the server. Neither Pagefind nor Shiki
// needs prop("innerHTML"). Today it injects HTML on browser mount, renders
// nothing on the server and leaves the element empty after hydration.
//
// Pagefind escapes only < and > in decoded page text, then wraps matches in
// <mark>. Split first so even &lt;mark&gt; in the page stays text. Only exact
// delimiters can create a mark, and it has no attributes. Unexpected tags and
// attributes stay visible as text, even if the producer is untrusted.
interface ExcerptPart {
  readonly text: string
  readonly marked: boolean
}

const excerptParts = (excerpt: string): ReadonlyArray<ExcerptPart> => {
  const parts: Array<ExcerptPart> = []
  let marked = false
  for (const token of excerpt.split(/(<\/?mark>)/)) {
    if (token === "<mark>") {
      marked = true
    } else if (token === "</mark>") {
      marked = false
    } else if (token !== "") {
      // A full entity decoder would corrupt literal text like "escaped as &#13;".
      // Pagefind can't distinguish a literal &lt; from <, so both display as <.
      parts.push({ text: token.replaceAll("&lt;", "<").replaceAll("&gt;", ">"), marked })
    }
  }
  return parts
}

// Hydration adopts these ordinary nodes when both sides use the same model.
export const Excerpt = <Msg>(h: Html.H<Msg>, excerpt: string) =>
  h.p.children(excerptParts(excerpt).map(({ marked, text }) => marked ? h.mark.children(text) : text))

// At build time, call Shiki's `codeToTokens(source, { lang, theme })`.
// For each token, look up its color and font style in a palette of distinct
// styles from the trusted theme. Save [token.content, paletteIndex] per line
// and emit the palette as a small stylesheet, e.g. .t0 { color: #8250df }.
// Token text is already plain text. Never interpolate it into the CSS.
type Token = readonly [text: string, paletteIndex: number]
type Lines = ReadonlyArray<ReadonlyArray<Token>>

const codeBlock = <Msg>(h: Html.H<Msg>, lines: Lines) =>
  h.pre.children(
    h.code.children(
      lines.flatMap((line, index) => {
        const spans = line.map(([text, paletteIndex]) => h.span.class(`t${paletteIndex}`).children(text))
        return index === 0 ? spans : ["\n", ...spans]
      })
    )
  )

// Keep the same lines reference between renders so h.lazy can skip rebuilding
// and patching the block. The node count still grows with the token count.
export const HighlightedCode = <Msg>(h: Html.H<Msg>, lines: Lines) => h.lazy(codeBlock, lines)

// In a trial on a 140-line TypeScript file, classes roughly halved the HTML
// (26.7 KB vs 51.7 KB with inline styles) and needed no inline-style CSP
// allowance. Rendering 986 tokens on the server took about 1.3 ms. Browser
// mount and hydration times were not measured.
//
// If a highlighter only returns a tree, walk it with an allowlist of elements
// (pre, code, span) and properties (class, style). Accept only classes and
// style values from the trusted palette. Render text leaves as strings.

if (import.meta.vitest) {
  const { assert, it } = await import("@effect/vitest")
  const { Effect, Schema } = await import("effect")
  const { Html, HtmlHydrate, HtmlServer } = await import("effect/ui/html")

  it.effect("keeps unexpected markup and entities literal and adopts the server elements", () =>
    Effect.gen(function*() {
      const Result = Html.component({
        name: "Result",
        model: Schema.String,
        message: Schema.Never
      }).make({
        init: () => "<img src=x onerror=alert(1)> <mark>&lt;T&gt;</mark> <script> &#13; &amp; <mark id=x>",
        update: ($) => $.model,
        view: (h, model) => Excerpt(h, model)
      })
      const page = yield* HtmlServer.renderToHtml(Result, {})
      const root = document.createElement("div")
      // Parse only the renderer's output to simulate loading the server page.
      root.innerHTML = page.html
      const paragraph = root.querySelector("p")
      const match = root.querySelector("mark")
      assert.strictEqual(root.textContent, "<img src=x onerror=alert(1)> <T> <script> &#13; &amp; <mark id=x>")
      assert.strictEqual(match?.textContent, "<T>")
      const hydrated = yield* HtmlHydrate.hydrateEffect(Result, {}, root, page.state)
      yield* hydrated.adopted
      assert.strictEqual(root.querySelector("p"), paragraph)
      assert.strictEqual(root.querySelector("mark"), match)
    }))
}
