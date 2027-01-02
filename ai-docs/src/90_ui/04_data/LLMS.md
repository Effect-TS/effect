# Loading data in Effect UI components

A component lists the queries it shows in `queries`, and the runtime fetches
and caches them. Fetched data stays in the query results, never in the Model.

For `Query.Service` and `Query.InfiniteService`, set `staleTime` to a duration
(which applies to Successes only) or a function `(result, args) => duration`.
The cache evaluates the function once per settle. When the query has a typed
error, `result` is `Success | Failure` — e.g.
`(result, args) => result._tag === "Success" ? "5 minutes" : "10 seconds"` —
and when `error` is omitted it narrows to `Success`. A list's Success value is
the page array, and appending a page keeps the original freshness deadline;
load more errors are separate from a stored Failure.

While a typed Failure is fresh (even over a previous Success), remounts, host
signals and prefetches skip the fetch, and `get` fails with the stored cause.
Invalidate the entry to retry immediately. Polling and idle eviction still
apply. With a positive constant `staleTime`, an unwatched failed prefetch still
passes its bare Failure to the first watcher for that duration.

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
- If only the server knows the new rows, counts or page boundaries, tag the
  list with `tags: [Saved]` and use `invalidates: () => [Saved]` on the Command.
  Choose independently what Back shows and when the request starts.

| `clearOnInvalidate` | `refetchOnInvalidate` | Back while the result is pending | Request starts  |
| ------------------- | --------------------- | -------------------------------- | --------------- |
| false               | false                 | Previous data                    | On watch        |
| true                | false                 | `onInitial`                      | On watch        |
| false               | true                  | Previous data                    | On invalidation |
| true                | true                  | `onInitial`                      | On invalidation |

Both flags default to `false`. A watcher joins a running request. If it has
finished, Back shows the server result on the first frame. Normal freshness
rules still apply, so `staleTime: 0` starts another refresh on watch.
Clearing removes persisted results too. Router skips history snapshots
invalidated since they were saved, even after the cache entry expires.

Provide the query's `toLayer` above the pages that come and go so its scope
stays live through invalidation. The oldest live provider that read the
entry runs its idle refetch. If that scope closes, the next provider
restarts the request after cleanup. With none left, the next watcher
fetches. Each entry can keep its first direct `Layer.succeed` fetcher until
eviction, so use one only when it needs no scoped dependencies.

Budget for a request per matching idle argument set, including pages never
revisited. An infinite query walks from the first page up to the count it
held before clearing, stopping if the list ends. A stream query reopens
its subscription. Narrow tags and a shorter `idleTimeToLive` limit this
work. The deadline runs from the last unsubscribe, even during an
invalidation request. Eviction interrupts the request or closes the stream.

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
