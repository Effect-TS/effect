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

Use `failureStaleTime: "10 seconds"` to reuse a typed Failure for ten seconds
after the fetch fails, even if the entry has a previous Success. A function
`(failure, args) => duration` runs once per Failure. While fresh, remounts,
host signals and prefetches skip the fetch, and `get` fails with the stored
cause. Invalidate the entry to retry immediately. Polling and idle eviction
still apply. A list's load more errors are separate.

At the default of zero, a failed prefetch with no previous Success can still
pass its Failure to the first watcher for a constant `staleTime`. A positive
`failureStaleTime` or a function replaces that window.

By default, a stale watched query refetches when the app becomes visible or
comes online. Set `refetchOnVisibility` or `refetchOnConnectivity` to `false`
to skip that trigger. A reconnect while hidden still counts when the app
becomes visible. Due polls resume even with both options off. On a stream
query these options control reopening a stream that ended or failed.
