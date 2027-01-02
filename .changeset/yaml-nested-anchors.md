---
"effect": patch
---

Fix `Yaml.parse` and `Yaml.parseAll` resolving aliases to the outer value when a nested node reuses an anchor name.
