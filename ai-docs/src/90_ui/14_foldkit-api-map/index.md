---
title: "Foldkit API map"
description: "Find Effect UI replacements, redesigns and gaps by Foldkit import path, including preview Blocks, UI controls and tooling."
---

Use this with the [migration playbook](../13_migrating-from-foldkit/LLMS.md).
Search for the original import path or symbol, then read that row and its
section's introduction. Match the feature's source. **both** covers
[stable 0.171.1](https://github.com/foldkit/foldkit/blob/fc919b58e85de5603ca20d15ef7900eb43572d5e/packages/foldkit/package.json)
and the [Blocks and Layers preview](https://github.com/foldkit/foldkit/blob/54f8bcd443b4fd18952403a3d02e212abf872d58/packages/foldkit/package.json).
Rows group related functions and types by contract. Check the installed
declarations for overloads and canary differences.

- **Equivalent** means the stated use can move with a rename.
- **Adaptation** keeps the concept but changes the call or wiring.
- **Redesign** changes who owns the behavior or how it works.
- **Unsupported** means the indicated contract has no direct replacement.
  Log a [gap](../13_migrating-from-foldkit/LLMS.md#1-inventory-the-reference)
  in your notes. Do the same for any unlisted symbol before relying on it.

Unless qualified, core targets come from `effect/ui` and browser targets
from `effect/ui/html`. `Schema`, `Effect`, `Layer` and `DateTime` come from
`effect`. Start with [a complete component](../01_basics/01_component.ts).

## Models, views and startup

| Source  | Foldkit import and use                                             | Status      | Effect UI target and action                                                                                                                                                                                                                                                                 |
| ------- | ------------------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both    | `foldkit` namespace exports                                        | Adaptation  | Import the modules below from their public entry points. Keep compatible Effect domain Schemas.                                                                                                                                                                                             |
| both    | `foldkit/schema` `defineTaggedUnion`, `taggedStruct`               | Adaptation  | Use `UiSchema.TaggedEnum` for UI tags or `Schema.TaggedStruct` for domain variants. Check encoded payloads.                                                                                                                                                                                 |
| both    | `foldkit/message` `defineMessageUnion`                             | Adaptation  | Declare `message` with `UiSchema.TaggedEnum` and handle each tag in `update`. Separate outward `events`.                                                                                                                                                                                    |
| both    | `foldkit/struct` `modifyFields(model, transforms)` on plain fields | Equivalent  | `UiStruct.evolve(model, transforms)` accepts the same field updaters. Inside an update use `$.evolve`. Recheck generic `makeModifyFieldsFor` helpers separately.                                                                                                                            |
| both    | `foldkit/update` result, Commands, `withOutMessage`                | Adaptation  | Return the Model for a pure change or chain `$.evolve`, `.run` and `.emit`. Map every result channel.                                                                                                                                                                                       |
| both    | `foldkit/html` builders, attributes, document view                 | Adaptation  | `Html.component(...).make` supplies `h`. Chain attributes, `.on` and `.children`; inline `on*` attributes are dropped. Move title and metadata to `head` with `Head`.                                                                                                                       |
| both    | `foldkit/html` `h.InnerHTML`                                       | Adaptation  | Prefer structured nodes for [highlighted excerpts and code](../09_server/40_highlighted-text.ts) and [Markdown](../09_server/30_markdown.ts). For pre-sanitized HTML, pipe the element into `Html.innerHtmlUnsafe`; built-in elements ignore `innerHTML` and `outerHTML` in `prop`/`props`. |
| both    | `foldkit/html` `createLazy`, `createKeyedLazy`                     | Adaptation  | Use [`h.lazy`](../04_data/20_stream-queries.ts) with a stable view function and all its inputs. Keep row keys on the elements.                                                                                                                                                              |
| both    | `foldkit/html` `OnClick` with `focusSelector`                      | Redesign    | For a `Dialog` field, mark it with `initialFocus` so `Dialog` focuses it during the opening press. Elsewhere `HtmlCommand.focus` runs after commit; use a scoped native listener for tap-time focus and test on a real phone.                                                               |
| both    | `foldkit/brand` `brandViewResult`                                  | Unsupported | Drop the Vite-injected vnode stamp. Key distinct component branches explicitly and test remounts.                                                                                                                                                                                           |
| stable  | `foldkit/runtime` `makeApplication`, `makeElement`                 | Redesign    | Turn flags into root props. Mount the root in the target element with `BrowserHost.mount`.                                                                                                                                                                                                  |
| preview | `foldkit/program` `Program.make({ block, layer })`, `makeElement`  | Redesign    | Mount a root component with props. Supply platform Layers at the entry and feature dependencies at their owners.                                                                                                                                                                            |
| both    | `foldkit/runtime` `run`, `embed`, `hydrate`                        | Adaptation  | Launch the mount Layer with `Layer.launch` and `Effect.runFork`. Keep a way to stop embedded roots. Use `HtmlHydrate.hydrate` for server HTML.                                                                                                                                              |
| both    | `foldkit/runtime` crash view and slow warnings                     | Unsupported | Use child `fallback` and `onFailure` for local failures. Design a root failure screen and timing telemetry separately. Test both.                                                                                                                                                           |

## Children and state ownership

Read [children, keys and events](../02_composition/10_children.ts) before
porting a fold. An event reports something the parent needs. Private child
messages stay inside the child.

| Source  | Foldkit import and use                                                       | Status      | Effect UI target and action                                                                                                                                                                                                              |
| ------- | ---------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stable  | `foldkit/submodel` `defineView`, `h.submodel`                                | Redesign    | Call `Child(h, { props, onEmit })`. Move the child Model, init and update together.                                                                                                                                                      |
| stable  | `Got*Message`, `foldkit/update` `foldChild`, `foldChildAt`, `foldChildStep`  | Redesign    | Remove routing wrappers. Map child events to parent messages. Capture the row ID in the handler.                                                                                                                                         |
| stable  | `foldChildInit`, `foldChildInits`                                            | Redesign    | Initialize on child mount. If a child must start or keep running while hidden, [bind it](../02_composition/50_bound-children.ts) with `Component.child` or `Component.childMany`.                                                        |
| stable  | `Reflect`, `Reflect2`, `reflect*`                                            | Redesign    | Pass live values as controlled props. Send edits up as events.                                                                                                                                                                           |
| both    | Parent reads a child selector or overwrites child state                      | Redesign    | Lift the source value or emit the fact. Reset one draft with [`onPropsChange`](../05_state/20_resetting-a-draft.ts), or the whole child by [changing its key](../02_composition/10_children.ts).                                         |
| preview | `foldkit/block` `Block.make`, `makeLayer`, contract and implementation types | Redesign    | Use a component with props, Model, message and events. Choose [`Feature.Service`](../02_composition/30_feature-services.ts) only for a swappable implementation.                                                                         |
| preview | `makeComposition`, `makeInit`, `InitArgs`                                    | Adaptation  | Trace `bindings` and mounts into the view. Read seed props such as `initialTitle` once in `init`.                                                                                                                                        |
| preview | `makeUpdate`, `makeView`, `h.block`, `embedView`                             | Redesign    | Put handlers and view in `.make`. Render the child directly and pass current inputs through props.                                                                                                                                       |
| preview | `makeOutMessageFold` and OutMessage policies                                 | Adaptation  | Declare child `events`. In `onEmit` map each event to a parent message or deliberately return `undefined`.                                                                                                                               |
| preview | `makeInMessageUpdate`, `InformedOf*`                                         | Redesign    | Read current props in the view or subscription. Decide if a former notification also triggered work.                                                                                                                                     |
| preview | `Requested*` InMessages                                                      | Unsupported | Parents cannot dispatch to a child. Control the desired state, lift the operation or remount to reset. If each repeated request must run, lift the operation. A [counter prop](../05_state/10_who-owns-the-state.ts) replays on remount. |
| preview | `makeStep`, `makeFieldsStep`, `makeNoopStep`                                 | Adaptation  | Use pure helpers and `$.evolve`. Return `$.model` for a no-op.                                                                                                                                                                           |
| preview | `makeCommandsStep`, `makeOutMessageStep`                                     | Adaptation  | Compute arguments from the intended Model, then `.run` Commands or `.emit` events.                                                                                                                                                       |
| both    | `Update.combine` (stable), `Update.combineSteps` (preview)                   | Adaptation  | Apply pure changes in order. For dependent I/O issue the second Command from the first result handler.                                                                                                                                   |
| preview | `foldkit/internal/block`                                                     | Unsupported | Remove internal graph and evidence imports. Express the public inputs and outputs as Schemas.                                                                                                                                            |

### Preview Bindings

These constructors are methods on the parent Block. The separate
`foldkit/binding` entry supplies initialization helpers. Preserve domain
identity and the intended lifetime even if the storage shape disappears.

| Source  | Binding                                                                                   | Status   | Component tree                                                                                                                                                                                    |
| ------- | ----------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| preview | `makeRequiredFieldBinding`                                                                | Redesign | Render one child, or [bind it](../02_composition/50_bound-children.ts) if the view can hide it without resetting it. Omit the key only for a unique instance of that component under this parent. |
| preview | `makeOptionalFieldBinding`                                                                | Redesign | Render conditionally. Lift any draft that must survive absence.                                                                                                                                   |
| preview | `makeOptionalKeyedFieldBinding`                                                           | Redesign | Render when present and key by the selected identity.                                                                                                                                             |
| preview | `makeKeyedArrayBinding`                                                                   | Redesign | Keep ordered IDs or domain rows and key children by stable ID.                                                                                                                                    |
| preview | `makeRecordBinding`                                                                       | Redesign | Render entries keyed by record key. Specify display order separately.                                                                                                                             |
| preview | `makeHashMapBinding`                                                                      | Redesign | Map domain keys to unique stable strings. Check collisions.                                                                                                                                       |
| preview | `makeVariantBinding`                                                                      | Redesign | Branch on the tag. Key branches apart when reusing the same component with separate lifetimes.                                                                                                    |
| preview | `makeCustomBinding`                                                                       | Redesign | Replace custom read/write logic with props and an event handled by the owner.                                                                                                                     |
| preview | `makeCustomKeyedBinding`                                                                  | Redesign | Project keyed rows and route events by ID. Keep metadata on the parent side.                                                                                                                      |
| preview | `foldkit/binding` `initAndSet`, `initAndAppend`, `initAndInsert`, `makeInitIfMissingStep` | Redesign | Change membership in the parent. Let newly mounted children initialize once. Test duplicate insertion and startup effects.                                                                        |

### Earlier preview spellings

Use the pinned [preview upgrade notes](https://github.com/foldkit/foldkit/blob/54f8bcd443b4fd18952403a3d02e212abf872d58/packages/website/src/page/previewUpgrade.md)
as a dictionary. Leave the installed snapshot untouched.

| Source  | Earlier spelling                                         | Look up in this map                                           |
| ------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| preview | `Composition.makeReceive`                                | `makeInMessageUpdate`                                         |
| preview | `Definition.bindChild`, `makeBinding`, `makeMapBinding`  | Choose the Binding row by storage kind.                       |
| preview | `Definition.step`, `stepFields`, `stepNoop`              | `makeStep`, `makeFieldsStep`, `makeNoopStep`                  |
| preview | `Definition.command`, `mount`, `mountStream`, `resource` | `makeCommand`, `makeMount`, `makeMountStream`, `makeResource` |
| preview | `Update.combine`                                         | `Update.combineSteps`                                         |

## Effects and external systems

For paired spellings below the stable form comes first, then the preview
form. Reuse compatible service Layers. Replace the preview `EffectsLayer`
registrations with the new definitions and [provide their dependencies](../02_composition/20_providing-layers.ts).
If a Command writes to a resource that a Subscription reads, provide one
service for both at their common owner. Check cancellation by group with
[`Command.interrupt`](../06_forms/40_choosing-files.ts) and read
`h.isRunning` in the view.

| Source | Foldkit import and use                                                                                                          | Status     | Effect UI target and action                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both   | `foldkit/command` `Command.define` with `execute` / `makeCommand` with handler                                                  | Adaptation | Use `Command.make` for framework services alone. For app services use `Command.Service` with `toLayer`. Issue via `.run` and map success and typed failure to messages.                             |
| both   | `foldkit/subscription` `Subscription.make` with `dependenciesToStream` or `persistentEntry` / `makeSubscriptions` with handlers | Adaptation | Return `Subscription.make` entries from `subscriptions`. Include changing dependencies in the key. Omission closes the Stream's Scope.                                                              |
| both   | `foldkit/mount` `define`, `defineStream` with `execute` / `makeMount`, `makeMountStream`                                        | Adaptation | Attach `Mount.make` or [`Mount.makeStream`](../07_browser/10_mounts.ts) via `onMount`. Release widgets when the element leaves.                                                                     |
| both   | `foldkit/managedResource` `make` with acquire/release / `makeResource`, `makeManagedResources` with handlers                    | Redesign   | Use `Effect.acquireRelease` in a scoped service Layer for component lifetime. For changing dependencies use a keyed Subscription or a keyed child. Test release on replacement.                     |
| both   | `foldkit/port` `inbound`, `outbound`, `emit`                                                                                    | Redesign   | Wrap the host bridge in a service. Decode incoming payloads and send outbound data with a Command. Test disconnect and cleanup.                                                                     |
| both   | `foldkit/port` `Port.stream`, `Port.subscriptionEntry` (stable only)                                                            | Redesign   | Read the bridge service's Stream in `Subscription.make` and map each decoded value to a message.                                                                                                    |
| both   | `foldkit/http` `layer`                                                                                                          | Adaptation | Provide `FetchHttpClient.layer` from `effect/http`. Foldkit disables trace propagation by default. Check CORS and configure `HttpClient.TracerPropagationEnabled` for the intended requests.        |
| both   | `foldkit/dom` focus, scroll, modal helpers                                                                                      | Adaptation | Use `HtmlCommand.focus`, `HtmlCommand.scrollIntoView` or kit `Dialog`. Check focus after close.                                                                                                     |
| both   | `foldkit/render` `afterCommit`, `afterPaint`                                                                                    | Redesign   | Use an element mount for node availability or `HtmlCommand.waitForPaint` for frame timing. Test ordering.                                                                                           |
| both   | `foldkit/canvas` shapes and `view`                                                                                              | Adaptation | Rebuild with [`Canvas.view`](../07_browser/30_canvas.ts) and its shape types. Verify pixel ratio and pointer coordinates.                                                                           |
| both   | `foldkit/customElement` `define`                                                                                                | Adaptation | Consume a tag with [`Html.customElement`](../07_browser/50_custom-elements.ts). To publish an Effect UI component use [`BrowserHost.defineElement`](../07_browser/60_publishing-web-components.ts). |

## Data, routing and rendering

| Source | Foldkit import and use                                                             | Status     | Effect UI target and action                                                                                                                                                              |
| ------ | ---------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both   | `foldkit/asyncData` `Idle`, `Loading`, `Refreshing`, `Success`, `Stale`, `Failure` | Adaptation | Match Query results with `AsyncResult` from `effect/reactivity` or model explicit states with `UiSchema.TaggedEnum`. Test stale data during refresh and failure.                         |
| both   | `foldkit/experimental` namespace                                                   | Adaptation | Follow the three subpaths below. Recheck experimental contracts at the installed versions.                                                                                               |
| both   | `foldkit/experimental/query` `define`                                              | Adaptation | Define `Query.Service` and [read results in the component](../04_data/10_component-queries.ts). Preserve keys, invalidation and refetch rules.                                           |
| both   | `foldkit/experimental/machine` state transitions                                   | Redesign   | Model states as a tagged union. Branch on state in message handlers, preserve guards and test ignored transitions.                                                                       |
| both   | `foldkit/experimental/server` `renderToString`, `renderDocument`, `handleRequest`  | Adaptation | Use `HtmlServer.renderToHtml` and [hydrate](../09_server/20_hydration.ts) with matching props. Rebuild request routing and static generation separately.                                 |
| both   | `foldkit/experimental/server` `injectIntoTemplate`, `EntryResult`                  | Redesign   | Preserve [both response paths](#prerendering-and-hydration). Wrap only rendered pages in the HTML shell. Return complete responses directly.                                             |
| both   | `foldkit/fieldValidation` `makeRules`, `validateAll`                               | Adaptation | Use `Validation.make`. Store interaction state and derive errors with [validation rules](../06_forms/10_validation.ts).                                                                  |
| both   | `foldkit/file` `select`, `selectMultiple`, `readAsArrayBuffer`                     | Adaptation | Use [`HtmlFiles.pick`](../06_forms/40_choosing-files.ts) and `HtmlFiles.readAsBytes`. Check cancellation, byte representation and read errors. Keep File objects out of persisted state. |
| both   | `foldkit/calendar` `CalendarDate` and ISO codecs                                   | Adaptation | Convert date-only values to `DateTime` at the boundary. Verify the calendar day across zones and when writing the original format.                                                       |
| both   | `foldkit/url` `Url`, `fromString`, `toString`                                      | Adaptation | Use platform `URL` with an explicit base for relative URLs. Use typed routes for internal links. Check encoding and malformed inputs.                                                    |
| both   | `foldkit/route` `defineRouteUnion`, `param`, `query`, fallback                     | Adaptation | [`Route.make` and `Route.union`](../08_routing/10_routing.ts) describe paths, params and search. End with a catch-all and test parse/print round trips.                                  |
| both   | `foldkit/navigation` `pushUrl`, `replaceUrl`, `back`, `forward`, `load`            | Adaptation | Use `Router.push`, `Router.replace` and `Router.patchSearch` for typed routes. See [hrefs](#links-and-history), `Router.Back`, `Router.Forward` and `Router.Load`.                       |

### Links and history

- Declare every query key the app reads in the route's `search` schema.
  An undeclared key can survive in the address bar but be absent from
  `route.search`. Test a change from `?section=home` to `?section=library`
  on the same path. Check printed URLs against canonical links and redirects,
  since a path such as `/testing/scene/` prints as `/testing/scene`.
- Prefer an anchor for a search result. For programmatic path routing in a
  browser Command, resolve the href with `new URL(href, document.baseURI)`.
  For a same-origin app URL, pass `url.pathname + url.search + url.hash` to
  `router.navigate` on the `Router.Router` service. A query alone can select
  the wrong path. An absolute HTTP URL triggers a full load. Keep the origin
  on external links.
- Pushing from an intercepted link's click handler can duplicate history
  entries. Following a link to the current route reports the location again.
  A typed push to the same route can be silent. Test closing the search
  dialog in both cases and going Back once.
- Use `rel="external"` for a link that needs a fresh document, even on the
  same origin, such as a playground requiring different isolation headers.
  Check scroll and focus separately. `data-scroll="false"` preserves scroll
  on a link. `BrowserRouter.layer` accepts `focus: false` if the app manages
  focus itself.

### Prerendering and hydration

- Preserve both branches of Foldkit's `EntryResult`. For `Responded`, return
  the complete `Response` directly. Test a redirect with automatic following
  disabled and check its status and `Location` header. For `Rendered`, build
  the page with `HtmlServer.renderToHtml`, wrap it with
  `HtmlServer.document(template, page)` and carry the original status and
  headers into the HTTP response.
- For path routing pass `pathname + search` to `Router.static` as `url`.
  An absolute URL can match the catch-all. Assert the page heading and
  status for a known deep link and an unknown path.
- Put `<!--app-html-->` inside the mount element and include `</head>` and
  `</body>`. Let `HtmlServer.document` insert the head, markup and state.
  Keep app-owned metadata out of the shell. When assembling HTML yourself,
  preserve the rendered `data-eui` markers on managed links and meta tags.
  Check for duplicate canonical links after hydration.
- Hydration adopts the server Model. Supply matching browser props for data
  the view reads from props, or seed the Model in `init` for data owned by
  the component. Verify a prerendered listing survives the first update.

## UI controls

Look up `@foldkit/ui` namespace members by their subpath below. Targets
are from `effect/ui/kit` unless specified. Replace the old control's attribute
groups or embedded Model with the new [parts and event handlers](../11_kit/LLMS.md).
Update CSS selectors and test locators per part. Inspect the rendered DOM before reusing
styles. Test both a direct press on a trigger and a click on its associated
label.

| Foldkit part            | Foldkit selector  | Effect UI part       | Effect UI selector  |
| ----------------------- | ----------------- | -------------------- | ------------------- |
| Disclosure trigger      | `[data-open]`     | Collapsible trigger  | `[data-panel-open]` |
| Selected tab            | `[data-selected]` | Tabs tab             | `[data-active]`     |
| Current navigation link | `[data-current]`  | NavigationLinks link | `[data-active]`     |

| Source | Foldkit import            | Status     | Target and parity check                                                                                                                                         |
| ------ | ------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both   | `@foldkit/ui`             | Adaptation | Import individual controls. Distinguish view functions with callbacks from components with `onEmit`.                                                            |
| both   | `@foldkit/ui/anchor`      | Redesign   | Use the popup's positioning props or `Positioning.TrackPosition`. Recheck portal placement and clipping.                                                        |
| both   | `@foldkit/ui/animation`   | Redesign   | Use CSS and kit transition states. Own custom phases and guard against stale completions from `HtmlCommand.waitForAnimations` on reopen.                        |
| both   | `@foldkit/ui/button`      | Adaptation | `Button` with `onPress`. Verify submit and disabled behavior.                                                                                                   |
| both   | `@foldkit/ui/calendar`    | Adaptation | Control `Calendar` value and month via `Picked` and `RequestedMonth`. Supply today explicitly. Build separate month and year selection grids if required.       |
| both   | `@foldkit/ui/checkbox`    | Adaptation | Pass `checked` to `Checkbox` and handle `Toggled`. Verify form submission.                                                                                      |
| both   | `@foldkit/ui/combobox`    | Adaptation | `Combobox`. Check typed text, highlight and selection separately. Replay Home or End followed by Enter and Escape inside a dialog.                              |
| both   | `@foldkit/ui/datePicker`  | Adaptation | `DatePicker` for text entry. For a button-only picker consider `Popover` with `Calendar`. Recheck disabled dates and keyboard focus.                            |
| both   | `@foldkit/ui/dialog`      | Adaptation | `Dialog`. Mark the intended field with `initialFocus`. Exercise Escape, outside press and focus return in a browser.                                            |
| both   | `@foldkit/ui/disclosure`  | Adaptation | `Collapsible` with `open` and `Toggled`. Check hidden content lifetime. Implement a partially visible collapsed preview separately.                             |
| both   | `@foldkit/ui/dragAndDrop` | Redesign   | `SortableList` for one list or `SortableGroup` across lists. See [moving items between lists](#moving-items-between-lists). Test other drop targets separately. |
| both   | `@foldkit/ui/fieldset`    | Adaptation | `Fieldset`. Supply the legend and check disabled descendants.                                                                                                   |
| both   | `@foldkit/ui/fileDrop`    | Adaptation | `FileDrop`. Handle `Picked` and `Rejected` for drop and picker paths.                                                                                           |
| both   | `@foldkit/ui/hoverIntent` | Redesign   | `PreviewCard` for link previews or `Tooltip` for labels. Rebuild arbitrary delay policies and test keyboard focus.                                              |
| both   | `@foldkit/ui/input`       | Adaptation | `Input` with `onUpdate`. Wire the accessible label and error description.                                                                                       |
| both   | `@foldkit/ui/listbox`     | Redesign   | For a popup picker use `Select`. For a persistent listbox consider a native list or implement and test the required focus and selection rules.                  |
| both   | `@foldkit/ui/menu`        | Adaptation | `Menu`. Verify action items, roving focus and submenu dismissal.                                                                                                |
| both   | `@foldkit/ui/meter`       | Adaptation | `Meter`. Preserve the range, label and units.                                                                                                                   |
| both   | `@foldkit/ui/nav`         | Adaptation | `NavigationLinks`. Derive the current item from the route.                                                                                                      |
| both   | `@foldkit/ui/popover`     | Adaptation | `Popover`. Test positioning and non-modal dismissal.                                                                                                            |
| both   | `@foldkit/ui/progress`    | Adaptation | `Progress`. Check determinate and indeterminate states.                                                                                                         |
| both   | `@foldkit/ui/radioGroup`  | Adaptation | `RadioGroup` with `items` and `value`. Update on `Picked`.                                                                                                      |
| both   | `@foldkit/ui/select`      | Adaptation | Keep native selection with `h.select` and `h.option`. Kit `Select` is a custom popup with controlled `open` and `value`.                                        |
| both   | `@foldkit/ui/slider`      | Adaptation | `Slider` reports `Moved`. Check range limits, step and thumb count.                                                                                             |
| both   | `@foldkit/ui/switch`      | Adaptation | `Switch` with `checked` and `onToggle`. Verify keyboard activation.                                                                                             |
| both   | `@foldkit/ui/tabs`        | Adaptation | Control `Tabs` with `value` and `Selected`. Check inactive panel state.                                                                                         |
| both   | `@foldkit/ui/textarea`    | Adaptation | Use `h.textarea.value` and handle `input`. Retain labels and descriptions.                                                                                      |
| both   | `@foldkit/ui/toast`       | Adaptation | Render [`ToastProvider`](../11_kit/30_toasts.ts) in the shell. Use `Toaster` and `ToasterRelay` for service posts. Check roles, announcements and timeout.      |
| both   | `@foldkit/ui/tooltip`     | Adaptation | `Tooltip` and `TooltipProvider`. Check delay, focus and Escape.                                                                                                 |
| both   | `@foldkit/ui/virtualList` | Adaptation | Put `viewport` on a separate bounded `<div>` around `list`. Check height, rendered row count and scroll after prepending.                                       |

### Moving items between lists

Keep lists, item order and persistence in the component that owns the lists,
and render them together in one
[`SortableGroup`](https://github.com/Effect-TS/effect/blob/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/packages/effect/src/ui/kit/SortableGroup.ts).
Give each item an ID that is unique across lists. On `Moved`, compute the new
lists once and pass the result to both the Model update and the save Command.
Render announcements through the group's `status` part. Cancellation must
leave storage unchanged. Test a move into an empty list, cancellation and
reload.

Foldkit's Kanban example shows both sources: the
[stable update](https://github.com/foldkit/foldkit/blob/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/kanban/src/update.ts)
reads the drag Model and the
[preview Binding](https://github.com/foldkit/foldkit/blob/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/kanban/src/composition/dragAndDrop.ts)
folds drag events. Port its
[`Column.reorder`](https://github.com/foldkit/foldkit/blob/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/kanban/src/domain/column.ts)
and call it with `(columns, id, from.list, to.list, to.index)`. Splicing the
arrays alone leaves stale sort keys. The example changes columns with Tab. For
vertical lists the group uses Left and Right, so log a gap if the original
shortcut is required.

## Testing, development and companion packages

| Source | Foldkit import or package     | Status      | Target and action                                                                                                                                                                                                                             |
| ------ | ----------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both   | `foldkit/story`               | Adaptation  | Drive updates with [`Story`](../10_testing/10_story.ts) from `effect/ui/testing`. Resolve Commands explicitly.                                                                                                                                |
| both   | `foldkit/scene`               | Adaptation  | Use `Scene` from `effect/ui/testing` or [`HtmlScene`](../10_testing/30_scene.ts) from `effect/ui/html/testing`. Locate controls by role and assert events.                                                                                    |
| both   | `foldkit/test`                | Adaptation  | Split helpers between Story, Scene and [`HtmlPlay`](../10_testing/60_play.ts) for mounted interactions. Recheck lazy loading separately.                                                                                                      |
| both   | `foldkit/test/vitest` `setup` | Unsupported | Remove the Foldkit matcher setup. Rewrite assertions using the new locators and `@effect/vitest`.                                                                                                                                             |
| both   | `foldkit/model-preservation`  | Redesign    | Use DevTools Vite hot reload for development. Test [history restoration](../05_state/70_history-restore.ts) independently.                                                                                                                    |
| both   | `foldkit/devtools-protocol`   | Unsupported | Old frames and replay files have no compatibility guarantee. Recapture with `MessageLog` and [`Story.fromLog`](../10_testing/95_timeline.ts).                                                                                                 |
| both   | `foldkit/devtools-host`       | Unsupported | Retire custom host wiring or port it against the new DevTools interface.                                                                                                                                                                      |
| both   | `create-foldkit-app`          | Adaptation  | Follow the [starter instructions](../13_migrating-from-foldkit/LLMS.md#3-bootstrap-the-new-project) to create a separate project.                                                                                                             |
| both   | `@foldkit/vite-plugin`        | Redesign    | Start from the generated Vite config. Use `DevToolsVite.plugin` from `@effect/ui-devtools/node` for the workbench.                                                                                                                            |
| both   | `@foldkit/oxlint-plugin`      | Unsupported | Use the starter lint rules. Retain project-specific checks explicitly where the old rules enforced behavior.                                                                                                                                  |
| both   | `@foldkit/devtools`           | Adaptation  | Use [`@effect/ui-devtools`](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/packages/ui/devtools) for the new message log and overlay.                                                                      |
| both   | `@foldkit/devtools-mcp`       | Adaptation  | Reconfigure the client for the local Effect UI DevTools MCP server. Check tool names and dispatch settings.                                                                                                                                   |
| both   | `@foldkit/node` `serve`       | Redesign    | Build the Node HTTP host separately. See [`layerHttp`](../09_server/10_server-rendering.ts) in `effect/ui/html/HtmlServerHttp` for routed pages.                                                                                              |
| both   | `@foldkit/markdown`           | Adaptation  | Use [`Markdown` and `MarkdownParser`](../09_server/30_markdown.ts). Rebuild custom renderers and interactive islands.                                                                                                                         |
| both   | `@foldkit/markdown/vite`      | Adaptation  | Use `markdown` from `effect/ui/html/MarkdownVite` (pass `highlight` for build-time code highlighting and render with `Markdown.code`). Add `effect/ui/html/MarkdownContent` to compiler types. Decode imports with `Markdown.decodeDocument`. |

## Compare working examples

Each example has the same name in three pinned trees:
[stable](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples),
[preview](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples) and
[Effect UI](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui).
Compare the named behavior. The implementations can differ elsewhere.

| Example                 | Behavior                                                      |
| ----------------------- | ------------------------------------------------------------- |
| `counters`              | Keep IDs in the parent and a count in each keyed child        |
| `counter`               | Handle increment, decrement and reset                         |
| `auth`                  | Restore a session and choose the logged-in or logged-out view |
| `routing`               | Parse deep links and drive people search from the URL         |
| `weather`               | Submit a ZIP code and handle a failed forecast request        |
| `interrupting-commands` | Cancel an upload or all uploads                               |
| `canvas-art`            | Animate balls on a canvas                                     |
| `snake`                 | Drive the game with keyboard input and clock ticks            |
| `web-components`        | Consume color pickers and a QR code element                   |

In `counters`, trace `ClickedIncrement` for one row. Stable wraps it in
`GotCounterMessage` with the row ID and calls `foldCounter(id)`. The preview
routes it through the keyed `CountersBinding`. In Effect UI, `Counter.ts`
handles the increment locally. The parent in `Counters.ts` owns the IDs and
keys each child by ID. All three parents handle removal directly.
