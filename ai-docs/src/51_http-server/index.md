## Building HttpApi servers

`HttpApi` gives you schema-first, type-safe HTTP APIs with runtime validation, typed clients, and OpenAPI docs from one definition.

Write HTTP status codes by name instead of as numbers. Pass a name such as `"NotFound"` to `HttpApiSchema.status`, and use `HttpStatus.fromLiteral("NotFound")` from `effect/http` where a number is expected, such as the `httpApiStatus` annotation.
