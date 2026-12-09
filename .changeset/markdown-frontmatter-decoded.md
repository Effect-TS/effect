---
"effect": patch
---

`MarkdownParser.parseMarkdownWithFrontmatter` and `MarkdownParser.parseMarkdownLenient` now return the frontmatter value decoded by `options.frontmatter` with its inferred schema type. `MarkdownVite` continues to export the validated raw string fields for JSON-safe `.md` modules.
