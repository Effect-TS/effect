# Loading data in Effect UI components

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

Invalidating a tag refetches watched entries at once. An idle entry keeps its
last Success and refetches when next used, so going Back to a list after a save
can show old rows. `Command.afterRefetch` doesn't wait for idle entries.

- If the Command knows the new value, patch the list with `optimistic`, as in
  [stream writes](./30_stream-writes.ts). The patch also reaches idle entries,
  so Back shows the new row while the list refetches.
- Otherwise, use `AsyncResult.matchWithWaiting` to show a placeholder. It
  hides data during every refetch, so wrap only what would mislead, such as a
  saved indicator. With `idleTimeToLive: 0`, also set `restore: false` on the
  component's query, or history can bring back the old result.
- To keep the current page on screen until the list has loaded, declare the
  list with `Router.prefetch` and follow the example on `Router.unsettled`.

- **[Declaring a component's queries](./10_component-queries.ts)**:
  Query entries with args, `queryMany`, debounce, disabling, `waiting` and
  `onChange`.
- **[Following server-pushed data with a stream query](./20_stream-queries.ts)**:
  A `Query.StreamService` over server-pushed changes, shared by several
  filtered views.
- **[Writing to rows of a stream query](./30_stream-writes.ts)**:
  Optimistic writes to rows of a stream query, a version overlay and queued
  renames.
- **[Showing a preview from a list while a detail query loads](./40_preview-from-list.ts)**:
  Show a clicked note's title while its detail query loads. A shared
  `UiAtom` holds the preview outside the detail query's cache.
