---
"effect": patch
---

Parse Markdown frontmatter as YAML, so lists, comment lines, folded scalars, flow collections, trailing comments and quoted escapes are read as other YAML tools read them. Every scalar stays the string written in the file. A plain value containing a colon followed by a space, and a key written as `key:value` without a space, are now rejected as invalid YAML; quote the value or add the space.
