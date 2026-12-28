---
"effect": patch
---

Reject MCP skills whose `SKILL.md` frontmatter expands beyond 256 KiB through nested YAML aliases, which could take gigabytes of memory to read.
