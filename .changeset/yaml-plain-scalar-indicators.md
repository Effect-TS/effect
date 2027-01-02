---
"effect": patch
---

Fix `Yaml.parse` and `Yaml.parseAll` accepting invalid plain scalars such as `owner: @team` or `description: > text`, and empty flow sequence entries such as `[a, , b]`.

Documents that relied on this now fail to parse, including `SKILL.md` frontmatter, whose errors now give the reason and line. Quote the text (`owner: "@team"`) and write empty entries as `null`.
