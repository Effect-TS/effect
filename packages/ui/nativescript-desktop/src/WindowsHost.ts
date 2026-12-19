/**
 * A Windows host for `effect/ui`'s HTML vocabulary: draws `Html.component`
 * trees with WinUI 3 controls on `@nativescript/windows`, or with XAML Islands
 * or WinRT Composition visuals on `@nativescript/windows-napi` in Node.js,
 * Bun or Deno, with no WebView.
 *
 * **Details**
 *
 * The host keeps the HTML tree in memory and, after each flush, lays it out
 * with its own flex and grid engine and hands a {@link Backend} a flat list
 * of positioned items: inputs, interactive elements, text and boxes. The XAML
 * backends draw them as `TextBox`, `Button`, `TextBlock` and `Border`
 * controls on a `Canvas`, rebuilt on each flush. The Composition backend,
 * used when XAML Islands is unavailable, paints only backgrounds and borders,
 * and reports clicks by position. A custom `Backend` draws anywhere, such as
 * in tests.
 *
 * **Example** (Starting an app)
 *
 * ```ts
 * import { WindowsHost } from "@effect/ui-nativescript-desktop"
 * import { Counter } from "./Counter.ts"
 *
 * await WindowsHost.run(Counter, {}, { title: "Counter" })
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
import { hitTest, makeFrameHost } from "./internal/desktopFrames.ts"
import { paletteOf, toByteArgb } from "./internal/desktopStyles.ts"
import { dialogTitle, makeDesktopContext, mountWith } from "./internal/desktopTree.ts"
import {
  type CornerRadius,
  type Thickness,
  type WindowsGlobals,
  type WindowsNapiModule,
  type WindowsNative,
  windowsRuntime,
  type XamlCanvasLike,
  type XamlNamespace,
  type XamlScrollViewerLike,
  type XamlWindowConstructor,
  type XamlWindowLike
} from "./internal/windowsRuntime.ts"

/**
 * A node of the HTML tree `WindowsHost` keeps: an element, a text node, or the
 * host's root.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface WindowsNode {
  readonly kind: "root" | "element" | "text"
  /** The lowercase tag; `#text` for a text node and `#root` for the host's root. */
  readonly tag: string
  parent: WindowsNode | undefined
  readonly children: Array<WindowsNode>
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
export type WindowsRoot<V> = [Renderer.HostOf<V>] extends [Html.Host] ? unknown
  : {
    readonly "WindowsHost.mount shows HTML elements. This root's vocabulary needs": Renderer.HostOf<V>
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
 * content, its resolved style, and what it shows.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface VisualItem {
  readonly node: WindowsNode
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
}

/**
 * Draws the items the host lays out. `run` picks WinUI 3, XAML Islands or
 * WinRT Composition; pass your own to {@link makeHost} to draw elsewhere.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Backend {
  readonly mode: "winui" | "xaml-islands" | "composition" | "custom"
  readonly renderFrame: (
    items: ReadonlyArray<VisualItem>,
    contentHeight: number,
    viewportWidth: number,
    dark: boolean
  ) => void
  /** Shows an open modal `dialog`; call `onClose` when the user closes it. Returns a handle for the other dialog calls. */
  readonly openDialog?:
    | ((
      dialog: WindowsNode,
      items: ReadonlyArray<VisualItem>,
      width: number,
      height: number,
      dark: boolean,
      onClose: () => void
    ) => unknown)
    | undefined
  readonly updateDialog?:
    | ((handle: unknown, items: ReadonlyArray<VisualItem>, width: number, height: number, dark: boolean) => void)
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
export interface Handle extends Renderer.Host<WindowsNode> {
  /** The node to mount into. Its first element is drawn as the root. */
  readonly root: WindowsNode
  /** Lays out and draws the tree again, as after a flush, such as when the window resizes. */
  readonly relayout: () => void
  /** The items last drawn in the window. */
  readonly items: () => ReadonlyArray<VisualItem>
  /** The items last drawn in an open `dialog`'s window. */
  readonly dialogItems: (dialog: WindowsNode) => ReadonlyArray<VisualItem>
  /** Clicks the topmost interactive item at `(x, y)` in the window. Returns whether one was there. */
  readonly clickAt: (x: number, y: number) => boolean
  /** Sends `click` for `node`, and `submit` to its form when it is a submit button. */
  readonly click: (node: WindowsNode) => void
  /** Reports the user changing `node`'s value as `input` and `change`. */
  readonly input: (node: WindowsNode, value: string) => void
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
  /** Closes the app after this many milliseconds, such as for a smoke test. Composition windows only. */
  readonly autoCloseMs?: number | undefined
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
  const frames = makeFrameHost<WindowsNode, VisualItem>({
    getViewportWidth: options.getViewportWidth,
    getDarkMode: options.getDarkMode,
    runsMounts: options.runsMounts ?? false,
    onTitle: (title) => {
      backend.setTitle?.(title)
      options.onTitle?.(title)
    },
    toItem: (item) => item,
    render: backend.renderFrame,
    openDialog: backend.openDialog,
    updateDialog: backend.updateDialog,
    closeDialog: backend.closeDialog,
    dispose: backend.dispose
  })
  const handle: Handle = {
    ...frames.host,
    root: frames.root,
    relayout: frames.relayout,
    items: frames.items,
    dialogItems: frames.dialogItems,
    clickAt: (x, y) => {
      const hit = hitTest(frames.items(), x, y)
      if (hit === undefined) return false
      frames.click(hit.node, x, y)
      return true
    },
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
    & WindowsRoot<V>,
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
    & WindowsRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  host: Handle,
  options?: MountOptions<V, RF, Events> | undefined
): Layer.Layer<never, never, Exclude<R | RF | RP, Html.Host>> =>
  Layer.effectDiscard(mountEffect(component, props, host, options)) as any

const uniform = (width: number): Thickness => ({ Left: width, Top: width, Right: width, Bottom: width })

const corners = (radius: number): CornerRadius => ({
  TopLeft: radius,
  TopRight: radius,
  BottomRight: radius,
  BottomLeft: radius
})

// TextWrapping.Wrap
const TEXT_WRAP = 2

const createXamlBackend = (
  xaml: XamlNamespace,
  scroller: XamlScrollViewerLike,
  handle: () => Handle | undefined,
  setTitle: (title: string) => void,
  dialogs?: { readonly XamlWindow: XamlWindowConstructor; readonly title: () => string } | undefined
): Backend => {
  const { Controls, Media } = xaml
  const delegateOf = (typeName: string, fn: () => void): unknown => {
    const winrt = windowsRuntime().NSWinRT
    return winrt ? winrt.asDelegate(`${xaml.__typeName__ ?? "Microsoft.UI.Xaml"}.${typeName}`, fn) : fn
  }
  const brush = (c: RgbaColor) => {
    const b = new Media.SolidColorBrush()
    b.Color = toByteArgb(c)
    return b
  }

  const draw = (
    canvas: XamlCanvasLike,
    items: ReadonlyArray<VisualItem>,
    width: number,
    height: number,
    dark: boolean
  ) => {
    canvas.Width = width
    canvas.Height = height
    canvas.Background = brush(paletteOf(dark).background)
    canvas.Children.Clear()

    for (const item of items) {
      const { frame, style, node } = item
      let element: { Width: number; Height: number }
      if (item.isInput) {
        const box = new Controls.TextBox()
        box.Text = item.inputValue
        box.PlaceholderText = item.placeholder
        box.FontSize = style.fontSize
        box.Foreground = brush(style.color)
        if (style.backgroundColor) box.Background = brush(style.backgroundColor)
        box.TextChanged = delegateOf(
          "Controls.TextChangedEventHandler",
          () => handle()?.input(node, String(box.Text ?? ""))
        )
        element = box
      } else if (item.isInteractive) {
        const button = new Controls.Button()
        button.Content = item.text ?? ""
        button.FontSize = style.fontSize
        button.Foreground = brush(style.color)
        if (style.backgroundColor) button.Background = brush(style.backgroundColor)
        if (style.borderColor && style.borderWidth > 0) {
          button.BorderBrush = brush(style.borderColor)
          button.BorderThickness = uniform(style.borderWidth)
        }
        if (style.borderRadius > 0) button.CornerRadius = corners(style.borderRadius)
        button.Click = delegateOf("RoutedEventHandler", () => handle()?.click(node))
        element = button
      } else if (item.text && !style.backgroundColor && style.borderWidth === 0) {
        const text = new Controls.TextBlock()
        text.Text = item.text
        text.FontSize = style.fontSize
        text.Foreground = brush(style.color)
        text.TextWrapping = TEXT_WRAP
        element = text
      } else {
        const border = new Controls.Border()
        if (style.backgroundColor) border.Background = brush(style.backgroundColor)
        if (style.borderColor && style.borderWidth > 0) {
          border.BorderBrush = brush(style.borderColor)
          border.BorderThickness = uniform(style.borderWidth)
        }
        if (style.borderRadius > 0) border.CornerRadius = corners(style.borderRadius)
        if (item.text) {
          const text = new Controls.TextBlock()
          text.Text = item.text
          text.FontSize = style.fontSize
          text.Foreground = brush(style.color)
          text.TextWrapping = TEXT_WRAP
          text.Margin = { Left: style.padLeft, Top: style.padTop, Right: style.padRight, Bottom: style.padBottom }
          border.Child = text
        }
        element = border
      }
      element.Width = Math.max(1, frame.width)
      element.Height = Math.max(1, frame.height)
      Controls.Canvas.SetLeft(element, frame.x)
      Controls.Canvas.SetTop(element, frame.y)
      canvas.Children.Append(element)
    }
  }

  const rootCanvas = new Controls.Canvas()
  scroller.Content = rootCanvas

  return {
    mode: dialogs ? "xaml-islands" : "winui",
    renderFrame: (items, contentHeight, viewportWidth, dark) =>
      draw(rootCanvas, items, viewportWidth, contentHeight, dark),
    openDialog: (dialog, items, width, height, dark, onClose) => {
      if (!dialogs) return undefined
      const win = new dialogs.XamlWindow({
        style: "dialog",
        title: dialogTitle(dialog) || dialogs.title(),
        theme: dark ? "dark" : "light"
      })
      const canvas = new Controls.Canvas()
      draw(canvas, items, width, height, dark)
      win.content = canvas
      win.on?.("closed", onClose)
      win.place({ width, height })
      win.show()
      return { win, canvas }
    },
    updateDialog: (dialogHandle, items, width, height, dark) => {
      const canvas = (dialogHandle as { readonly canvas?: XamlCanvasLike } | undefined)?.canvas
      if (canvas) draw(canvas, items, width, height, dark)
    },
    closeDialog: (dialogHandle) => {
      try {
        ;(dialogHandle as { readonly win?: XamlWindowLike } | undefined)?.win?.close?.()
      } catch {
        // The window may already be closed.
      }
    },
    setTitle
  }
}

const createCompositionBackend = (windows: WindowsGlobals, native: WindowsNative, hwnd: unknown): Backend => {
  const Compositor = windows.UI?.Composition?.Compositor
  if (Compositor === undefined) throw new Error("WindowsHost: Windows.UI.Composition is unavailable")
  const compositor = new Compositor()
  const target = native.attachCompositorToWindow(compositor, hwnd)
  const rootVisual = compositor.CreateSpriteVisual()
  target.Root = rootVisual

  return {
    mode: "composition",
    renderFrame: (items, contentHeight, viewportWidth, dark) => {
      const pal = paletteOf(dark)
      rootVisual.Size = { X: viewportWidth, Y: Math.max(contentHeight, 100) }
      rootVisual.Brush = compositor.CreateColorBrush(toByteArgb(pal.background))
      rootVisual.Children.RemoveAll()
      for (const item of items) {
        if (!item.style.backgroundColor && item.style.borderWidth === 0) continue
        const visual = compositor.CreateSpriteVisual()
        visual.Offset = { X: item.frame.x, Y: item.frame.y, Z: 0 }
        visual.Size = { X: Math.max(1, item.frame.width), Y: Math.max(1, item.frame.height) }
        visual.Brush = compositor.CreateColorBrush(
          toByteArgb(item.style.backgroundColor ?? item.style.borderColor ?? pal.card)
        )
        rootVisual.Children.InsertAtTop(visual)
      }
    },
    setTitle: (title) => {
      try {
        native.setWindowTitle(hwnd, title)
      } catch {
        // The window may already be closed.
      }
    }
  }
}

const napiModule = "@nativescript/windows-napi"

/**
 * Starts a Windows app that renders `component`. Inside the
 * `@nativescript/windows` runtime it opens a WinUI 3 window; otherwise it
 * loads `@nativescript/windows-napi` and opens a XAML Islands window, or a
 * Win32 window drawn with WinRT Composition when the process can't host XAML.
 *
 * **Details**
 *
 * With `@nativescript/windows-napi`, the returned promise resolves once the
 * window closes; it pumps Win32 messages until then. Under WinUI 3, the
 * runtime owns the message loop and the promise resolves once the window
 * shows.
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
    & WindowsRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  options?: RunOptions<V, RF, Events, Exclude<R | RF | RP, Html.Host>> | undefined
): Promise<void> => {
  const width = options?.width ?? 460
  const height = options?.height ?? 840
  let title = options?.title ?? ""
  const isDark = (): boolean => options?.appearance === "dark"
  const globals = windowsRuntime()

  let handle: Handle | undefined
  let viewportW = width
  let backend: Backend
  let pump: { readonly native: WindowsNative; readonly hwnd: unknown } | undefined

  const winui = globals.Microsoft?.UI?.Xaml
  if (winui?.Controls?.Canvas && winui.Window) {
    const win = new winui.Window()
    win.Title = title
    const scroller = new winui.Controls.ScrollViewer()
    win.Content = scroller
    backend = createXamlBackend(winui, scroller, () => handle, (next) => {
      win.Title = next
    })
    win.Activate()
  } else {
    const loaded = (await import(napiModule)) as WindowsNapiModule
    const api = loaded.default ?? loaded
    const windows = api.Windows ?? loaded.Windows
    if (windows && !globals.Windows) (globalThis as { Windows?: WindowsGlobals }).Windows = windows
    const XamlWindow = api.XamlWindow ?? loaded.XamlWindow
    const native = api.native ?? loaded.native ?? (api as unknown as WindowsNative)

    let xamlWindow: XamlWindowLike | undefined
    const islands = windows?.UI?.Xaml
    if (XamlWindow && islands?.Controls?.ScrollViewer) {
      try {
        xamlWindow = new XamlWindow({ style: "dialog", title, theme: options?.appearance ?? "system" })
      } catch {
        // A process without the XAML Islands manifest can't host XAML.
      }
    }

    if (xamlWindow && islands && XamlWindow) {
      const scroller = new islands.Controls.ScrollViewer()
      xamlWindow.content = scroller
      backend = createXamlBackend(islands, scroller, () => handle, () => {}, {
        XamlWindow,
        title: () => title
      })
      xamlWindow.place({ width, height })
      xamlWindow.show()
    } else {
      if (windows === undefined) throw new Error("WindowsHost: @nativescript/windows-napi exports no Windows namespace")
      const hwnd = native.createWindow(title, width, height)
      const size = native.getWindowSize?.(hwnd)
      if (size?.width && size.width > 0) viewportW = size.width
      backend = createCompositionBackend(windows, native, hwnd)
      pump = { native, hwnd }
    }
  }

  handle = makeHost({
    getViewportWidth: () => viewportW,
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

  const native = pump?.native
  if (pump === undefined || native?.pumpMessages === undefined) return
  const { hwnd } = pump
  const started = Date.now()
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      const finish = () => {
        clearInterval(timer)
        handle?.dispose()
        resolve()
      }
      native.pumpMessages?.()
      for (const event of native.pollWindowEvents?.(hwnd) ?? []) {
        if (event.type === "pointerdown") {
          handle?.clickAt(event.x, event.y)
        } else if (event.type === "resize" && event.width > 0) {
          viewportW = event.width
          handle?.relayout()
        } else if (event.type === "close") {
          finish()
          return
        }
      }
      if (options?.autoCloseMs && Date.now() - started >= options.autoCloseMs) finish()
    }, 16)
  })
}
