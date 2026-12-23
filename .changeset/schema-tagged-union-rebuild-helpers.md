---
"effect": patch
---

Fix `Schema.toTaggedUnion` dropping `tag`, `cases`, `discriminants`, `isAnyOf`, `guards`, `match` and `matchOrElse` after `.annotate()`, `.annotateKey()`, `.check()` and `.rebuild()`.
