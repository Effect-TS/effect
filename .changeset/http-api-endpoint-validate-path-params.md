---
"effect": patch
---

Validate explicit closed `params` schemas in `HttpApiEndpoint` against encoded wire keys for segment-leading `:param` placeholders at compile time and runtime (including `.prefix()`), while preserving literal action suffixes and omitted `params` for raw `HttpRouter.RouteContext` handlers.
