---
"effect": minor
---

Add data-first forms to `String.replace`, `replaceAll`, `slice`, `substring`, `includes`, `startsWith`, `endsWith`, `indexOf`, `lastIndexOf`, `localeCompare`, `match`, `matchAll`, `padStart`, `padEnd`, and `repeat`.

Passing one of these helpers directly as a callback can now run the data-first form, so wrap it instead, for example `counts.map((n) => String.repeat(n))`.
