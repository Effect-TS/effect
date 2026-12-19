/**
 * A Linux host for `effect/ui`'s HTML vocabulary: draws `Html.component`
 * trees with GTK 4 widgets on `@nativescript/linux`, or on
 * `@nativescript/linux-napi` in Node.js, Bun or Deno, with no WebView.
 *
 * **Details**
 *
 * The host keeps the HTML tree in memory and, after each flush, lays it out
 * with its own flex and grid engine and hands a {@link Backend} a flat list
 * of positioned items with a GTK style sheet that styles each one. The GTK
 * backend places a `GtkEntry`, `GtkButton`, `GtkLabel` or `GtkBox` per item
 * on a `GtkFixed` in a `GtkScrolledWindow`, rebuilt on each flush, and opens
 * a modal `GtkWindow` per open modal dialog. A custom `Backend` draws
 * anywhere, such as in tests.
 *
 * **Example** (Starting an app)
 *
 * ```ts
 * import { LinuxHost } from "@effect/ui-nativescript-desktop"
 * import { Counter } from "./Counter.ts"
 *
 * await LinuxHost.run(Counter, {}, { title: "Counter" })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import type * as Scope from "effect/Scope"
import type * as Component from "effect/ui/Component"
import type * as Html from "effect/ui/html/Html"
import type * as Renderer from "effect/ui/Renderer"
import type * as View from "effect/ui/View"
import { makeFrameHost } from "./internal/desktopFrames.ts"
import { paletteOf, toCssRgba } from "./internal/desktopStyles.ts"
import { dialogTitle, makeDesktopContext, mountWith } from "./internal/desktopTree.ts"
import { type GObject, type GtkApi, gtkGlobals, useGtkModule } from "./internal/linuxRuntime.ts"

/**
 * A node of the HTML tree `LinuxHost` keeps: an element, a text node, or the
 * host's root.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface LinuxNode {
  readonly kind: "root" | "element" | "text"
  /** The lowercase tag; `#text` for a text node and `#root` for the host's root. */
  readonly tag: string
  parent: LinuxNode | undefined
  readonly children: Array<LinuxNode>
  /** A text node's text. */
  text: string
  /** The `class` attribute. */
  className: string
  id: string
  readonly attrs: Record<string, string | undefined>
  /** The properties the renderer set, such as a controlled `value` or `open`. */
  readonly props: Record<string, unknown>
  /** The element's handlers, as the renderer gave them; the host dispatches to them. */
  handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  dispatch: Renderer.Dispatch | undefined
}

/**
 * Passes when a root component renders HTML or is host-neutral, and otherwise
 * names the host its vocabulary requires.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type LinuxRoot<V> = [Renderer.HostOf<V>] extends [Html.Host] ? unknown
  : {
    readonly "LinuxHost.mount shows HTML elements. This root's vocabulary needs": Renderer.HostOf<V>
  }

/**
 * A color with channels from 0 to 1.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface RgbaColor {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

/**
 * An item's frame, in pixels.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * The style the host resolved for an element from its tag, classes and
 * attributes. Lengths are in pixels; a `borderRadius` of `999` or more is
 * fully rounded.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface BoxStyle {
  readonly display: "flex" | "grid" | "block" | "none"
  readonly flexDirection: "column" | "row"
  readonly gridCols: number
  readonly alignItems: "stretch" | "center" | "flex-start" | "flex-end"
  readonly justifyContent: "flex-start" | "center" | "flex-end" | "space-between"
  readonly flexGrow: number
  readonly gap: number
  readonly padTop: number
  readonly padRight: number
  readonly padBottom: number
  readonly padLeft: number
  readonly marginTop: number
  readonly marginBottom: number
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly fullWidth: boolean
  readonly backgroundColor?: RgbaColor | undefined
  readonly borderColor?: RgbaColor | undefined
  readonly borderWidth: number
  readonly borderRadius: number
  readonly color: RgbaColor
  readonly fontSize: number
  readonly fontWeight: "regular" | "medium" | "semibold" | "bold"
  readonly textAlign: "left" | "center" | "right"
  readonly strikethrough: boolean
}

/**
 * One element to draw: its frame relative to the window's or dialog's
 * content, its resolved style, and the CSS class and rule that style it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface WidgetItem {
  readonly node: LinuxNode
  /** Relative to the window's or dialog's content. */
  readonly frame: Rect
  readonly style: BoxStyle
  /** The text the element shows: its own text and that of its `span`s. */
  readonly text: string | undefined
  /** A `button`, an `a`, or an element with a `click` handler. */
  readonly isInteractive: boolean
  readonly isInput: boolean
  readonly inputValue: string
  readonly placeholder: string
  /** Unique within one frame: the tag and the item's index. */
  readonly widgetKey: string
  readonly cssClass: string
  readonly cssRule: string
}

/**
 * Draws the items the host lays out. `run` uses GTK 4; pass your own to
 * {@link makeHost} to draw elsewhere.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Backend {
  readonly mode: "gtk4" | "custom"
  /** `stylesheet` holds every item's `cssRule` and a `window.efui-root` rule for the window. */
  readonly renderFrame: (
    items: ReadonlyArray<WidgetItem>,
    stylesheet: string,
    contentHeight: number,
    viewportWidth: number,
    dark: boolean
  ) => void
  /** Shows an open modal `dialog`; call `onClose` when the user closes it. Returns a handle for the other dialog calls. */
  readonly openDialog?:
    | ((
      dialog: LinuxNode,
      items: ReadonlyArray<WidgetItem>,
      stylesheet: string,
      width: number,
      height: number,
      dark: boolean,
      onClose: () => void
    ) => unknown)
    | undefined
  readonly updateDialog?:
    | ((
      handle: unknown,
      items: ReadonlyArray<WidgetItem>,
      stylesheet: string,
      width: number,
      height: number,
      dark: boolean
    ) => void)
    | undefined
  readonly closeDialog?: ((handle: unknown) => void) | undefined
  readonly setTitle?: ((title: string) => void) | undefined
  readonly dispose?: (() => void) | undefined
}

/**
 * Options accepted by {@link makeHost}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MakeHostOptions {
  /** The width the root lays out in. */
  readonly getViewportWidth: () => number
  readonly getDarkMode: () => boolean
  readonly backend: Backend
  /** Called whenever the document `<title>` changes, after `backend.setTitle`. */
  readonly onTitle?: ((title: string) => void) | undefined
  /**
   * Runs `Mount.make` and `Mount.makeStream` work. Off by default: the
   * `effect/ui/kit` mounts read a browser DOM and fail their component on
   * the host's nodes.
   */
  readonly runsMounts?: boolean | undefined
}

/**
 * The `Renderer.Host` {@link makeHost} returns, with the root to mount into
 * and the operations a backend drives.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Handle extends Renderer.Host<LinuxNode> {
  /** The node to mount into. Its first element is drawn as the root. */
  readonly root: LinuxNode
  /** Lays out and draws the tree again, as after a flush. */
  readonly relayout: () => void
  /** The items last drawn in the window. */
  readonly items: () => ReadonlyArray<WidgetItem>
  /** The style sheet last drawn with them. */
  readonly stylesheet: () => string
  /** The items last drawn in an open `dialog`'s window. */
  readonly dialogItems: (dialog: LinuxNode) => ReadonlyArray<WidgetItem>
  /** Sends `click` for `node`, and `submit` to its form when it is a submit button. */
  readonly click: (node: LinuxNode) => void
  /** Reports the user changing `node`'s value as `input` and `change`. */
  readonly input: (node: LinuxNode, value: string) => void
  /** Closes the host's dialogs and the backend. */
  readonly dispose: () => void
}

/**
 * Options accepted by {@link mount} and {@link mountEffect}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MountOptions<V extends View.Elements, RF = never, Events = unknown> {
  /** Receives the root's events in emission order, as for `Renderer.mount`. */
  readonly onEmit?: ((event: Events) => void) | undefined
  readonly fallback?:
    | ((
      failure: AsyncResult.Failure<never, unknown>,
      h: View.WithTags<never, {}, V>
    ) => View.Content<never, RF>)
    | undefined
  readonly query?: Renderer.QueryOptions | undefined
  readonly head?: boolean | undefined
}

/**
 * Options accepted by {@link run}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface RunOptions<V extends View.Elements, RF = never, Events = unknown, R = never>
  extends MountOptions<V, RF, Events>
{
  /** The window title until the tree sets `Head.title`. */
  readonly title?: string | undefined
  /** Defaults to `460`. */
  readonly width?: number | undefined
  /** Defaults to `840`. */
  readonly height?: number | undefined
  /** `dark` draws the dark palette; anything else draws the light one. */
  readonly appearance?: "system" | "light" | "dark" | undefined
  /** Provides the services the app requires. */
  readonly layer?: Layer.Layer<R, never, never> | undefined
  readonly runsMounts?: boolean | undefined
  /** Closes the app after this many milliseconds, such as for a smoke test. `@nativescript/linux-napi` only. */
  readonly autoCloseMs?: number | undefined
}

const fontWeightOf = (weight: BoxStyle["fontWeight"]): number =>
  weight === "bold" ? 700 : weight === "semibold" ? 600 : weight === "medium" ? 500 : 400

const cssRuleOf = (cssClass: string, style: BoxStyle): string => {
  const decls = [
    `color: ${toCssRgba(style.color)};`,
    `font-size: ${Math.round(style.fontSize)}px;`,
    `font-weight: ${fontWeightOf(style.fontWeight)};`,
    `background-color: ${style.backgroundColor ? toCssRgba(style.backgroundColor) : "transparent"};`,
    "background-image: none;",
    style.borderColor && style.borderWidth > 0
      ? `border: ${style.borderWidth}px solid ${toCssRgba(style.borderColor)};`
      : "border: none;"
  ]
  if (style.borderRadius > 0) decls.push(`border-radius: ${style.borderRadius}px;`)
  decls.push(`padding: ${style.padTop}px ${style.padRight}px ${style.padBottom}px ${style.padLeft}px;`)
  decls.push("box-shadow: none;")
  return `.${cssClass} { ${decls.join(" ")} }`
}

const stylesheetOf = (items: ReadonlyArray<WidgetItem>, dark: boolean): string => {
  const pal = paletteOf(dark)
  const rootRule = `window.efui-root { background-color: ${toCssRgba(pal.background)}; color: ${
    toCssRgba(pal.foreground)
  }; }`
  return [rootRule, ...items.map((item) => item.cssRule)].join("\n")
}

/**
 * Builds the `Renderer.Host` for HTML trees drawn by `backend`. Mount into its
 * `root`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeHost = (options: MakeHostOptions): Handle => {
  const { backend } = options
  let latestStylesheet = ""
  const frames = makeFrameHost<LinuxNode, WidgetItem>({
    getViewportWidth: options.getViewportWidth,
    getDarkMode: options.getDarkMode,
    runsMounts: options.runsMounts ?? false,
    onTitle: (title) => {
      backend.setTitle?.(title)
      options.onTitle?.(title)
    },
    toItem: (item, index) => {
      const cssClass = `efui-n${index}`
      return { ...item, widgetKey: `${item.node.tag}-${index}`, cssClass, cssRule: cssRuleOf(cssClass, item.style) }
    },
    render: (items, contentHeight, viewportWidth, dark) => {
      latestStylesheet = stylesheetOf(items, dark)
      backend.renderFrame(items, latestStylesheet, contentHeight, viewportWidth, dark)
    },
    openDialog: backend.openDialog &&
      ((dialog, items, width, height, dark, onClose) =>
        backend.openDialog!(dialog, items, stylesheetOf(items, dark), width, height, dark, onClose)),
    updateDialog: backend.updateDialog &&
      ((dialogHandle, items, width, height, dark) =>
        backend.updateDialog!(dialogHandle, items, stylesheetOf(items, dark), width, height, dark)),
    closeDialog: backend.closeDialog,
    dispose: backend.dispose
  })
  const handle: Handle = {
    ...frames.host,
    root: frames.root,
    relayout: frames.relayout,
    items: frames.items,
    stylesheet: () => latestStylesheet,
    dialogItems: frames.dialogItems,
    click: (node) => frames.click(node),
    input: frames.input,
    dispose: frames.dispose
  }
  darkModes.set(handle, options.getDarkMode)
  return handle
}

const darkModes = new WeakMap<Handle, () => boolean>()

const makeContext = (handle: Handle) => makeDesktopContext(handle, { isDark: darkModes.get(handle) ?? (() => false) })

/**
 * Provides `Renderer.Renderer`, `Html.Host` and the `HtmlSubscription`
 * services for `host`. Mount into `host.root` with `Renderer.mount`; `host`
 * stays the caller's to dispose.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = (host: Handle): Layer.Layer<Renderer.Renderer | Html.Host> =>
  Layer.succeedContext(makeContext(host))

/**
 * Mounts an HTML component tree into `host.root` for the life of the current
 * Scope, returning its `Renderer.Root`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const mountEffect = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & LinuxRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  host: Handle,
  options?: MountOptions<V, RF, Events> | undefined
): Effect.Effect<
  Renderer.Root<Model, Msg, Props>,
  never,
  Exclude<R | RF | RP, Html.Host> | Scope.Scope
> => mountWith(component, props, host.root, makeContext(host), options)

/**
 * A Layer that mounts an HTML component tree into `host.root` for as long as
 * the Layer is alive.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const mount = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & LinuxRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  host: Handle,
  options?: MountOptions<V, RF, Events> | undefined
): Layer.Layer<never, never, Exclude<R | RF | RP, Html.Host>> =>
  Layer.effectDiscard(mountEffect(component, props, host, options)) as any

const connectSignal = (
  gtk: GtkApi,
  instance: GObject,
  signal: string,
  handler: () => boolean | void,
  returnsBool = false
): () => void => {
  const interop = gtk.interop ?? (globalThis as { interop?: GtkApi["interop"] }).interop
  if (interop === undefined) return () => {}
  const { types } = interop
  const callback = interop.callback(
    () => {
      const result = handler()
      return returnsBool ? (result ? 1 : 0) : undefined
    },
    { returns: returnsBool ? types.int32 : types.void, args: [types.pointer, types.pointer] }
  )
  const handlerId = gtk.g_signal_connect_data(instance, signal, callback, null, null, 0)
  return () => {
    // Referencing the callback keeps it alive for as long as GTK can call it.
    void callback
    try {
      gtk.g_signal_handler_disconnect?.(instance, handlerId)
    } catch {
      // The widget may already be destroyed.
    }
  }
}

// GTK_STYLE_PROVIDER_PRIORITY_APPLICATION and GTK_ORIENTATION_VERTICAL.
const PRIORITY_APPLICATION = 600
const ORIENTATION_VERTICAL = 1

interface DialogHandle {
  readonly id: number
  readonly dialogWin: GObject
  readonly windowDisconnect: () => void
  readonly contentDisconnects: Array<() => void>
}

const createGtk4Backend = (
  gtk: GtkApi,
  rootWindow: GObject,
  scroller: GObject,
  handle: () => Handle | undefined,
  title: () => string
): Backend => {
  const cssProvider = gtk.gtk_css_provider_new()
  const display = gtk.gdk_display_get_default?.()
  if (display && cssProvider) {
    gtk.gtk_style_context_add_provider_for_display?.(display, cssProvider, PRIORITY_APPLICATION)
  }
  let mainCss = ""
  const dialogCss = new Map<number, string>()
  let nextDialogId = 1
  const syncCss = () => {
    if (!cssProvider) return
    const parts = [mainCss, ...dialogCss.values()]
    gtk.gtk_css_provider_load_from_string?.(cssProvider, parts.filter(Boolean).join("\n"))
  }
  const scopeDialogCss = (id: number, stylesheet: string): string => {
    const scopeClass = `efui-dlg-${id}`
    return stylesheet.replace(/\.efui-n(\d+)/g, `.${scopeClass} .efui-n$1`)
  }
  const disconnectAll = (list: Array<() => void>) => {
    for (const disconnect of list) disconnect()
    list.length = 0
  }
  const active: Array<() => void> = []

  const buildFixed = (
    items: ReadonlyArray<WidgetItem>,
    width: number,
    height: number,
    disconnects: Array<() => void>
  ): GObject => {
    const fixed = gtk.gtk_fixed_new()
    gtk.gtk_widget_set_size_request?.(fixed, Math.round(width), Math.round(height))
    for (const item of items) {
      let widget: GObject
      if (item.isInput) {
        const entry = gtk.gtk_entry_new()
        if (item.placeholder) gtk.gtk_entry_set_placeholder_text?.(entry, item.placeholder)
        if (item.inputValue) gtk.gtk_editable_set_text?.(entry, item.inputValue)
        disconnects.push(connectSignal(gtk, entry, "changed", () => {
          handle()?.input(item.node, String(gtk.gtk_editable_get_text?.(entry) ?? ""))
        }))
        widget = entry
      } else if (item.isInteractive) {
        const button = gtk.gtk_button_new()
        if (item.text) {
          const label = gtk.gtk_label_new(item.text)
          gtk.gtk_label_set_wrap?.(label, 1)
          gtk.gtk_button_set_child?.(button, label)
        }
        disconnects.push(connectSignal(gtk, button, "clicked", () => {
          handle()?.click(item.node)
        }))
        widget = button
      } else if (item.text) {
        const label = gtk.gtk_label_new(item.text)
        gtk.gtk_label_set_wrap?.(label, 1)
        gtk.gtk_label_set_xalign?.(
          label,
          item.style.textAlign === "center" ? 0.5 : item.style.textAlign === "right" ? 1 : 0
        )
        widget = label
      } else {
        widget = gtk.gtk_box_new(ORIENTATION_VERTICAL, 0)
      }
      gtk.gtk_widget_add_css_class?.(widget, item.cssClass)
      gtk.gtk_widget_set_size_request?.(
        widget,
        Math.max(1, Math.round(item.frame.width)),
        Math.max(1, Math.round(item.frame.height))
      )
      gtk.gtk_fixed_put(fixed, widget, item.frame.x, item.frame.y)
    }
    return fixed
  }

  return {
    mode: "gtk4",
    renderFrame: (items, stylesheet, contentHeight, viewportWidth) => {
      disconnectAll(active)
      mainCss = stylesheet
      syncCss()
      gtk.gtk_scrolled_window_set_child(scroller, buildFixed(items, viewportWidth, contentHeight, active))
    },
    openDialog: (dialog, items, stylesheet, width, height, _dark, onClose) => {
      const id = nextDialogId++
      const dialogWin = gtk.gtk_window_new()
      gtk.gtk_window_set_title?.(dialogWin, dialogTitle(dialog) || title())
      gtk.gtk_window_set_default_size?.(dialogWin, Math.round(width), Math.round(height))
      gtk.gtk_window_set_modal?.(dialogWin, 1)
      gtk.gtk_window_set_transient_for?.(dialogWin, rootWindow)
      gtk.gtk_widget_add_css_class?.(dialogWin, "efui-root")
      gtk.gtk_widget_add_css_class?.(dialogWin, `efui-dlg-${id}`)
      dialogCss.set(id, scopeDialogCss(id, stylesheet))
      syncCss()
      const windowDisconnect = connectSignal(gtk, dialogWin, "close-request", () => {
        onClose()
        return false
      }, true)
      const contentDisconnects: Array<() => void> = []
      gtk.gtk_window_set_child(dialogWin, buildFixed(items, width, height, contentDisconnects))
      gtk.gtk_window_present(dialogWin)
      const dialogHandle: DialogHandle = { id, dialogWin, windowDisconnect, contentDisconnects }
      return dialogHandle
    },
    updateDialog: (raw, items, stylesheet, width, height) => {
      const dialogHandle = raw as DialogHandle | undefined
      if (!dialogHandle?.dialogWin) return
      disconnectAll(dialogHandle.contentDisconnects)
      dialogCss.set(dialogHandle.id, scopeDialogCss(dialogHandle.id, stylesheet))
      syncCss()
      gtk.gtk_window_set_child(
        dialogHandle.dialogWin,
        buildFixed(items, width, height, dialogHandle.contentDisconnects)
      )
    },
    closeDialog: (raw) => {
      const dialogHandle = raw as DialogHandle | undefined
      if (!dialogHandle) return
      dialogHandle.windowDisconnect()
      disconnectAll(dialogHandle.contentDisconnects)
      dialogCss.delete(dialogHandle.id)
      syncCss()
      try {
        gtk.gtk_window_destroy?.(dialogHandle.dialogWin)
      } catch {
        // The window may already be destroyed.
      }
    },
    setTitle: (next) => {
      try {
        gtk.gtk_window_set_title?.(rootWindow, next)
      } catch {
        // The window may already be destroyed.
      }
    },
    dispose: () => {
      disconnectAll(active)
      dialogCss.clear()
    }
  }
}

const napiModule = "@nativescript/linux-napi"

/**
 * Starts a Linux app that renders `component` in a GTK 4 window. Inside the
 * `@nativescript/linux` runtime it calls GTK through the runtime's globals;
 * otherwise it loads `@nativescript/linux-napi`.
 *
 * **Details**
 *
 * With `@nativescript/linux-napi`, the returned promise runs the GLib main
 * loop and resolves once the window closes. Under `@nativescript/linux`, the
 * runtime owns the main loop and the promise resolves once the window shows.
 * The window keeps the width it opened with.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const run = async <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & LinuxRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  options?: RunOptions<V, RF, Events, Exclude<R | RF | RP, Html.Host>> | undefined
): Promise<void> => {
  const width = options?.width ?? 460
  const height = options?.height ?? 840
  let title = options?.title ?? ""
  const isDark = (): boolean => options?.appearance === "dark"

  let gtk = gtkGlobals()
  const usingNapi = gtk === undefined
  if (gtk === undefined) {
    const loaded = (await import(napiModule)) as { readonly default?: GtkApi } & GtkApi
    gtk = loaded.default ?? loaded
    useGtkModule(gtk)
  }
  const api = gtk

  api.gtk_init?.()
  const window = api.gtk_window_new()
  api.gtk_window_set_title?.(window, title)
  api.gtk_window_set_default_size?.(window, width, height)
  api.gtk_widget_add_css_class?.(window, "efui-root")
  const scroller = api.gtk_scrolled_window_new()
  api.gtk_window_set_child(window, scroller)

  let handle: Handle | undefined
  const backend = createGtk4Backend(api, window, scroller, () => handle, () => title)
  handle = makeHost({
    getViewportWidth: () => width,
    getDarkMode: isDark,
    backend,
    onTitle: (next) => {
      title = next
    },
    runsMounts: options?.runsMounts
  })

  const app = mount(component, props, handle, options)
  const provided = options?.layer ? Layer.provide(app, options.layer) : app
  Effect.runFork(Layer.launch(provided as Layer.Layer<never>))

  api.gtk_window_present(window)

  const runGLib = api.runGLib
  if (!usingNapi || runGLib === undefined) return
  await new Promise<void>((resolve) => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      handle?.dispose()
      api.stopGLib?.()
      resolve()
    }
    connectSignal(api, window, "close-request", () => {
      finish()
      return false
    }, true)
    if (options?.autoCloseMs) {
      setTimeout(() => {
        api.gtk_window_destroy?.(window)
        finish()
      }, options.autoCloseMs)
    }
    runGLib()
  })
}
