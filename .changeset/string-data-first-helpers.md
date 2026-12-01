---
"effect": minor
---

Add data-first forms to `String.replace`, `replaceAll`, `slice`, `substring`, `includes`, `startsWith`, `endsWith`, `indexOf`, `lastIndexOf`, `localeCompare`, `match`, `matchAll`, `padStart`, `padEnd`, and `repeat`.

When passing these helpers as callbacks, use a unary wrapper to avoid type errors or unintended data-first calls, for example `counts.map((n) => String.repeat(n))`.
