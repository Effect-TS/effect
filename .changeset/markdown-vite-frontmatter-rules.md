---
"effect": patch
---

The `MarkdownVite` plugin's `frontmatter` option accepts an ordered list of `{ files, schema }` rules, so each `.md` file is checked against the schema of the first rule whose `FileSystem.glob` patterns select its path under the Vite root.
