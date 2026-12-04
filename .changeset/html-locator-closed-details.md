---
"effect": patch
---

`HtmlLocator` role queries now treat collapsed content in a closed `<details>` (outside its first direct `<summary>`) as hidden unless `{ hidden: true }` is passed.
