---
"effect": minor
---

Add a `schema: "failsafe"` option to `Yaml.parse` and `Yaml.parseAll` that keeps every scalar a string, including empty nodes, and accepts only the `!!str`, `!!seq` and `!!map` tags.
