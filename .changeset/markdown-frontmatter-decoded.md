---
"effect": patch
---

`MarkdownParser.parseMarkdown` and `MarkdownParser.parseMarkdownWithFrontmatter` now return a `Result` that fails with a `ParseError` instead of throwing, and the frontmatter from `parseMarkdownWithFrontmatter` and `parseMarkdownLenient` is the value decoded by `options.frontmatter`.

- Unwrap a strict parse with `Result.getOrThrow` to keep throwing, or handle the `ParseError` with `Result.match` or `Effect.fromResult`.
- Remove any second decode of parser frontmatter, since transforming fields such as `Schema.NumberFromString` fail on already-decoded values. `MarkdownVite` modules still export the validated raw strings.
