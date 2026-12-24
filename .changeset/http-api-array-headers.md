---
"effect": minor
"@effect/openapi-generator": patch
---

Reject `HttpApi` request and response header schemas that encode to an array, which could never round trip, in the types.

Declare list-valued headers with an explicit string codec:

```ts
// Before
headers: { "x-tags": Schema.Array(Schema.String) }

// After
headers: { "x-tags": Schema.fromJsonString(Schema.Array(Schema.String)) }
```

The OpenAPI generator's `httpapi` format now generates header parameters without a primitive schema, including those that use `content` instead of `schema`, as strings, with a `header-parameter-approximated` warning.
