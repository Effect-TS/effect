---
title: "Loading data in Effect UI components"
description: "Queries, list-to-detail previews, stream queries and optimistic writes."
---

A component lists the queries it shows in `queries`, and the runtime fetches
and caches them. Fetched data stays in the query results, never in the Model.

For `Query.Service` and `Query.InfiniteService`, set `staleTime` to a duration
or a function such as `({ value }, args) => args.preview ? 0 : value.maxAgeMs`.
The cache evaluates it once per Success. A list's value is the page array.
Appending a page keeps the original freshness deadline.

By default, a stale watched query refetches when the app becomes visible or
comes online. Set `refetchOnVisibility` or `refetchOnConnectivity` to `false`
to skip that trigger. A reconnect while hidden still counts when the app
becomes visible. Due polls resume even with both options off. On a stream
query these options control reopening a stream that ended or failed.

A failed refetch keeps the last Success as `previousSuccess`, which suits an
outage. When an error means the data must no longer be shown, such as lost
access or a deleted record, run `Query.clearSuccess` in the fetcher before it
fails: `Effect.tapErrorTag("NoAccess", () => Query.clearSuccess)`. The value
goes from the cache and from `QueryPersistence`, and later failures can't bring
it back. For every `UiHttpApi` query of a client, put one rule in the client's
`transformClient`: `HttpClient.tap((response) => response.status === 403 ?
Query.clearSuccess : Effect.void)`.
