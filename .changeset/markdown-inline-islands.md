---
"effect": minor
---

Add inline Markdown islands such as `:Name[label]{key="value"}` in prose and table cells through the `inlineIslands` option in `MarkdownParser`, `MarkdownVite` and `Markdown.view`. Update explicit island-content annotations from `ReadonlyArray<View.Content<Msg>>` to `Markdown.InlineContent<Msg>`, and replace `::Name{...}` inside prose or table cells with `:Name{...}` because strict parsing now rejects block islands there.
