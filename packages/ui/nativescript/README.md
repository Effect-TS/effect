# `@effect/ui-nativescript`

NativeScript hosts for `effect/ui`. `MasonHost` renders `Html.component` trees on native iOS and Android views, laid out with CSS Flexbox and Grid by [MasonKit](https://github.com/triniwiz/mason). The same component runs in the browser and on a device. `NativeScriptHost` renders the `NativeScript` vocabulary, whose tags are `@nativescript/core` views.

## Requirements

- Peer dependencies: `effect`, `@nativescript/core` (`^9.1.0`), and `@triniwiz/nativescript-masonkit`
- A NativeScript 9 app on iOS or Android

## Modules

- `MasonHost`: `run`, which starts the app; `mount`, `mountEffect`, and `layer` for a container view you own; `makeHost`, the `Renderer.Host`; `Extension`, for elements the host draws itself; and the built-in `selectExtension`, `svgExtension`, `videoExtension` and `dialogExtension`, which `defaultExtensions` composes
- `MasonDialog`: `DialogPresenter`, which shows `<dialog>`, and the presenters `makeTopLayerPresenter`, `makeWindowPresenter` and `makeModalPresenter`
- `NativeScript`: the vocabulary of `@nativescript/core` views, with `component`, `ref`, the event payloads, and the `Host` service
- `NativeScriptHost`: `run`, `mount`, `mountEffect`, and `layer` for `NativeScript` components; `makeHost`, the `Renderer.Host`
- `NativeScriptCommand`: `focus`, `blur`, `measure`, and `animate` on refs
- `NativeScriptList`: virtual list windowing backed by `effect/ui/Virtualizer`, kept in a component's Model; it reads no host
- `NativeScriptKeyboard`: the `Keyboard` service, `watchKeyboard` (a Subscription to its height and phase), the `DismissKeyboard` Command, `dockedComposerStyle`, and `layer`, which reads the iOS and Android keyboards
- `NativeScriptMotion`: animations on the UI thread, Core Animation on iOS and a `ViewPropertyAnimator` on Android: the `track` Mount, the `animateTo` Command, and the `MotionDriver` service
- `NativeScriptCrash`: crash reports and `fallback` screens for a failed root, for the HTML and NativeScript vocabularies
- `NativeScriptDevTools`: sends the app's `MessageLog` to an `@effect/ui-devtools` server
- `Platform`: host-agnostic `Haptics`, `DeviceInfo`, `AppLifecycle` and `Clipboard` services, with browser implementations in `layerWeb`; it imports nothing from NativeScript
- `NativeScriptPlatform`: the `Platform` services on iOS and Android, with no plugins
- `@effect/ui-nativescript/testing`: `TestMasonView`, in-memory views for running the host in Node; `TestDialogPresenter`, a presenter that records open dialogs; `TestKeyboard`, `TestMotion` and `TestPlatform`, test implementations of the services above
- `@effect/ui-nativescript/node`: `MasonPostcss`, the build-time PostCSS pipeline for Tailwind v4 stylesheets

## An app

The app's entry module renders a component with `MasonHost.run`:

```ts
// src/app.ts
import * as MasonHost from "@effect/ui-nativescript/MasonHost"
import { Counter } from "./Counter.ts"

MasonHost.run(Counter, {}, { title: "Counter" })
```

`run` puts the tree in a MasonKit `Scroll` inside a `Page` and `Frame`, turns on MasonKit's CSS preflight unless `preflight` is `false`, and keeps the `ActionBar` title in step with `Head.title`. `actionBarHidden` hides the bar for apps that draw their own header, and `layer` provides the services the app requires. `createRoot` replaces the default root: it receives `mountInto`, to call with the container to render into.

To render into a view of your own, such as one page of an existing app, use `MasonHost.mount` (a Layer) or `MasonHost.mountEffect` (scoped, returning the `Renderer.Root`).

## Elements

Each HTML tag gets a MasonKit view that keeps the tag as its CSS type, so `button { ... }` and Tailwind classes apply as they do in a browser. Block, phrasing and list tags, headings, tables, `<a>`, `<img>`, `<input>`, `<textarea>`, and `<label>` render natively; `<select>`, `<svg>`, `<video>` and `<dialog>` come from the built-in [extensions](#extensions); an unknown tag renders as a block. `MakeHostOptions.elements` replaces the class for a tag.

- **Controlled props.** `value`, `checked`, `selected`, `open`, and `popoverOpen` hold what the app set: a user edit the app rejects is reverted, as in the browser host.
- **Forms.** A `<button>` submits its form, `submit` carries the form's fields, and Return in a single-line input submits.
- **Text inputs.** On iOS, `type`, `inputmode`, `autocapitalize`, `autocorrect`, `spellcheck`, `enterkeyhint`, and `autocomplete` set the keyboard, and in an app started with `run`, tapping outside a field dismisses it.
- **Links.** A tapped `<a href>` whose click handler does not prevent it navigates the `Router` in context when the routes parse it, and opens `http(s):`, `mailto:`, `tel:` and `sms:` URLs with the system. `onNavigate` takes over.
- **Asset URLs.** There is no document origin, so root-relative `src` and `poster` URLs, `<source src>` included, resolve against `assetBaseUrl` (such as `~/assets` or a CDN), or through `resolveUrl`.
- **Accessibility.** Buttons and links are native accessibility elements labelled with their text unless they have `aria-label`, and ARIA roles map to native accessibility roles.

`Html.Host` and the `HtmlSubscription` services work natively: focus, blur, measuring and `requestSubmit` on refs, animation frames, media queries over the screen size and appearance, and app resume and suspend as window focus and blur.

## Dialogs

A `<dialog>` keeps its place in the logical tree, but a `DialogPresenter` shows it outside its parent. In an app started with `run`, dialogs render in a top layer stacked above the `Frame`, so they keep MasonKit layout and the page's CSS, with their content inside the safe area. Under `mount`, `mountEffect`, `layer`, or `run` with `createRoot`, the host attaches a top layer to the app window when the first dialog opens, and uses a native modal if there is no window yet. `MakeHostOptions.dialogPresenter` replaces the presenter.

In the top layer, `.modal(open)` shows the dialog centered over a dimmed backdrop, and a tap on the backdrop raises `cancel`: the Model decides whether it closes. `.open(open)` and the `open` attribute show it centered with no backdrop. A `<dialog>` used as a popover (`popoverOpen`) has no backdrop and is stretched over the safe area, for components that position their own content. On Android the back button raises `cancel` for the top dialog.

`<dialog data-presentation="sheet">` shows as a native sheet: a `UISheetPresentationController` on iOS and a dialog window docked to the bottom on Android. A sheet the user dismisses raises `close`. It reads these attributes:

- `data-detents` (iOS): `medium`, `large`, or both, comma separated. Both by default.
- `data-grabber="false"` (iOS) hides the grabber.
- `data-corner-radius` (iOS): the corner radius in points. 24 by default.
- `data-undimmed-medium="true"` (iOS) leaves the content behind a medium sheet undimmed and interactive.
- `data-dismissable="false"` stops the user dismissing it.

## Select, SVG and video

- **`<select>`** shows its selected option's label, and a tap opens the platform's action dialog (`Dialogs.action`) listing the enabled options, `<optgroup>` children included. The option picked sets `value` and raises `input` then `change`, as a user edit does.
- **`<svg>`** draws `<path>`, `<circle>`, `<ellipse>`, `<rect>`, `<line>`, `<polyline>` and `<polygon>`, grouped by `<g>`, `<a>` and nested `<svg>`, with `viewBox`, `preserveAspectRatio`, `transform`, the fill and stroke presentation attributes, and `currentColor` from the element's CSS `color`. Gradient and pattern paints use their fallback colour, if any. Its `width` and `height` attributes size it unless CSS does.
- **`<video>`** fills its CSS box with `AVPlayerViewController` on iOS and `VideoView` on Android. It plays `src` or the first `<source>` whose type the platform can play, shows `poster` until playback starts, reads `controls`, `autoplay`, `muted` and `loop`, and raises `play`, `pause`, `ended` and `loadedmetadata`.

## Extensions

An `Extension` adds an element that the core host would render as a plain block: one whose native view is drawn from its logical subtree, or shown outside its parent. The four built-in extensions, for `<select>`, `<svg>`, `<video>` and `<dialog>`, are on by default. `extensions` replaces them: pass `[]` to turn them off, or list the ones to keep. When you pass `extensions`, `dialogPresenter` has no effect, so pass `MasonHost.dialogExtension(presenter)` yourself.

```ts
import type { View } from "@nativescript/core"

const gauge: MasonHost.Extension = {
  make: (host) => {
    const dirty = new Set<View>()
    return {
      ownsChildren: (tag) => tag === "gauge",
      inserted: (node) => {
        const parent = host.parentOf(node)
        if (host.isElement(parent) && host.tagOf(parent) === "gauge") dirty.add(parent)
      },
      commit: () => {
        for (const view of dirty) drawGauge(view, host.childrenOf(view))
        dirty.clear()
      }
    }
  }
}

MasonHost.run(App, {}, { host: { extensions: [...MasonHost.defaultExtensions(), gauge] } })
```

`make` runs once per host. Its hooks run for every element and act on the ones the extension owns; a hook that returns `true` has handled the call. The children of an element whose tag `ownsChildren` accepts stay in the host's logical tree only, and `commit` runs after each flush.

## NativeScript views

`NativeScript.component` defines a component whose `h` builds `@nativescript/core` views directly: the layouts `stackLayout`, `flexboxLayout`, `gridLayout`, `wrapLayout`, `absoluteLayout`, `dockLayout`, `scrollView` and `contentView`, and the controls `label`, `button`, `textField`, `textView`, `switch`, `slider`, `progress`, `activityIndicator`, `image` and `searchBar`.

```ts
import * as NativeScript from "@effect/ui-nativescript/NativeScript"
import * as NativeScriptHost from "@effect/ui-nativescript/NativeScriptHost"

const Counter = NativeScript.component({ name: "Counter", model, message: Message }).make({
  init: () => ({ count: 0 }),
  update: { Tapped: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    h.stackLayout.style({ padding: 16 }).children(
      h.label.text(`Count: ${model.count}`),
      h.button.text("+1").on("tap", Message.Tapped())
    )
})

NativeScriptHost.run(Counter, {}, { title: "Counter" })
```

Layouts hold views only. Text is the `text` property of a `label`, `button` or text input, and a string child is an error. `style` sets properties of the view's `style`, and `row`, `col`, `rowSpan`, `colSpan` and `dock` place a view in its `gridLayout` or `dockLayout`.

- **Events.** Every view raises `tap`, `loaded` and `unloaded`. `textField` and `textView` add `textChange`, `returnPress`, `focus` and `blur`; `searchBar` adds `textChange`, `submit` and `clear`; `switch` has `checkedChange` and `slider` `valueChange`. Payloads are plain data, such as `{ value }` and `{ checked }`.
- **Controlled props.** `text`, `checked` and `value` hold what the app set: an edit the Model doesn't follow is reverted.
- **Commands.** Name a view with `NativeScript.ref("field", "textField")` and `.ref(...)`, then issue `NativeScriptCommand.focus`, `blur`, `measure` or `animate` with it. `focus`, `blur` and `measure` take a function that maps their result to a message.

`run` renders the tree in a `ContentView` inside a `Page` and `Frame`, which shows the tree's first view, and keeps the `ActionBar` title in step with `Head.title`. `mount` and `mountEffect` render into a view of your own: a layout keeps its own children and gets the tree's views after them. `MakeHostOptions.elements` adds or replaces the view class for a tag.

## Tailwind and PostCSS

`@nativescript/tailwind` deletes the declarations and `@media` rules NativeScript core can't apply, including ones MasonKit lays out, such as `grid-template-columns`, `gap` and `flex-grow`. `MasonPostcss.plugins` runs `@tailwindcss/postcss`, then `@nativescript/tailwind`, and restores what it deleted, with the unit handling it gives the declarations it keeps. Along the way it flattens CSS nesting, converts `oklch()`, `lab()` and `color-mix()` colors to sRGB, splits `padding-inline` and the other logical axis shorthands into physical sides, and rewrites `@media` queries into the `min-width`/`max-width` form core evaluates, dropping the ones it can't.

It runs in Node, from the bundler config. Install `postcss`, `postcss-nesting`, `@tailwindcss/postcss` and `@nativescript/tailwind` in the app:

```ts
// vite.config.ts
import { MasonPostcss } from "@effect/ui-nativescript/node"
import { defineConfig } from "vite"

export default defineConfig({
  css: { postcss: { plugins: MasonPostcss.plugins({ projectRoot: import.meta.dirname }) } }
})
```

`tailwind` passes options to `@tailwindcss/postcss`, or `false` leaves it out. `MasonPostcss.plugin` is the step after Tailwind on its own, for a chain you assemble yourself.

## Platform

NativeScript's iOS and Android runtimes have no ICU, so the host installs `Intl.DateTimeFormat`, `Intl.NumberFormat` and `toLocaleString` when it starts, formatting through `NSDateFormatter` and `NSNumberFormatter` on iOS and `android.icu` on Android. A runtime whose own `Intl` works keeps it.

`effect/ui/kit` components render, and by default `runsMounts` selectively runs `@effect/ui-nativescript/` mounts while safely skipping browser-DOM mounts from `effect/ui/kit`. Pass `runsMounts: true` for trees whose mounts are all host-neutral, `runsMounts: false` to disable all mounts, or a custom stand-in function.

## Platform services

Components that read the device through `Platform`'s services run unchanged on a device, in a browser and in tests. Provide the implementation where the app starts:

```ts
import { MasonHost, NativeScriptPlatform } from "@effect/ui-nativescript"

MasonHost.run(App, {}, { layer: NativeScriptPlatform.layer })
```

`Platform.layerWeb` provides the same services in a browser, and `TestPlatform.layer` in tests, recording the haptics played. Android haptics need the `VIBRATE` permission.

## Keyboard and motion

`NativeScriptKeyboard.layer` provides `Keyboard`, which `watchKeyboard` and `DismissKeyboard.layer` require. On iOS it observes UIKit's keyboard notifications. On Android it observes `ViewTreeObserver` layout passes and reads `ViewCompat.getRootWindowInsets`, leaving `@nativescript/core`'s edge-to-edge inset listener intact.

`NativeScriptMotion.track` and `animateTo` animate the view directly unless a `MotionDriver` is provided; `TestMotion` records them instead. `track` runs automatically under `MasonHost`'s default selective `runsMounts`.

## DevTools

`NativeScriptDevTools.layer()` streams the app's `MessageLog` to an `@effect/ui-devtools` server, `effect-ui-devtools`, as a `native` session, at `http://127.0.0.1:4774` by default. On an Android emulator or device, forward the port first with `adb reverse tcp:4774 tcp:4774`; the emulator's `10.0.2.2` alias doesn't work, because the server rejects WebSockets whose `Origin` isn't loopback. NativeScript has no global `WebSocket`, so install a polyfill that provides one, or provide a `Socket.WebSocketConstructor` to `NativeScriptDevTools.layerWebSocket`. Keep the layer out of release builds.

## Testing

`TestMasonView.make` creates in-memory views, so a host runs under Vitest with `@nativescript/core` and MasonKit mocked:

```ts
it("increments", () =>
  Effect.gen(function*() {
    const root = TestMasonView.make("div")
    const counter = yield* MasonHost.mountEffect(Counter, {}, root, {
      host: { createElement: TestMasonView.make }
    })
    TestMasonView.find(root, (view) => view.id === "increment")[0]!.emit("click")
    yield* Effect.sleep("10 millis")
    assert.strictEqual(counter.model()?.count, 1)
  }).pipe(Effect.scoped, Effect.runPromise))
```

`TestMasonView.find` searches the native subtree, `TestMasonView.textContent` reads its text, and `emit` raises a native event on a view.

`TestDialogPresenter.make` records the dialogs the host opens instead of showing them. Pass its `presenter` as `dialogPresenter`; `openDialogs` holds each open dialog's view, mode, and the `onCancel` and `onClose` callbacks a user dismissal or a platform close would call.
