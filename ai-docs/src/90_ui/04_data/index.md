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

A failed refetch keeps the last Success as `previousSuccess`. To clear it from
the cache and `QueryPersistence` when access is revoked, use
`Effect.tapErrorTag("NoAccess", () => Query.clearSuccess)` in the fetcher.

Invalidating a tag refetches watched entries immediately. Idle entries keep
their last Success by default and refetch when next used. Going Back to a list
after a save can show the old rows until that fetch finishes.
`Command.afterRefetch` doesn't wait for idle entries.

- If the Command knows the new value, patch the list with `optimistic`, as in
  [stream writes](./30_stream-writes.ts). The patch reaches idle entries too,
  so Back shows the updated row immediately.
- If only the server knows which rows belong in the list, set
  `clearOnInvalidate: true` alongside `tags: [Saved]` on the list's
  `Query.Service`. A Command with `invalidates: () => [Saved]` now clears
  the idle list. Back shows `AsyncResult.match`'s `onInitial` view until the
  list loads. Ordinary navigation still reuses the cache, and refreshes due
  to age, visibility, connectivity or polling keep the last Success visible.

Router skips query results that the current cache invalidated after they
were saved in history, even if the entries had already expired.
