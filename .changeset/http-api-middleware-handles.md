---
"effect": minor
---

Add `handles`, `openApiSecurity` and `mergedAnnotations` to `HttpApiMiddleware`, so a middleware can catch handler errors, describe its security in OpenAPI and read API, group and endpoint annotations.

- Code that calls a middleware implementation directly, such as a unit test, must now pass `mergedAnnotations` in its options.
- `annotate` on `HttpApi`, `HttpApiGroup` and `HttpApiSecurity`, and `HttpApiGroup.annotateEndpoints`, now reject values that the annotation's type does not allow, such as `undefined`.
- `OpenApi.OpenAPISecurityScheme` now includes `oauth2` and `openIdConnect` schemes, so check `type` before reading `in` or `name`.
