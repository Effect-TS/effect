---
"@effect/openapi-generator": patch
"effect": patch
---

Fix generated clients and HttpApi endpoints requiring the fields of an optional object query parameter when the object is omitted, and document the properties of union parameter schemas in `OpenApi.fromApi`.
