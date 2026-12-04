---
"effect": patch
---

`HtmlLocator` role queries now exclude content inside a closed `<details>` outside its first `<summary>` child. Pass `{ hidden: true }` to include collapsed content.
