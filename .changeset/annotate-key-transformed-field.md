---
"effect": patch
---

Fix `SchemaAST.annotateKey` (and `Schema.annotateKey`) only applying key annotations to the decoded side of a transformation, so descriptions on transformed struct fields were missing from the generated JSON Schema. Key annotations now apply to both sides, like the optional and mutable key flags.
