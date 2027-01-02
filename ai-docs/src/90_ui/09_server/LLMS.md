# Server rendering Effect UI apps

The same components render on the server and hydrate in the browser, adopting
the server's DOM, Models and query results. For Vite setup and
`ssr.noExternal`, see the `effect/ui/html/HtmlServerVite` module docs.

Start a production server with `NODE_ENV=production` so it skips the
development checks, as the production client does. To drop their code from a
bundle, see development mode in the `HtmlServerVite` module docs.

## Highlighting Markdown code at build time

The [guide configuration](./fixtures/vite.config.ts) calls Shiki's
`codeToTokens` for TypeScript fences. The hook returns lines of
`[text, style]` pairs. Preserve the source exactly, including blank lines.
A string names a class in your stylesheet, `""` leaves text plain, and a
record of CSS declarations lets Vite generate a class and bundle its CSS.
Return `undefined` to leave a block plain.

Set the theme foreground on `pre` and pass only `color` for tokens that
differ. Shiki's dual-theme `htmlStyle` includes extra `--shiki-*` properties
and colours whitespace, so most tokens would get a span. If you use
`light-dark()`, declare `color-scheme: light dark` in CSS for the polyfill
that Vite's default targets generate.

With default CSS splitting, the initial HTML links styles from eager imports.
For lazy routes, set `build.cssCodeSplit: false` so the page has colours
before JavaScript loads. If only the server imports a Markdown file, its CSS
never reaches the client build. Return class names and link your own stylesheet
in that case. In `vite dev`, CSS arrives with the client JavaScript, so
server-rendered code can briefly appear uncoloured.

The default view renders ordinary spans on both server and client. Use
`Markdown.code(h, block)` inside a custom `pre`, or `Markdown.codeLines(block)`
to add line numbers. For runtime Markdown, parse synchronously with
`MarkdownParser.parseMarkdown`, then run `Markdown.highlight` on the server
with an Effect returning lines of `[text, className]` pairs. Send the result
with `Markdown.encodeDocument` so hydration uses the same classes.

- **[Rendering pages on the server](./10_server-rendering.ts)**: Serve pages with `layerHttp` next to a JSON API on one `HttpRouter`.
- **[Hydrating server-rendered pages](./20_hydration.ts)**: Hydrate server-rendered pages in the browser with `HtmlHydrate.hydrate`.
- **[Markdown pages with component islands](./30_markdown.ts)**:
  Render Markdown compiled by the `MarkdownVite` plugin, with components as
  islands.
- **[Highlighted search excerpts and code](./40_highlighted-text.ts)**:
  Render Pagefind matches and Shiki tokens as ordinary Effect UI nodes so the
  same view works on the server, on browser mount and during hydration.
