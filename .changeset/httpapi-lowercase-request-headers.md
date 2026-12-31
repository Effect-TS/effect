---
"@effect/openapi-generator": patch
---

Fix generated HttpApi endpoints rejecting request headers declared with uppercase letters. After regenerating, use lowercase header keys in HttpApi clients and handlers.
