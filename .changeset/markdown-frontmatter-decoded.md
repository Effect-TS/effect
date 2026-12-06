---
"effect": patch
---

Return the decoded frontmatter value from `MarkdownParser.parseMarkdownWithFrontmatter` and `MarkdownParser.parseMarkdownLenient`, with generic `Options`, `Parsed`, and `LenientParsed` types preserving the schema's decoded `Type`. Keep `MarkdownVite` exporting the validated raw string fields for JSON-safe `.md` modules.
