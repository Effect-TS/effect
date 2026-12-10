---
"effect": patch
---

`MarkdownParser.parseMarkdownWithFrontmatter` and `MarkdownParser.parseMarkdownLenient` now return the frontmatter value decoded by `options.frontmatter` with its inferred schema type, while `MarkdownVite` continues to export the validated raw string fields for JSON-safe `.md` modules. Remove any second decode of parser frontmatter, since transforming fields such as `Schema.NumberFromString` can fail on already-decoded values.
