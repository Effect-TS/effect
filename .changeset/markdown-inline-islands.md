---
"effect": minor
---

Add inline Markdown islands, `:Name[label]{key="value"}` in prose and table cells, declared with the new `inlineIslands` option of `MarkdownParser`, `MarkdownVite` and `Markdown.view`.

- Island views now receive their content as `Markdown.InlineContent`. Change explicit `ReadonlyArray<View.Content<Msg>>` annotations on island view content to `Markdown.InlineContent<Msg>`.
- Strict parsing now rejects a `::Name{...}` block island written inside a line or a table cell. Write `:Name{...}` for an inline island instead.
