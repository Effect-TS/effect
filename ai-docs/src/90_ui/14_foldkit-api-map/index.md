---
title: "Foldkit API map (preview)"
description: "Find Effect UI replacements, redesigns and gaps by Foldkit import path, including preview Blocks, UI controls and tooling."
---

Use this with the [migration playbook](../13_migrating-from-foldkit/LLMS.md).
Look up the original import and the feature's source. **both** covers
[stable 0.171.1](https://github.com/foldkit/foldkit/blob/fc919b58e85de5603ca20d15ef7900eb43572d5e/packages/foldkit/package.json)
and the [Blocks and Layers preview](https://github.com/foldkit/foldkit/blob/54f8bcd443b4fd18952403a3d02e212abf872d58/packages/foldkit/package.json).
Rows group related functions and types by contract. Check the installed
declarations for overloads and canary differences.

- **Equivalent** means the stated use can move with a rename.
- **Adaptation** keeps the concept but changes the call or wiring.
- **Redesign** changes who owns the behavior or how it works.
- **Unsupported** means the indicated contract has no direct replacement.
  Record the affected journey, fallback, owner and acceptance test in your
  notes. Do the same for any unlisted symbol before relying on it.

Unless qualified, core targets come from `effect/ui` and browser targets
from `effect/ui/html`. `Schema`, `Effect`, `Layer` and `DateTime` come from
`effect`. Start with [a complete component](../01_basics/01_component.ts).

## Models, views and startup

| Source  | Foldkit import and use                                             | Status      | Effect UI target and action                                                                                                                                      |
| ------- | ------------------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both    | `foldkit` namespace exports                                        | Adaptation  | Import the modules below from their public entry points. Keep compatible Effect domain Schemas.                                                                  |
| both    | `foldkit/schema` `defineTaggedUnion`, `taggedStruct`               | Adaptation  | Use `UiSchema.TaggedEnum` for UI tags or `Schema.TaggedStruct` for domain variants. Check encoded payloads.                                                      |
| both    | `foldkit/message` `defineMessageUnion`                             | Adaptation  | Declare `message` with `UiSchema.TaggedEnum` and handle each tag in `update`. Separate outward `events`.                                                         |
| both    | `foldkit/struct` `modifyFields(model, transforms)` on plain fields | Equivalent  | `UiStruct.evolve(model, transforms)` accepts the same field updaters. Inside an update use `$.evolve`. Recheck generic `makeModifyFieldsFor` helpers separately. |
| both    | `foldkit/update` result, Commands, `withOutMessage`                | Adaptation  | Return the Model for a pure change or chain `$.evolve`, `.run` and `.emit`. Map every result channel.                                                            |
| both    | `foldkit/html` builders, attributes, document view                 | Adaptation  | `Html.component(...).make` supplies `h`. Chain attributes, `.on` and `.children`. Move title and metadata to `head` with `Head`.                                 |
| both    | `foldkit/brand` `brandViewResult`                                  | Unsupported | Drop the Vite-injected vnode stamp. Key distinct component branches explicitly and test remounts.                                                                |
| stable  | `foldkit/runtime` `makeApplication`, `makeElement`                 | Redesign    | Turn flags into root props. Mount the root in the target element with `BrowserHost.mount`.                                                                       |
| preview | `foldkit/program` `Program.make({ block, layer })`, `makeElement`  | Redesign    | Mount a root component with props. Supply platform Layers at the entry and feature dependencies at their owners.                                                 |
| both    | `foldkit/runtime` `run`, `embed`, `hydrate`                        | Adaptation  | Launch the mount Layer with `Layer.launch` and `Effect.runFork`. Keep a way to stop embedded roots. Use `HtmlHydrate.hydrate` for server HTML.                   |
| both    | `foldkit/runtime` crash view and slow warnings                     | Unsupported | Use child `fallback` and `onFailure` for local failures. Design a root failure screen and timing telemetry separately. Test both.                                |

## Children and state ownership

Read [children, keys and events](../02_composition/10_children.ts) before
porting a fold. An event reports something the parent needs. Private child
messages stay inside the child.

| Source  | Foldkit import and use                                                       | Status      | Effect UI target and action                                                                                                                                      |
| ------- | ---------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stable  | `foldkit/submodel` `defineView`, `h.submodel`                                | Redesign    | Call `Child(h, { props, onEmit })`. Move the child Model, init and update together.                                                                              |
| stable  | `Got*Message`, `foldkit/update` `foldChild`, `foldChildAt`, `foldChildStep`  | Redesign    | Remove routing wrappers. Map child events to parent messages. Capture the row ID in the handler.                                                                 |
| stable  | `foldChildInit`, `foldChildInits`                                            | Redesign    | Initialize on child mount. Lift work that must run even for hidden children to an owner that stays mounted.                                                      |
| stable  | `Reflect`, `Reflect2`, `reflect*`                                            | Redesign    | Pass live values as controlled props. Send edits up as events.                                                                                                   |
| both    | Parent reads a child selector or overwrites child state                      | Redesign    | Lift the source value or emit the fact. Use a changed key for a [full reset](../05_state/20_resetting-a-draft.ts).                                               |
| preview | `foldkit/block` `Block.make`, `makeLayer`, contract and implementation types | Redesign    | Use a component with props, Model, message and events. Choose [`Feature.Service`](../02_composition/30_feature-services.ts) only for a swappable implementation. |
| preview | `makeComposition`, `makeInit`, `InitArgs`                                    | Adaptation  | Trace `bindings` and mounts into the view. Read seed props such as `initialTitle` once in `init`.                                                                |
| preview | `makeUpdate`, `makeView`, `h.block`, `embedView`                             | Redesign    | Put handlers and view in `.make`. Render the child directly and pass current inputs through props.                                                               |
| preview | `makeOutMessageFold` and OutMessage policies                                 | Adaptation  | Declare child `events`. In `onEmit` map each event to a parent message or deliberately return `undefined`.                                                       |
| preview | `makeInMessageUpdate`, `InformedOf*`                                         | Redesign    | Read current props in the view or subscription. Decide if a former notification also triggered work.                                                             |
| preview | `Requested*` InMessages                                                      | Unsupported | Parents cannot dispatch to a child. Control the desired state, lift the operation or remount to reset. Preserve repeated requests if each must run.              |
| preview | `makeStep`, `makeFieldsStep`, `makeNoopStep`                                 | Adaptation  | Use pure helpers and `$.evolve`. Return `$.model` for a no-op.                                                                                                   |
| preview | `makeCommandsStep`, `makeOutMessageStep`                                     | Adaptation  | Compute arguments from the intended Model, then `.run` Commands or `.emit` events.                                                                               |
| both    | `Update.combine` (stable), `Update.combineSteps` (preview)                   | Adaptation  | Apply pure changes in order. For dependent I/O issue the second Command from the first result handler.                                                           |
| preview | `foldkit/internal/block`                                                     | Unsupported | Remove internal graph and evidence imports. Express the public inputs and outputs as Schemas.                                                                    |

### Preview Bindings

These constructors are methods on the parent Block. The separate
`foldkit/binding` entry supplies initialization helpers. Preserve domain
identity and the intended lifetime even if the storage shape disappears.

| Source  | Binding                                                                                   | Status   | Component tree                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| preview | `makeRequiredFieldBinding`                                                                | Redesign | Render one child. Omit the key only for a unique instance of that component under this parent.                             |
| preview | `makeOptionalFieldBinding`                                                                | Redesign | Render conditionally. Lift any draft that must survive absence.                                                            |
| preview | `makeOptionalKeyedFieldBinding`                                                           | Redesign | Render when present and key by the selected identity.                                                                      |
| preview | `makeKeyedArrayBinding`                                                                   | Redesign | Keep ordered IDs or domain rows and key children by stable ID.                                                             |
| preview | `makeRecordBinding`                                                                       | Redesign | Render entries keyed by record key. Specify display order separately.                                                      |
| preview | `makeHashMapBinding`                                                                      | Redesign | Map domain keys to unique stable strings. Check collisions.                                                                |
| preview | `makeVariantBinding`                                                                      | Redesign | Branch on the tag. Key branches apart when reusing the same component with separate lifetimes.                             |
| preview | `makeCustomBinding`                                                                       | Redesign | Replace custom read/write logic with props and an event handled by the owner.                                              |
| preview | `makeCustomKeyedBinding`                                                                  | Redesign | Project keyed rows and route events by ID. Keep metadata on the parent side.                                               |
| preview | `foldkit/binding` `initAndSet`, `initAndAppend`, `initAndInsert`, `makeInitIfMissingStep` | Redesign | Change membership in the parent. Let newly mounted children initialize once. Test duplicate insertion and startup effects. |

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

| Source  | Foldkit import and use                                                                                                          | Status     | Effect UI target and action                                                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both    | `foldkit/command` `Command.define` with `execute` / `makeCommand` with handler                                                  | Adaptation | `Command.make` or `Command.Service` with `toLayer`. Issue via `.run`. Map success and typed failure to messages. Check `Command.interrupt` by group and `h.isRunning`.                       |
| both    | `foldkit/subscription` `Subscription.make` with `dependenciesToStream` or `persistentEntry` / `makeSubscriptions` with handlers | Adaptation | Return `Subscription.make` entries from `subscriptions`. Include changing dependencies in the key. Omission closes the Stream's Scope.                                                       |
| both    | `foldkit/mount` `define`, `defineStream` with `execute` / `makeMount`, `makeMountStream`                                        | Adaptation | Attach `Mount.make` or [`Mount.makeStream`](../07_browser/10_mounts.ts) via `onMount`. Release widgets when the element leaves.                                                              |
| both    | `foldkit/managedResource` `make` with acquire/release / `makeResource`, `makeManagedResources` with handlers                    | Redesign   | Use `Effect.acquireRelease` in a scoped service Layer for component lifetime. For changing dependencies use a keyed Subscription or a keyed child. Test release on replacement.              |
| both    | `foldkit/port` `inbound`, `outbound`, `emit`                                                                                    | Redesign   | Wrap the host bridge in a service. Decode incoming payloads and send outbound data with a Command. Test disconnect and cleanup.                                                              |
| stable  | `foldkit/port` `Port.stream` or `Port.subscriptionEntry`                                                                        | Redesign   | Consume the service Stream in a Subscription and map each decoded value to a message.                                                                                                        |
| preview | `foldkit/port` `Port.stream` inside a named Subscription handler                                                                | Redesign   | Move the handler’s Stream mapping into `Subscription.make` and read from the bridge service.                                                                                                 |
| both    | `foldkit/http` `layer`                                                                                                          | Adaptation | Provide `FetchHttpClient.layer` from `effect/http`. Foldkit disables trace propagation by default. Check CORS and configure `HttpClient.TracerPropagationEnabled` for the intended requests. |
| both    | `foldkit/dom` focus, scroll, modal helpers                                                                                      | Adaptation | Use `HtmlCommand.focus`, `HtmlCommand.scrollIntoView` or kit `Dialog`. Check focus after close.                                                                                              |
| both    | `foldkit/render` `afterCommit`, `afterPaint`                                                                                    | Redesign   | Use an element mount for node availability or `HtmlCommand.waitForPaint` for frame timing. Test ordering.                                                                                    |
| both    | `foldkit/canvas` shapes and `view`                                                                                              | Adaptation | Rebuild with `Canvas.view` and its shape types. Verify pixel ratio and pointer coordinates.                                                                                                  |
| both    | `foldkit/customElement` `define`                                                                                                | Adaptation | Consume a tag with `Html.customElement`. To publish an Effect UI component use [`BrowserHost.defineElement`](../07_browser/60_publishing-web-components.ts).                                 |

## Data, routing and rendering

| Source | Foldkit import and use                                                             | Status     | Effect UI target and action                                                                                                                                                       |
| ------ | ---------------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both   | `foldkit/asyncData` `Idle`, `Loading`, `Refreshing`, `Success`, `Stale`, `Failure` | Adaptation | Match Query results with `AsyncResult` from `effect/reactivity` or model explicit states with `UiSchema.TaggedEnum`. Test stale data during refresh and failure.                  |
| both   | `foldkit/experimental` namespace                                                   | Adaptation | Follow the three subpaths below. Recheck experimental contracts at the installed versions.                                                                                        |
| both   | `foldkit/experimental/query` `define`                                              | Adaptation | Define `Query.Service` and [read results in the component](../04_data/10_component-queries.ts). Preserve keys, invalidation and refetch rules.                                    |
| both   | `foldkit/experimental/machine` state transitions                                   | Redesign   | Model states as a tagged union. Branch on state in message handlers, preserve guards and test ignored transitions.                                                                |
| both   | `foldkit/experimental/server` `renderToString`, `renderDocument`, `handleRequest`  | Adaptation | Use `HtmlServer.renderToHtml` or `HtmlServer.document` and [hydrate](../09_server/20_hydration.ts) with matching props. Rebuild request routing and static generation separately. |
| both   | `foldkit/fieldValidation` `makeRules`, `validateAll`                               | Adaptation | Use `Validation.make`. Store interaction state and derive errors with [validation rules](../06_forms/10_validation.ts).                                                           |
| both   | `foldkit/file` `select`, `selectMultiple`, `readAsArrayBuffer`                     | Adaptation | Use `HtmlFiles.pick` and `HtmlFiles.readAsBytes`. Check cancellation, byte representation and read errors. Keep File objects out of persisted state.                              |
| both   | `foldkit/calendar` `CalendarDate` and ISO codecs                                   | Adaptation | Convert date-only values to `DateTime` at the boundary. Verify the calendar day across zones and when writing the original format.                                                |
| both   | `foldkit/url` `Url`, `fromString`, `toString`                                      | Adaptation | Use platform `URL` with an explicit base for relative URLs. Use typed routes for internal links. Check encoding and malformed inputs.                                             |
| both   | `foldkit/route` `defineRouteUnion`, `param`, `query`, fallback                     | Adaptation | [`Route.make` and `Route.union`](../08_routing/10_routing.ts) describe paths, params and search. End with a catch-all and test parse/print round trips.                           |
| both   | `foldkit/navigation` `pushUrl`, `replaceUrl`, `back`, `forward`, `load`            | Adaptation | Use route links, `Router.push`, `Router.replace` and `Router.patchSearch`. Check `Router.Back`, `Router.Forward` and `Router.Load` for history and external navigation.           |

## UI controls

Look up `@foldkit/ui` namespace members by their subpath below. Targets
are from `effect/ui/kit` unless specified. Replace the old control's attribute
groups or embedded Model with the new [parts and event handlers](../11_kit/LLMS.md).
Keep application CSS and verify semantics against the rendered DOM.

| Source | Foldkit import            | Status     | Target and parity check                                                                                                                        |
| ------ | ------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| both   | `@foldkit/ui`             | Adaptation | Import individual controls. Distinguish view functions with callbacks from components with `onEmit`.                                           |
| both   | `@foldkit/ui/anchor`      | Redesign   | Use the popup's positioning props or `Positioning.TrackPosition`. Recheck portal placement and clipping.                                       |
| both   | `@foldkit/ui/animation`   | Redesign   | Use CSS and kit transition states. For custom exits wait with `HtmlCommand.waitForAnimations` before removal.                                  |
| both   | `@foldkit/ui/button`      | Adaptation | `Button` with `onPress`. Verify submit and disabled behavior.                                                                                  |
| both   | `@foldkit/ui/calendar`    | Adaptation | Control `Calendar` value and month via `Picked` and `RequestedMonth`. Supply today explicitly.                                                 |
| both   | `@foldkit/ui/checkbox`    | Adaptation | Pass `checked` to `Checkbox` and handle `Toggled`. Verify form submission.                                                                     |
| both   | `@foldkit/ui/combobox`    | Adaptation | `Combobox`. Distinguish typed search text, highlighted option and selection.                                                                   |
| both   | `@foldkit/ui/datePicker`  | Adaptation | `DatePicker`. Control value, open state and month. Check disabled dates.                                                                       |
| both   | `@foldkit/ui/dialog`      | Adaptation | `Dialog`. Exercise Escape, outside press and focus return.                                                                                     |
| both   | `@foldkit/ui/disclosure`  | Adaptation | `Collapsible` with `open` and `Toggled`. Check hidden content lifetime.                                                                        |
| both   | `@foldkit/ui/dragAndDrop` | Redesign   | `SortableList` for one list or `SortableGroup` across lists. See Kanban below. Test other drop targets separately.                             |
| both   | `@foldkit/ui/fieldset`    | Adaptation | `Fieldset`. Supply the legend and check disabled descendants.                                                                                  |
| both   | `@foldkit/ui/fileDrop`    | Adaptation | `FileDrop`. Handle `Picked` and `Rejected` for drop and picker paths.                                                                          |
| both   | `@foldkit/ui/hoverIntent` | Redesign   | `PreviewCard` for link previews or `Tooltip` for labels. Rebuild arbitrary delay policies and test keyboard focus.                             |
| both   | `@foldkit/ui/input`       | Adaptation | `Input` with `onUpdate`. Wire the accessible label and error description.                                                                      |
| both   | `@foldkit/ui/listbox`     | Redesign   | For a popup picker use `Select`. For a persistent listbox consider a native list or implement and test the required focus and selection rules. |
| both   | `@foldkit/ui/menu`        | Adaptation | `Menu`. Verify action items, roving focus and submenu dismissal.                                                                               |
| both   | `@foldkit/ui/meter`       | Adaptation | `Meter`. Preserve the range, label and units.                                                                                                  |
| both   | `@foldkit/ui/nav`         | Adaptation | `NavigationLinks`. Derive the current item from the route.                                                                                     |
| both   | `@foldkit/ui/popover`     | Adaptation | `Popover`. Test positioning and non-modal dismissal.                                                                                           |
| both   | `@foldkit/ui/progress`    | Adaptation | `Progress`. Check determinate and indeterminate states.                                                                                        |
| both   | `@foldkit/ui/radioGroup`  | Adaptation | `RadioGroup` with `items` and `value`. Update on `Picked`.                                                                                     |
| both   | `@foldkit/ui/select`      | Adaptation | Keep native selection with `h.select` and `h.option`. Kit `Select` is a custom popup with controlled `open` and `value`.                       |
| both   | `@foldkit/ui/slider`      | Adaptation | `Slider` reports `Moved`. Check range limits, step and thumb count.                                                                            |
| both   | `@foldkit/ui/switch`      | Adaptation | `Switch` with `checked` and `onToggle`. Verify keyboard activation.                                                                            |
| both   | `@foldkit/ui/tabs`        | Adaptation | Control `Tabs` with `value` and `Selected`. Check inactive panel state.                                                                        |
| both   | `@foldkit/ui/textarea`    | Adaptation | Use `h.textarea.value` and handle `input`. Retain labels and descriptions.                                                                     |
| both   | `@foldkit/ui/toast`       | Adaptation | Render [`ToastProvider`](../11_kit/30_toasts.ts) in the shell. Use `Toaster` and `ToasterRelay` for service posts.                             |
| both   | `@foldkit/ui/tooltip`     | Adaptation | `Tooltip` and `TooltipProvider`. Check delay, focus and Escape.                                                                                |
| both   | `@foldkit/ui/virtualList` | Adaptation | `VirtualList`. Test measured heights, stable row IDs and scroll position after prepending.                                                     |

## Testing, development and companion packages

| Source | Foldkit import or package     | Status      | Target and action                                                                                                                                                        |
| ------ | ----------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| both   | `foldkit/story`               | Adaptation  | Drive updates with `Story` from `effect/ui/testing`. Resolve Commands explicitly.                                                                                        |
| both   | `foldkit/scene`               | Adaptation  | Use `Scene` from `effect/ui/testing` or `HtmlScene` from `effect/ui/html/testing`. Locate controls by role and assert events.                                            |
| both   | `foldkit/test`                | Adaptation  | Split helpers between Story, Scene and [`HtmlPlay`](../10_testing/60_play.ts) for mounted interactions. Recheck lazy loading separately.                                 |
| both   | `foldkit/test/vitest` `setup` | Unsupported | Remove the Foldkit matcher setup. Rewrite assertions using the new locators and `@effect/vitest`.                                                                        |
| both   | `foldkit/model-preservation`  | Redesign    | Use DevTools Vite hot reload for development. Test [history restoration](../05_state/70_history-restore.ts) independently.                                               |
| both   | `foldkit/devtools-protocol`   | Unsupported | Old frames and replay files have no compatibility guarantee. Recapture with `MessageLog` and `Story.fromLog`.                                                            |
| both   | `foldkit/devtools-host`       | Unsupported | Retire custom host wiring or port it against the new DevTools interface.                                                                                                 |
| both   | `create-foldkit-app`          | Adaptation  | Follow the [starter instructions](../13_migrating-from-foldkit/LLMS.md#3-bootstrap-the-new-project) to create a separate project.                                        |
| both   | `@foldkit/vite-plugin`        | Redesign    | Start from the generated Vite config. Use `DevToolsVite.plugin` from `@effect/ui-devtools/node` for the workbench.                                                       |
| both   | `@foldkit/oxlint-plugin`      | Unsupported | Use the starter lint rules. Retain project-specific checks explicitly where the old rules enforced behavior.                                                             |
| both   | `@foldkit/devtools`           | Adaptation  | Use [`@effect/ui-devtools`](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/packages/ui/devtools) for the new message log and overlay. |
| both   | `@foldkit/devtools-mcp`       | Adaptation  | Reconfigure the client for the local Effect UI DevTools MCP server. Check tool names and dispatch settings.                                                              |
| both   | `@foldkit/node` `serve`       | Redesign    | Build the Node HTTP host separately. See `layerHttp` in `effect/ui/html/HtmlServerHttp` for routed pages.                                                                |
| both   | `@foldkit/markdown`           | Adaptation  | Use [`Markdown` and `MarkdownParser`](../09_server/30_markdown.ts). Rebuild custom renderers and interactive islands.                                                    |

## Compare working examples

Compare the named behavior in these pinned sources. The implementations can
differ elsewhere. In `counters`, trace `ClickedIncrement` for one row. Stable
wraps it in `GotCounterMessage` with the row ID and calls `foldCounter(id)`.
The preview routes it through the keyed `CountersBinding`. In Effect UI,
`Counter.ts` handles the increment locally. The parent in `Counters.ts` owns
the IDs and keys each child by ID. All three parents handle removal directly.

| Source | Behavior                                                      | Stable before                                                                                                                                | Preview before                                                                                                                               | Effect UI after                                                                                                                                  |
| ------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| both   | Keep IDs in the parent and a count in each keyed child        | [counters](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/counters/src)                           | [counters](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/counters/src)                           | [counters](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/counters/src)                           |
| both   | Handle increment, decrement and reset                         | [counter](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/counter/src)                             | [counter](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/counter/src)                             | [counter](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/counter/src)                             |
| both   | Restore a session and choose the logged-in or logged-out view | [auth](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/auth/src)                                   | [auth](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/auth/src)                                   | [auth](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/auth/src)                                   |
| both   | Parse deep links and drive people search from the URL         | [routing](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/routing/src)                             | [routing](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/routing/src)                             | [routing](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/routing/src)                             |
| both   | Submit a ZIP code and handle a failed forecast request        | [weather](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/weather/src)                             | [weather](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/weather/src)                             | [weather](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/weather/src)                             |
| both   | Cancel an upload or all uploads                               | [interrupting-commands](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/interrupting-commands/src) | [interrupting-commands](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/interrupting-commands/src) | [interrupting-commands](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/interrupting-commands/src) |
| both   | Animate balls on a canvas                                     | [canvas-art](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/canvas-art/src)                       | [canvas-art](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/canvas-art/src)                       | [canvas-art](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/canvas-art/src)                       |
| both   | Drive the game with keyboard input and clock ticks            | [snake](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/snake/src)                                 | [snake](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/snake/src)                                 | [snake](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/snake/src)                                 |
| both   | Consume color pickers and a QR code element                   | [web-components](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/web-components/src)               | [web-components](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/web-components/src)               | [web-components](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/examples/ui/web-components/src)               |

### Kanban ownership example

The [stable update](https://github.com/foldkit/foldkit/blob/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/kanban/src/update.ts)
reads the drag Model to announce moves. The
[preview Binding](https://github.com/foldkit/foldkit/blob/54f8bcd443b4fd18952403a3d02e212abf872d58/examples/kanban/src/composition/dragAndDrop.ts)
folds drag events. For either source, keep columns, card order and persistence
in the board. Render the lists together in one
[`SortableGroup`](https://github.com/Effect-TS/effect/blob/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/packages/effect/src/ui/kit/SortableGroup.ts).
Give each card a unique ID across columns. On `Moved`, call the ported
`Column.reorder(columns, id, from.list, to.list, to.index)` and pass the
result to both the Model update and the save Command. This preserves the
[domain helper's sort key calculation](https://github.com/foldkit/foldkit/blob/fc919b58e85de5603ca20d15ef7900eb43572d5e/examples/kanban/src/domain/column.ts).
Splicing the arrays alone leaves stale sort keys. Render announcements
through the group's `status` part. Cancellation must leave storage unchanged.

Check the keyboard instructions before reusing them. Foldkit's example
uses Tab to change columns. For vertical lists the group uses Left and Right.
If the original shortcut is required, log that difference and resolve it
before cutover. Test a move into an empty column, cancellation and reload.
