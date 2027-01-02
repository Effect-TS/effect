/**
 * @title Markdown pages with component islands
 *
 * Render Markdown compiled by the `MarkdownVite` plugin, with components as
 * islands.
 */
// Types `*.md` imports. Adding "effect/ui/html/MarkdownContent" to
// `compilerOptions.types` does the same for the whole project.
/// <reference types="effect/ui/html/MarkdownContent" />
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component } from "effect/ui"
import { Html, Markdown } from "effect/ui/html"
// The default export is the encoded document, plain JSON. `frontmatter` holds
// the fields the plugin checked, or `undefined` when the file has none.
import { ActivityLog } from "#components/ActivityLog"
import { NoteActivity } from "#components/NoteActivity"
import guide, { frontmatter } from "./fixtures/getting-started.md"
// The vocabulary and the plugin config: `fixtures/guides.ts` and
// `fixtures/vite.config.ts`. To validate sections with different schemas,
// pass an ordered list of `frontmatter` rules. `files` takes the same input
// as `FileSystem.glob`, relative to the Vite root. The first matching rule wins.
// For example:
//
//   frontmatter: [
//     { files: ["src/content/blog/**", "!**/README.md"], schema: PostFrontmatter },
//     { files: "**", schema: GuideFrontmatter }
//   ]
//
// An unmatched file with a frontmatter block fails the build. Files without
// a block export `frontmatter = undefined`, even when a rule selects them.
//
// Frontmatter is flat `key: value` strings by default. For YAML lists, comments
// and numbers, import `Yaml` from "effect/encoding" and add
// `parseFrontmatter: Yaml.parse`. Fields then keep their YAML types, so use
// `Schema.Number` rather than `Schema.NumberFromString`.
import { GuideInlineIslands, GuideIslands } from "./fixtures/guides.ts"

export const GuidePageNoDeps = Html.component({
  name: "GuidePage",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.article(
      h.h1(frontmatter?.title ?? "Guide"),
      // `decodeDocument` caches per module, so calling it in `view` is cheap.
      Markdown.view(h, Markdown.decodeDocument(guide), {
        // Gives headings the ids that `Markdown.headings(document)` lists, so
        // `#anchor` links and a table of contents have targets.
        headingIds: true,
        // Override only the nodes that need app markup. The rest keep their
        // unstyled semantic elements.
        views: {
          CodeBlock: (h, codeBlock) =>
            h.pre
              .attr("data-language", codeBlock.language._tag === "Some" ? codeBlock.language.value : "text")
              .children(Markdown.code(h, codeBlock))
        },
        // `islandsFor` requires a view for every island in the vocabulary and
        // hands each one its attributes decoded through the island's Schema.
        islands: Markdown.islandsFor(GuideIslands, {
          // A container island (`:::`) gets its rendered Markdown as `content`.
          Callout: (h, { tone }, content) => h.aside.attr("data-tone", tone).children(content),
          // Islands are ordinary children: they keep their own state and their
          // requirements surface on this page. `occurrence` counts earlier
          // islands of this name, which keeps two of them apart by key.
          NoteActivity: (h, { note }, _content, occurrence) =>
            NoteActivity.render(h, {
              key: `activity-${occurrence}`,
              props: { noteId: note },
              fallback: (result) => h.p(AsyncResult.isInitial(result) ? "Loading activity…" : "No activity.")
            })
        }),
        // Inline islands use the same `islandsFor`. `content` is the rendered
        // label, which may contain Markdown such as `:Kbd[**Shift**]`.
        inlineIslands: Markdown.islandsFor(GuideInlineIslands, {
          Kbd: (h, _attributes, content) => h.kbd.children(content)
        })
      })
    )
})

// The island's feature is a requirement like any child's. Provide it as usual.
export const GuidePage = GuidePageNoDeps.pipe(
  Component.provide(NoteActivity.toLayer(ActivityLog))
)

// Markdown only known at runtime, such as a note's body, goes through the same
// parser with `MarkdownParser.parseMarkdown(body, { islands: GuideIslands, inlineIslands: GuideInlineIslands })`
// on the server or in the browser. It returns a `Result` that fails with a
// `ParseError` naming the line, so lift it with `Effect.fromResult` where
// users write the source and handle the error with `Effect.catchTag`.
//
// To render supported Markdown even when the source contains unsupported syntax,
// use `MarkdownParser.parseMarkdownLenient(answer, { islands: {} })`. It returns
// `document`, `frontmatter` and line diagnostics in `problems`, recovering unsupported
// syntax as text. Invalid option schemas still throw.
