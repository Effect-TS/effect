---
"effect": patch
---

`MarkdownParser.parseMarkdown` and `MarkdownParser.parseMarkdownWithFrontmatter` now return a `Result` failing with `ParseError` instead of throwing; unwrap with `Result.getOrThrow` to keep throwing, or handle failures with `Result.match` or `Effect.fromResult`. `parseMarkdownWithFrontmatter` and `parseMarkdownLenient` now return schema-decoded frontmatter, so remove any second decode on their output (`MarkdownVite` modules still export the validated raw strings).
