---
"effect": minor
---

The `httpApiStatus` schema annotation now accepts status names such as `"NotFound"`. Code that reads the annotation directly can now receive a name, so convert strings with `HttpStatus.fromLiteral`.
