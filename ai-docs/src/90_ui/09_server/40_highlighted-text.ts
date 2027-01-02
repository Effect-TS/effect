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
// Pagefind escapes only < and > in decoded page text, then wraps each match in
// <mark>. Split before decoding so even &lt;mark&gt; in the page stays text.
// The result can only be text and <mark> without attributes, so the producer
// needs no trust. Other tags and attributes stay visible as text, and unpaired
// delimiters can only highlight the wrong text.
//
// A full entity decoder would corrupt literal text like "escaped as &#13;".
// Pagefind can't distinguish a literal &lt; from <, so both display as <.
const decode = (text: string) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">")

// Delimiters come in pairs, so the odd parts are the matches. Hydration adopts
// these ordinary nodes when both sides use the same model.
export const Excerpt = <Msg>(h: Html.H<Msg>, excerpt: string) =>
  h.p.children(
    excerpt.split(/<\/?mark>/).map(decode).map((text, index) => index % 2 === 1 ? h.mark.children(text) : text)
  )

// At build time, call Shiki's `codeToTokens(source, { lang, theme })`.
// For each token, look up its color and font style in a palette of distinct
// styles from the trusted theme. Save [token.content, paletteIndex] in one flat
// list, with ["\n", 0] between lines, and emit the palette as a small
// stylesheet, e.g. .t1 { color: #8250df }.
// Keep index 0 for the theme's default style. The <pre> sets it once, so those
// tokens need no span.
// Token text is already plain text. Never interpolate it into the CSS.
type Token = readonly [text: string, paletteIndex: number]

const codeBlock = <Msg>(h: Html.H<Msg>, tokens: ReadonlyArray<Token>) =>
  h.pre.class("t0").children(
    h.code.children(
      tokens.map(([text, paletteIndex]) => paletteIndex === 0 ? text : h.span.class(`t${paletteIndex}`).children(text))
    )
  )

// Import the tokens as a module constant. The reference then stays the same, so
// h.lazy can skip rebuilding and patching the block. In the model, they would
// also be sent a second time in the hydration state. The node count still grows
// with the token count.
export const HighlightedCode = <Msg>(h: Html.H<Msg>, tokens: ReadonlyArray<Token>) => h.lazy(codeBlock, tokens)

// In a trial on a 140-line TypeScript file with a span for every token, classes
// roughly halved the HTML (26.7 KB vs 51.7 KB with inline styles) and needed no
// inline-style CSP allowance. Rendering its 986 tokens on the server took about
// 1.3 ms. Browser mount and hydration times were not measured.
//
// If a highlighter only returns a tree, walk it with an allowlist of elements
// (pre, code, span) and properties (class, style). Accept only classes and
// style values from the trusted palette. Render text leaves as strings.

if (import.meta.vitest) {
  const { assert, it } = await import("@effect/vitest")
  const { Effect, Schema } = await import("effect")
  const { Html } = await import("effect/ui/html")
  const { ssr } = await import("effect/ui/html/testing")
  const { TestHost } = await import("effect/ui/testing")

  it.effect("keeps unexpected markup and entities literal and adopts the server nodes", () =>
    Effect.gen(function*() {
      const Result = Html.component({
        name: "Result",
        model: Schema.String,
        message: Schema.Never
      }).make({
        init: () => "<img src=x onerror=alert(1)> <mark>&lt;T&gt;</mark> <script> &#13; &amp; <mark id=x>",
        update: ($) => $.model,
        view: Excerpt
      })
      // `ssr` renders on the server, hydrates in a fresh document and fails if
      // hydration rebuilds any server node.
      const { container } = yield* ssr(Result, {})
      assert.strictEqual(container.textContent, "<img src=x onerror=alert(1)> <T> <script> &#13; &amp; <mark id=x>")
      assert.strictEqual(container.querySelector("mark")?.textContent, "<T>")
    }).pipe(Effect.provide(TestHost.layer())))
}
