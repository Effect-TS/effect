---
"effect": patch
---

Fix the CLI error for negated flags given an inline value, such as `--no-verbose=true`, to suggest `--no-verbose` instead of repeating the rejected argument.
