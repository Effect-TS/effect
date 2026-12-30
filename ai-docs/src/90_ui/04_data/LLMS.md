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

## Returning to a list after a save

`GetNote` and `ListNotes` both declare `tags: [NotesTag]`. When `SaveNote`
invalidates the tag with `invalidates: () => [NotesTag]`, the open note
refetches at once. An idle list keeps its last Success, marked stale. It
refetches on the next watch, `get` or prefetch. `Command.afterRefetch` only
waits for entries watched at invalidation, so Back can still show old titles.

In [NotesIndex](../fixtures/pages/NotesIndex.ts), `AsyncResult.matchWithWaiting`
shows a placeholder for both `Initial` and a Success that is refreshing.
This hides rows during any refresh. For a saved indicator, wrap just the
indicator unless saving changes which rows belong in the list. `dropPrevious`
only affects changes of arguments.

`waiting` can be false before the fetch starts. If the cache has already
dropped the entry, Back can even restore an old Success from history.
Set `restore: false` on that component query to skip the history snapshot.

To keep the current page visible instead, declare the destination with
`Router.prefetch` and `Router.page`. Keep the requested route separate from
the displayed route. Run `Router.awaitPrefetch(routes, route)` for the
requested route and subscribe to `Router.unsettled` while it loads. When
the latest request settles, switch pages and release the hold together.
Render errors on failure. A failed query counts as settled, and prefetch
skips queries whose arguments depend on loaded data.

## Examples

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
