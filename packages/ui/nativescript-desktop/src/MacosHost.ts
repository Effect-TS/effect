/**
 * A macOS host for `effect/ui`'s HTML vocabulary: draws `Html.component`
 * trees with AppKit views (`NSView`, `NSTextField`, and `NSWindow` sheets for
 * modal dialogs) through `@nativescript/macos-node-api`, in a Node.js process
 * with no WebView and no Xcode build.
 *
 * **Details**
 *
 * The host keeps the HTML tree in memory and, after each flush, lays it out
 * with its own flex and grid engine and syncs the AppKit views to it. Classes
 * resolve against a subset of Tailwind utilities and shadcn-style color
 * tokens in a monochrome light or dark palette. Tab and Shift+Tab move focus
 * between buttons, clickable elements and inputs, Space and Return activate
 * the focused one, Return in an input submits its form, and Escape sends
 * `cancel` to an open modal dialog.
 *
 * **Example** (Starting an app)
 *
 * ```ts
 * import { MacosHost } from "@effect/ui-nativescript-desktop"
 * import { Counter } from "./Counter.ts"
 *
 * await MacosHost.run(Counter, {}, { title: "Counter" })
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
import { type LayoutNode, layoutTree, measureNode, type Rect } from "./internal/desktopLayout.ts"
import { type ComputedBoxStyle, paletteOf, resolveDesktopStyle, type RgbaColor } from "./internal/desktopStyles.ts"
import {
  activate,
  collectDialogs,
  currentValue,
  dialogTitle,
  dialogWantsOpen,
  elementChildren,
  findAncestor,
  fire,
  layoutOf,
  makeDesktopContext,
  makeNodeFields,
  makeTreeHost,
  mountWith,
  setLayout,
  submitPayload,
  userEdit
} from "./internal/desktopTree.ts"
import {
  appKit,
  type AppKitGlobals,
  type CALayerLike,
  isSameObject,
  type NSEventLike,
  type NSObjectLike,
  type NSTextFieldLike,
  type NSViewLike,
  type NSWindowLike,
  objcNew,
  rect
} from "./internal/macosRuntime.ts"

/**
 * A node of the HTML tree `MacosHost` keeps: an element, a text node, or the
 * host's root.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MacosNode {
  readonly kind: "root" | "element" | "text"
  /** The lowercase tag; `#text` for a text node and `#root` for the host's root. */
  readonly tag: string
  parent: MacosNode | undefined
  readonly children: Array<MacosNode>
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
export type MacosRoot<V> = [Renderer.HostOf<V>] extends [Html.Host] ? unknown
  : {
    readonly "MacosHost.mount shows HTML elements. This root's vocabulary needs": Renderer.HostOf<V>
  }

/**
 * Where {@link makeHost} draws: the window and the width to lay out in, the
 * appearance, and where the root's view goes.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MakeHostOptions {
  /** The width the root lays out in, in points. */
  readonly getViewportWidth: () => number
  readonly getDarkMode: () => boolean
  /** The `NSWindow` the tree shows in: dialogs open as its sheets and Tab moves focus in it. */
  readonly getHostWindow: () => unknown
  /** Places the root element's `NSView`, laid out `contentHeight` points tall, such as in a scroll view. */
  readonly attachRootView: (view: unknown, contentHeight: number) => void
  /** Called whenever the document `<title>` changes. */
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
 * and the operations an app's event loop drives.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Handle extends Renderer.Host<MacosNode> {
  /** The node to mount into. Its first element is drawn as the root view. */
  readonly root: MacosNode
  /** Lays out and draws the tree again, as after a flush, such as when the window resizes. */
  readonly relayout: () => void
  /**
   * Handles Tab, Shift+Tab, Space, Return and Escape for the host's views in
   * `window`, or its open dialog. Returns `false` for an event the app should
   * send on to AppKit.
   */
  readonly handleKeyEvent: (event: unknown, window: unknown) => boolean
  /** The nodes Tab moves through in `window`, the host window by default, in order. */
  readonly focusOrder: (window?: unknown) => ReadonlyArray<MacosNode>
  /** The `dialog` elements showing as sheets. */
  readonly openDialogs: () => ReadonlySet<MacosNode>
  /** Closes the host's sheets and forgets its focus state. */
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
 * What {@link run} passes to `onReady` once the window shows.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ReadyContext {
  /** The app's `NSWindow`. */
  readonly window: unknown
  readonly host: Handle
  /** Lays out, draws and writes `window`, the app's by default, to a PNG at `outputPath`. */
  readonly capture: (outputPath: string, window?: unknown) => void
  /** Closes the host and exits the process. */
  readonly exit: () => void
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
  /** The window title until the tree sets `Head.title`, and the Quit menu item's. */
  readonly title?: string | undefined
  /** The window's content width in points. Defaults to `460`. */
  readonly width?: number | undefined
  /** The window's content height in points. Defaults to `840`. */
  readonly height?: number | undefined
  /** Forces the window's appearance. Defaults to the system's. */
  readonly appearance?: "system" | "light" | "dark" | undefined
  /** Provides the services the app requires. */
  readonly layer?: Layer.Layer<R, never, never> | undefined
  readonly runsMounts?: boolean | undefined
  /** Called once the window shows and the tree is mounted. */
  readonly onReady?: ((context: ReadyContext) => void) | undefined
}

// NSEventType, key codes and modifier flags.
const KEY_DOWN = 10
const KEY_TAB = 48
const KEY_SPACE = 49
const KEY_RETURN = 36
const KEY_ENTER = 76
const KEY_ESCAPE = 53
const SHIFT_FLAG = 1 << 17

const isActivationKey = (code: number): boolean => code === KEY_SPACE || code === KEY_RETURN || code === KEY_ENTER

type HostView = NSViewLike & {
  _onClick?: (() => void) | undefined
  _onPointerPress?: (() => void) | undefined
  _onFocusChange?: ((focused: boolean) => void) | undefined
  _isFocused?: boolean | undefined
  _focusVisible?: boolean | undefined
  _baseBorderWidth?: number | undefined
  _baseBorderColor?: unknown
  _applyFocusVisuals?: ((focused: boolean) => void) | undefined
}

interface InputDelegateLike {
  _onChange?: ((value: string) => void) | undefined
  _onFocusChange?: ((focused: boolean) => void) | undefined
}

interface WindowDelegateLike {
  _onResize?: ((width: number, height: number) => void) | undefined
  _onClose?: (() => void) | undefined
}

interface AppDelegateLike {
  _onTerminate?: (() => void) | undefined
}

interface AppKitClasses {
  readonly FlippedView: unknown
  readonly ClickableView: unknown
  readonly InputDelegate: unknown
  readonly WindowDelegate: unknown
  readonly AppDelegate: unknown
}

const flash = (layer: CALayerLike | null): void => {
  if (layer) layer.opacity = 0.72
  setTimeout(() => {
    if (layer) layer.opacity = 1
  }, 90)
}

const showFocusRing = (layer: CALayerLike, kit: AppKitGlobals): void => {
  layer.borderWidth = 2
  layer.borderColor = kit.NSColor.controlAccentColor.CGColor
}

const defineClasses = (kit: AppKitGlobals): AppKitClasses => {
  class FlippedView extends kit.NSView {
    get isFlipped() {
      return true
    }
  }
  kit.NativeClass(FlippedView)

  class ClickableView extends kit.NSView {
    declare _onClick?: (() => void) | undefined
    declare _onPointerPress?: (() => void) | undefined
    declare _onFocusChange?: ((focused: boolean) => void) | undefined
    declare _isFocused?: boolean | undefined
    declare _focusVisible?: boolean | undefined
    declare _baseBorderWidth?: number | undefined
    declare _baseBorderColor?: unknown
    get isFlipped() {
      return true
    }
    get acceptsFirstResponder() {
      return true
    }
    get canBecomeKeyView() {
      return true
    }
    becomeFirstResponder() {
      this._isFocused = true
      this._applyFocusVisuals(this._focusVisible === true)
      this._onFocusChange?.(true)
      return true
    }
    resignFirstResponder() {
      this._isFocused = false
      this._focusVisible = false
      this._applyFocusVisuals(false)
      this._onFocusChange?.(false)
      return true
    }
    _applyFocusVisuals(focused: boolean) {
      try {
        const layer = this.layer
        if (!layer) return
        if (focused) {
          showFocusRing(layer, kit)
        } else {
          layer.borderWidth = this._baseBorderWidth ?? 0
          layer.borderColor = this._baseBorderColor ?? null
        }
      } catch {
        // The view may be tearing down.
      }
    }
    mouseDown(_event: NSEventLike) {
      if (this.layer) this.layer.opacity = 0.72
      this._focusVisible = false
      this._onPointerPress?.()
    }
    mouseUp(_event: NSEventLike) {
      if (this.layer) this.layer.opacity = 1
      this._onClick?.()
    }
    override keyDown(event: NSEventLike) {
      if (isActivationKey(Number(event?.keyCode ?? -1))) {
        flash(this.layer)
        this._onClick?.()
        return
      }
      super.keyDown(event)
    }
    resetCursorRects() {
      try {
        this.addCursorRectCursor(this.bounds, kit.NSCursor.pointingHandCursor)
      } catch {
        // No cursor rects outside a window.
      }
    }
  }
  kit.NativeClass(ClickableView)

  class InputDelegate extends kit.NSObject {
    static ObjCProtocols = [kit.NSTextFieldDelegate]
    declare _onChange?: ((value: string) => void) | undefined
    declare _onFocusChange?: ((focused: boolean) => void) | undefined
    controlTextDidBeginEditing(_notification: unknown) {
      this._onFocusChange?.(true)
    }
    controlTextDidEndEditing(_notification: unknown) {
      this._onFocusChange?.(false)
    }
    controlTextDidChange(notification: { readonly object?: { readonly stringValue?: string } } | null) {
      this._onChange?.(String(notification?.object?.stringValue ?? ""))
    }
  }
  kit.NativeClass(InputDelegate)

  class WindowDelegate extends kit.NSObject {
    static ObjCProtocols = [kit.NSWindowDelegate]
    declare _onResize?: ((width: number, height: number) => void) | undefined
    declare _onClose?: (() => void) | undefined
    windowDidResize(notification: { readonly object?: NSWindowLike } | null) {
      const bounds = notification?.object?.contentView?.bounds
      if (bounds) this._onResize?.(bounds.size.width, bounds.size.height)
    }
    windowWillClose(_notification: unknown) {
      this._onClose?.()
    }
  }
  kit.NativeClass(WindowDelegate)

  class AppDelegate extends kit.NSObject {
    static ObjCProtocols = [kit.NSApplicationDelegate]
    static ObjCExposedMethods = {
      quitApp: { returns: kit.interop.types.void, params: [kit.interop.types.id] }
    }
    declare _onTerminate?: (() => void) | undefined
    applicationDidFinishLaunching(_notification: unknown) {
      const app = kit.NSApp ?? kit.NSApplication.sharedApplication
      app.activateIgnoringOtherApps(true)
      app.stop(this)
    }
    applicationWillTerminate(_notification: unknown) {
      this._onTerminate?.()
    }
    quitApp(_sender: unknown) {
      this._onTerminate?.()
      ;(kit.NSApp ?? kit.NSApplication.sharedApplication).terminate(this)
    }
  }
  kit.NativeClass(AppDelegate)

  return { FlippedView, ClickableView, InputDelegate, WindowDelegate, AppDelegate }
}

let classes: AppKitClasses | undefined

const appKitClasses = (): AppKitClasses => classes ??= defineClasses(appKit())

const toNSColor = (c: RgbaColor) => appKit().NSColor.colorWithSRGBRedGreenBlueAlpha(c.r, c.g, c.b, c.a)

// NSFontWeight values.
const fontWeights: Record<ComputedBoxStyle["fontWeight"], number> = {
  regular: 0,
  medium: 0.23,
  semibold: 0.3,
  bold: 0.4
}

const toNSFont = (size: number, weight: ComputedBoxStyle["fontWeight"]) =>
  appKit().NSFont.systemFontOfSizeWeight(size, fontWeights[weight])

const makeAttributedText = (text: string, style: ComputedBoxStyle) => {
  const kit = appKit()
  const attrs: Record<string, unknown> = {
    NSFont: toNSFont(style.fontSize, style.fontWeight),
    NSColor: toNSColor(style.color)
  }
  if (style.strikethrough) attrs["NSStrikethrough"] = 1
  if (style.textAlign !== "left") {
    const para = kit.NSMutableParagraphStyle.new()
    // NSTextAlignment on 64-bit macOS: center 1, right 2.
    para.alignment = style.textAlign === "center" ? 1 : 2
    attrs["NSParagraphStyle"] = para
  }
  return kit.NSAttributedString.alloc().initWithStringAttributes(text, attrs)
}

const measureAppKitText = (
  text: string,
  style: ComputedBoxStyle,
  maxWidth: number
): { readonly width: number; readonly height: number } => {
  if (!text) return { width: 0, height: style.fontSize * 1.3 }
  try {
    const boundedW = maxWidth > 0 ? maxWidth : 10000
    // NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
    const r = makeAttributedText(text, style).boundingRectWithSizeOptionsContext(
      { width: boundedW, height: 10000 },
      3,
      null
    )
    return {
      width: Math.min(boundedW, Math.ceil(r.size.width) + 4),
      height: Math.max(Math.ceil(style.fontSize * 1.32), Math.ceil(r.size.height) + 2)
    }
  } catch {
    const rawW = text.length * style.fontSize * 0.56
    const lines = maxWidth > 0 ? Math.max(1, Math.ceil(rawW / maxWidth)) : 1
    return { width: Math.min(maxWidth || rawW, rawW), height: lines * style.fontSize * 1.38 }
  }
}

const directText = (node: MacosNode): string | undefined => {
  let text = ""
  for (const child of node.children) {
    if (child.kind === "element") return undefined
    if (child.kind === "text") text += child.text
  }
  return text.length > 0 ? text : undefined
}

interface NativeState {
  view?: HostView | undefined
  label?: NSTextFieldLike | undefined
  input?: NSTextFieldLike | undefined
  inputDelegate?: InputDelegateLike | undefined
  dialogWindow?: NSWindowLike | undefined
  windowDelegate?: WindowDelegateLike | undefined
}

interface FocusEntry {
  readonly node: MacosNode
  readonly view: NSViewLike
}

interface TrackedFocus {
  readonly node: MacosNode
  readonly showRing: boolean
}

const DIALOG_WIDTH = 420
const DIALOG_MIN_HEIGHT = 240
// NSWindowStyleMask bits and NSBackingStoreBuffered.
const STYLE_TITLED = 1
const STYLE_CLOSABLE = 2
const STYLE_MINIATURIZABLE = 4
const STYLE_RESIZABLE = 8
const BACKING_BUFFERED = 2

/**
 * Builds the `Renderer.Host` for HTML trees on AppKit views. Mount into its
 * `root`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeHost = (options: MakeHostOptions): Handle => {
  const kit = appKit()
  const ctors = appKitClasses()
  const native = new WeakMap<MacosNode, NativeState>()
  const stateOf = (node: MacosNode): NativeState => {
    let state = native.get(node)
    if (state === undefined) {
      state = {}
      native.set(node, state)
    }
    return state
  }

  const openDialogs = new Set<MacosNode>()
  const focusOrderByWindow = new Map<NSWindowLike, Array<FocusEntry>>()
  const focusedByWindow = new Map<NSWindowLike, TrackedFocus>()
  const hostWindow = (): NSWindowLike | null => (options.getHostWindow() as NSWindowLike | null | undefined) ?? null

  const forWindow = <V>(map: Map<NSWindowLike, V>, win: unknown): V | undefined => {
    const direct = map.get(win as NSWindowLike)
    if (direct !== undefined) return direct
    for (const [key, value] of map) {
      if (isSameObject(key, win)) return value
    }
    return undefined
  }

  const deleteForWindow = <V>(map: Map<NSWindowLike, V>, win: unknown): V | undefined => {
    let previous: V | undefined
    for (const [key, value] of Array.from(map)) {
      if (isSameObject(key, win)) {
        previous = value
        map.delete(key)
      }
    }
    return previous
  }

  const setInputContainerFocus = (view: HostView, focused: boolean): void => {
    try {
      view._isFocused = focused
      const layer = view.layer
      if (!layer) return
      if (focused) {
        showFocusRing(layer, kit)
      } else {
        layer.borderWidth = view._baseBorderWidth ?? 0
        layer.borderColor = view._baseBorderColor ?? null
      }
    } catch {
      // The view may be tearing down.
    }
  }

  const clearNodeFocusVisual = (node: MacosNode): void => {
    const state = native.get(node)
    const view = state?.view
    if (!view) return
    if (state.input) {
      setInputContainerFocus(view, false)
    } else {
      view._isFocused = false
      view._focusVisible = false
      view._applyFocusVisuals?.(false)
    }
  }

  const setTrackedFocus = (win: NSWindowLike | null, node: MacosNode, showRing: boolean): void => {
    if (!win) return
    const previous = deleteForWindow(focusedByWindow, win)
    if (previous && previous.node !== node) clearNodeFocusVisual(previous.node)
    focusedByWindow.set(win, { node, showRing })
  }

  const untrackFocus = (win: NSWindowLike | null, node: MacosNode): void => {
    if (win && forWindow(focusedByWindow, win)?.node === node) deleteForWindow(focusedByWindow, win)
  }

  const clearWindowFocus = (win: NSWindowLike | null): void => {
    if (!win) return
    const previous = deleteForWindow(focusedByWindow, win)
    if (previous) clearNodeFocusVisual(previous.node)
    for (const entry of forWindow(focusOrderByWindow, win) ?? []) {
      const view = native.get(entry.node)?.view
      if (view && (view._isFocused || view._focusVisible)) clearNodeFocusVisual(entry.node)
    }
  }

  const ensureView = (node: MacosNode, clickable: boolean): HostView => {
    const state = stateOf(node)
    if (state.view) return state.view
    const view = objcNew<HostView>(clickable ? ctors.ClickableView : ctors.FlippedView)
    view.wantsLayer = true
    if (clickable) {
      view._onPointerPress = () => {
        const win = view.window
        clearWindowFocus(win)
        try {
          if (win && win.firstResponder && !isSameObject(win.firstResponder, win)) win.makeFirstResponder(null)
        } catch {
          // The window may be closing.
        }
      }
      view._onClick = () => activate(node)
      view._onFocusChange = (focused) => {
        const win = view.window
        if (focused) setTrackedFocus(win, node, view._focusVisible === true)
        else untrackFocus(win, node)
        fire(
          node,
          focused ? "focus" : "blur",
          focused ? { focusVisible: view._focusVisible === true } : {
            disabled: false
          }
        )
      }
    }
    state.view = view
    return view
  }

  const isRingTracked = (node: MacosNode): boolean => {
    for (const tracked of focusedByWindow.values()) {
      if (tracked.node === node && tracked.showRing) return true
    }
    return false
  }

  const syncInput = (node: MacosNode, view: HostView, style: ComputedBoxStyle, frame: Rect): void => {
    const state = stateOf(node)
    if (!state.input) {
      const field = kit.NSTextField.alloc().initWithFrame(rect(0, 0, frame.width, frame.height))
      field.editable = true
      field.selectable = true
      field.bordered = false
      // The container view draws the one rounded border; a bezel would draw a second.
      field.bezeled = false
      field.drawsBackground = false
      // NSFocusRingTypeNone: the container shows focus.
      field.focusRingType = 1
      const delegate = objcNew<InputDelegateLike>(ctors.InputDelegate)
      delegate._onChange = (value) =>
        userEdit(node, value, ["input"], () => {
          const input = native.get(node)?.input
          if (input) input.stringValue = currentValue(node)
        })
      delegate._onFocusChange = (focused) => {
        setInputContainerFocus(view, focused)
        const win = view.window
        if (focused) setTrackedFocus(win, node, true)
        else untrackFocus(win, node)
        fire(node, focused ? "focus" : "blur", focused ? { focusVisible: true } : { disabled: false })
      }
      field.delegate = delegate
      state.inputDelegate = delegate
      state.input = field
      view.addSubview(field)
    }
    const field = state.input
    const fieldHeight = Math.max(22, Math.ceil(style.fontSize * 1.45))
    field.frame = rect(
      style.padLeft,
      Math.max(0, (frame.height - fieldHeight) / 2),
      Math.max(0, frame.width - style.padLeft - style.padRight),
      fieldHeight
    )
    field.font = toNSFont(style.fontSize, style.fontWeight)
    field.textColor = toNSColor(style.color)
    const placeholder = node.attrs["placeholder"]
    if (placeholder) field.placeholderString = placeholder
    const desired = currentValue(node)
    if (String(field.stringValue ?? "") !== desired) field.stringValue = desired
  }

  const syncLabel = (
    node: MacosNode,
    view: HostView,
    style: ComputedBoxStyle,
    frame: Rect,
    text: string | undefined
  ): void => {
    const state = stateOf(node)
    if (text === undefined) {
      if (state.label) {
        state.label.removeFromSuperview()
        state.label = undefined
      }
      return
    }
    if (!state.label) {
      const label = kit.NSTextField.labelWithString("")
      label.editable = false
      label.selectable = false
      label.drawsBackground = false
      label.bordered = false
      label.usesSingleLineMode = false
      // NSLineBreakByWordWrapping
      label.lineBreakMode = 0
      state.label = label
      view.addSubview(label)
    }
    const label = state.label
    const innerW = Math.max(0, frame.width - style.padLeft - style.padRight)
    const innerH = Math.max(0, frame.height - style.padTop - style.padBottom)
    const measured = measureAppKitText(text, style, innerW)
    const centered = style.textAlign === "center"
    label.usesSingleLineMode = centered && measured.height <= style.fontSize * 1.75
    label.frame = rect(
      centered ? 0 : style.padLeft,
      style.padTop + Math.max(0, (innerH - measured.height) / 2),
      centered ? frame.width : innerW,
      Math.max(innerH, measured.height)
    )
    label.attributedStringValue = makeAttributedText(text, style)
  }

  const applyViewVisuals = (node: MacosNode, ln: LayoutNode): HostView => {
    const { frame, style } = ln
    const view = ensureView(node, node.tag === "button" || node.handlers["click"] !== undefined)
    view.frame = rect(frame.x, frame.y, Math.max(0, frame.width), Math.max(0, frame.height))

    const layer = view.layer
    if (layer) {
      layer.backgroundColor = style.backgroundColor ? toNSColor(style.backgroundColor).CGColor : null
      const baseBorderColor = style.borderColor ? toNSColor(style.borderColor).CGColor : null
      view._baseBorderWidth = style.borderWidth
      view._baseBorderColor = baseBorderColor
      // The accent ring marks keyboard focus and the active text input, not a clicked control.
      if (isRingTracked(node) || (node.tag === "input" && view._isFocused) || view._focusVisible) {
        showFocusRing(layer, kit)
      } else {
        layer.borderWidth = style.borderWidth
        layer.borderColor = baseBorderColor
      }
      const maxRadius = Math.min(frame.width, frame.height) / 2
      layer.cornerRadius = style.borderRadius >= 999 ? maxRadius : Math.min(style.borderRadius, maxRadius)
      layer.masksToBounds = style.borderRadius > 0
    }

    if (node.tag === "input") syncInput(node, view, style, frame)
    else syncLabel(node, view, style, frame, ln.text)
    return view
  }

  const buildLayoutNode = (node: MacosNode, inheritedColor: RgbaColor, dark: boolean, isDialogRoot: boolean) => {
    const style = resolveDesktopStyle(node.tag, node.className, node.attrs, inheritedColor, dark)
    const text = directText(node)
    const children = text === undefined
      ? elementChildren(node).map((child) => buildLayoutNode(child, style.color, dark, false))
      : []
    const ln: LayoutNode = {
      tag: node.tag,
      isPortal: node.tag === "dialog" && !isDialogRoot,
      style,
      text,
      children,
      frame: { x: 0, y: 0, width: 0, height: 0 }
    }
    setLayout(node, ln)
    return ln
  }

  const isDrawn = (node: MacosNode, isDialogRoot: boolean): boolean => {
    const ln = layoutOf(node)
    return ln !== undefined && ln.style.display !== "none" && (node.tag !== "dialog" || isDialogRoot)
  }

  const syncViewTree = (node: MacosNode, parentView: NSViewLike | null, isDialogRoot: boolean): void => {
    if (!isDrawn(node, isDialogRoot)) {
      const view = native.get(node)?.view
      if (view?.superview) view.removeFromSuperview()
      return
    }
    const ln = layoutOf(node)!
    const view = applyViewVisuals(node, ln)
    if (parentView && view.superview !== parentView) {
      view.removeFromSuperview()
      parentView.addSubview(view)
    }

    const active = new Set<NSViewLike>()
    if (ln.text === undefined) {
      for (const child of elementChildren(node)) {
        syncViewTree(child, view, false)
        const childView = native.get(child)?.view
        if (childView && childView.superview === view) active.add(childView)
      }
    }

    const state = stateOf(node)
    try {
      const subviews = view.subviews
      for (let i = subviews.count - 1; i >= 0; i--) {
        const sub = subviews.objectAtIndex(i)
        if (sub !== state.label && sub !== state.input && !active.has(sub)) sub.removeFromSuperview()
      }
    } catch {
      // The view may be tearing down.
    }
  }

  const collectFocusable = (node: MacosNode, out: Array<FocusEntry>, isDialogRoot: boolean): void => {
    if (!isDrawn(node, isDialogRoot)) return
    const state = native.get(node)
    const disabled = node.attrs["disabled"] !== undefined || node.props["disabled"] === true
    if (!disabled && node.attrs["tabindex"] !== "-1") {
      if (node.tag === "input" && state?.input) {
        out.push({ node, view: state.input })
      } else if ((node.tag === "button" || node.handlers["click"] !== undefined) && state?.view) {
        out.push({ node, view: state.view })
      }
    }
    if (layoutOf(node)!.text === undefined) {
      for (const child of elementChildren(node)) collectFocusable(child, out, false)
    }
  }

  const wireKeyViewLoop = (root: MacosNode, win: NSWindowLike | null, isDialogRoot: boolean): void => {
    if (!win) return
    const list: Array<FocusEntry> = []
    collectFocusable(root, list, isDialogRoot)
    deleteForWindow(focusOrderByWindow, win)
    focusOrderByWindow.set(win, list)
    try {
      win.autorecalculatesKeyViewLoop = false
      list.forEach((entry, i) => {
        entry.view.nextKeyView = list[(i + 1) % list.length]!.view
      })
      if (list.length > 0) {
        const preferred = isDialogRoot ? list.find((entry) => native.get(entry.node)?.input) ?? list[0]! : list[0]!
        win.initialFirstResponder = preferred.view
      }
    } catch {
      // The window may be closing.
    }
  }

  const findFocusedIndex = (list: ReadonlyArray<FocusEntry>, win: NSWindowLike): number => {
    try {
      const responder = win.firstResponder
      if (responder) {
        for (let i = 0; i < list.length; i++) {
          const entry = list[i]!
          if (isSameObject(entry.view, responder)) return i
          // While a text field edits, the window's field editor is the first responder.
          const input = native.get(entry.node)?.input
          if (
            input && (
              isSameObject(responder, input) ||
              isSameObject(responder.delegate, input) ||
              isSameObject(responder.superview, input) ||
              isSameObject(responder.superview?.superview, input)
            )
          ) {
            return i
          }
        }
      }
      const tracked = forWindow(focusedByWindow, win)
      if (tracked) {
        const idx = list.findIndex((entry) => entry.node === tracked.node)
        if (idx >= 0) return idx
      }
      return list.findIndex((entry) => native.get(entry.node)?.view?._isFocused === true)
    } catch {
      return -1
    }
  }

  const focusEntry = (win: NSWindowLike, list: ReadonlyArray<FocusEntry>, index: number): void => {
    const target = list[index]
    if (target === undefined) return
    clearWindowFocus(win)
    const state = native.get(target.node)
    const view = state?.view
    if (view && !state.input) view._focusVisible = true
    setTrackedFocus(win, target.node, true)
    win.makeFirstResponder(target.view)
    if (state?.input && view) {
      setInputContainerFocus(view, true)
    } else if (view?._applyFocusVisuals) {
      view._isFocused = true
      view._focusVisible = true
      view._applyFocusVisuals(true)
    }
    const scrollTarget = view ?? target.view
    scrollTarget.scrollRectToVisible?.(scrollTarget.bounds)
  }

  const handleKeyEvent = (rawEvent: unknown, activeWindow: unknown): boolean => {
    try {
      const event = rawEvent as NSEventLike | null | undefined
      if (Number(event?.type ?? -1) !== KEY_DOWN) return false
      const code = Number(event?.keyCode ?? -1)
      const shift = (Number(event?.modifierFlags ?? 0) & SHIFT_FLAG) !== 0

      let targetWindow = (activeWindow as NSWindowLike | null | undefined) ?? null
      let activeDialog: MacosNode | undefined
      for (const dialog of openDialogs) {
        const sheet = native.get(dialog)?.dialogWindow
        if (sheet) {
          activeDialog = dialog
          targetWindow = sheet
        }
      }
      targetWindow ??= hostWindow()
      if (!targetWindow) return false
      const list = forWindow(focusOrderByWindow, targetWindow) ?? []

      if (code === KEY_ESCAPE && activeDialog) {
        fire(activeDialog, "cancel", { cancelable: true })
        return true
      }

      if (code === KEY_TAB && list.length > 0) {
        const current = findFocusedIndex(list, targetWindow)
        const next = current < 0
          ? shift ? list.length - 1 : 0
          : (current + (shift ? -1 : 1) + list.length) % list.length
        focusEntry(targetWindow, list, next)
        return true
      }

      if (isActivationKey(code)) {
        const current = findFocusedIndex(list, targetWindow)
        const focused = list[current]
        if (focused === undefined) return false
        if (native.get(focused.node)?.input) {
          if (code !== KEY_SPACE) {
            const form = findAncestor(focused.node, "form")
            if (form) {
              fire(form, "submit", submitPayload(form))
              return true
            }
          }
          return false
        }
        const view = focused.view as HostView
        if (view._onClick) {
          flash(view.layer)
          view._onClick()
          return true
        }
      }
    } catch {
      // A malformed event goes on to AppKit.
    }
    return false
  }

  const layoutDialog = (dialog: MacosNode, dark: boolean): number => {
    const ln = buildLayoutNode(dialog, paletteOf(dark).foreground, dark, true)
    const height = Math.max(DIALOG_MIN_HEIGHT, measureNode(ln, DIALOG_WIDTH, measureAppKitText).height + 16)
    layoutTree(ln, 0, 0, DIALOG_WIDTH, height, measureAppKitText)
    return height
  }

  const closeSheet = (dialog: MacosNode): void => {
    openDialogs.delete(dialog)
    const state = native.get(dialog)
    const sheet = state?.dialogWindow
    if (state) state.dialogWindow = undefined
    if (!sheet) return
    deleteForWindow(focusOrderByWindow, sheet)
    deleteForWindow(focusedByWindow, sheet)
    try {
      const win = hostWindow()
      if (win) {
        win.endSheet(sheet)
        win.makeKeyAndOrderFront(null)
      }
      sheet.orderOut(null)
    } catch {
      // The sheet may already be gone.
    }
  }

  const openSheet = (dialog: MacosNode, dark: boolean): void => {
    openDialogs.add(dialog)
    const height = layoutDialog(dialog, dark)
    const sheet = kit.NSWindow.alloc().initWithContentRectStyleMaskBackingDefer(
      rect(0, 0, DIALOG_WIDTH, height),
      STYLE_TITLED | STYLE_CLOSABLE,
      BACKING_BUFFERED,
      false
    )
    sheet.title = dialogTitle(dialog) || (hostWindow()?.title ?? "")
    sheet.backgroundColor = toNSColor(paletteOf(dark).card)
    const content = objcNew<NSViewLike>(ctors.FlippedView)
    content.wantsLayer = true
    content.frame = rect(0, 0, DIALOG_WIDTH, height)
    sheet.contentView = content

    const delegate = objcNew<WindowDelegateLike>(ctors.WindowDelegate)
    delegate._onClose = () => {
      if (!openDialogs.has(dialog)) return
      openDialogs.delete(dialog)
      deleteForWindow(focusOrderByWindow, sheet)
      deleteForWindow(focusedByWindow, sheet)
      stateOf(dialog).dialogWindow = undefined
      fire(dialog, "cancel", { cancelable: true })
    }
    sheet.delegate = delegate
    const state = stateOf(dialog)
    state.windowDelegate = delegate

    syncViewTree(dialog, content, true)
    state.dialogWindow = sheet
    wireKeyViewLoop(dialog, sheet, true)

    const win = hostWindow()
    if (win) {
      win.beginSheetCompletionHandler(sheet, null)
    } else {
      sheet.center()
      sheet.makeKeyAndOrderFront(null)
    }
    const list = forWindow(focusOrderByWindow, sheet) ?? []
    const inputIdx = list.findIndex((entry) => native.get(entry.node)?.input)
    if (inputIdx >= 0) focusEntry(sheet, list, inputIdx)
  }

  const syncDialogs = (dark: boolean): void => {
    const found = collectDialogs(root)
    for (const dialog of openDialogs) {
      if (!found.includes(dialog)) closeSheet(dialog)
    }
    for (const dialog of found) {
      const wantOpen = dialogWantsOpen(dialog)
      const isOpen = openDialogs.has(dialog)
      const sheet = native.get(dialog)?.dialogWindow
      if (wantOpen && !isOpen) {
        openSheet(dialog, dark)
      } else if (wantOpen && sheet) {
        layoutDialog(dialog, dark)
        syncViewTree(dialog, sheet.contentView, true)
        wireKeyViewLoop(dialog, sheet, true)
      } else if (!wantOpen && isOpen) {
        closeSheet(dialog)
      }
    }
  }

  const relayout = (): void => {
    const dark = options.getDarkMode()
    const viewportW = Math.max(320, options.getViewportWidth())
    const primary = elementChildren(root)[0]
    if (primary) {
      const ln = buildLayoutNode(primary, paletteOf(dark).foreground, dark, false)
      const totalH = Math.max(measureNode(ln, viewportW, measureAppKitText).height, 100)
      layoutTree(ln, 0, 0, viewportW, totalH, measureAppKitText)
      syncViewTree(primary, null, false)
      const view = native.get(primary)?.view
      if (view) options.attachRootView(view, totalH)
      wireKeyViewLoop(primary, hostWindow(), false)
    }
    syncDialogs(dark)
  }

  const root: MacosNode = makeNodeFields("root", "#root", "")

  const host = makeTreeHost<MacosNode>({
    make: makeNodeFields,
    commit: relayout,
    runsMounts: options.runsMounts ?? false,
    onTitle: options.onTitle,
    detached: (node) => {
      const view = native.get(node)?.view
      if (view?.superview) view.removeFromSuperview()
    }
  })

  const handle: Handle = {
    ...host,
    root,
    relayout,
    handleKeyEvent,
    focusOrder: (win) => (forWindow(focusOrderByWindow, win ?? hostWindow()) ?? []).map((entry) => entry.node),
    openDialogs: () => openDialogs,
    dispose: () => {
      for (const dialog of openDialogs) {
        try {
          native.get(dialog)?.dialogWindow?.orderOut(null)
        } catch {
          // The sheet may already be gone.
        }
      }
      openDialogs.clear()
      focusOrderByWindow.clear()
      focusedByWindow.clear()
    }
  }
  internals.set(handle, {
    isDark: options.getDarkMode,
    focus: (node) => {
      const state = native.get(node)
      const target = state?.input ?? state?.view
      const win = target?.window
      if (!win || !target) return
      try {
        win.makeFirstResponder(target)
        target.scrollRectToVisible(target.bounds)
      } catch {
        // The view may have left its window.
      }
    },
    blur: (node) => {
      const state = native.get(node)
      try {
        ;(state?.input?.window ?? state?.view?.window)?.makeFirstResponder(null)
      } catch {
        // The view may have left its window.
      }
    }
  })
  return handle
}

interface HandleInternals {
  readonly isDark: () => boolean
  readonly focus: (node: MacosNode) => void
  readonly blur: (node: MacosNode) => void
}

const internals = new WeakMap<Handle, HandleInternals>()

const makeContext = (handle: Handle) => {
  const own = internals.get(handle)
  return makeDesktopContext(handle, {
    isDark: own?.isDark ?? (() => false),
    focus: own?.focus,
    blur: own?.blur
  })
}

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
    & MacosRoot<V>,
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
    & MacosRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  host: Handle,
  options?: MountOptions<V, RF, Events> | undefined
): Layer.Layer<never, never, Exclude<R | RF | RP, Html.Host>> =>
  Layer.effectDiscard(mountEffect(component, props, host, options)) as any

const captureWindowToPng = (window: NSWindowLike, outputPath: string): void => {
  try {
    const view = window.contentView
    if (!view) return
    const bounds = view.bounds
    const rep = view.bitmapImageRepForCachingDisplayInRect(bounds)
    if (!rep) return
    view.cacheDisplayInRectToBitmapImageRep(bounds, rep)
    // NSBitmapImageFileTypePNG
    rep.representationUsingTypeProperties(4, null)?.writeToFileAtomically(outputPath, true)
  } catch (error) {
    // oxlint-disable-next-line no-console
    console.error("[MacosHost] capture failed:", error)
  }
}

const runtimeModule = "@nativescript/macos-node-api"

/**
 * Starts a macOS app that renders `component` in an `NSWindow` with a
 * scrolling content view and an app menu with Quit (Cmd+Q). It loads
 * `@nativescript/macos-node-api`, then pumps AppKit events on the Node.js
 * event loop. Closing the window exits the process.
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
    & MacosRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  options?: RunOptions<V, RF, Events, Exclude<R | RF | RP, Html.Host>> | undefined
): Promise<void> => {
  await import(runtimeModule)
  const kit = appKit()
  kit.objc.import("AppKit")
  kit.objc.import("QuartzCore")
  const ctors = appKitClasses()

  let running = true
  const app = kit.NSApplication.sharedApplication
  // NSApplicationActivationPolicyRegular
  app.setActivationPolicy(0)
  const appDelegate = objcNew<AppDelegateLike & NSObjectLike>(ctors.AppDelegate)
  appDelegate._onTerminate = () => {
    running = false
  }
  app.delegate = appDelegate

  const title = options?.title ?? ""
  const mainMenu = kit.NSMenu.new()
  const appMenuItem = kit.NSMenuItem.new()
  mainMenu.addItem(appMenuItem)
  const appMenu = kit.NSMenu.new()
  const quitItem = kit.NSMenuItem.alloc().initWithTitleActionKeyEquivalent(
    title ? `Quit ${title}` : "Quit",
    "quitApp:",
    "q"
  )
  quitItem.target = appDelegate
  appMenu.addItem(quitItem)
  appMenuItem.submenu = appMenu

  // Standard Edit menu enables Cmd+X/C/V/A in NSTextField via the responder chain.
  const editMenuItem = kit.NSMenuItem.new()
  mainMenu.addItem(editMenuItem)
  const editMenu = kit.NSMenu.new()
  for (
    const [label, action, key] of [
      ["Cut", "cut:", "x"],
      ["Copy", "copy:", "c"],
      ["Paste", "paste:", "v"],
      ["Select All", "selectAll:", "a"]
    ] as const
  ) {
    editMenu.addItem(kit.NSMenuItem.alloc().initWithTitleActionKeyEquivalent(label, action, key))
  }
  editMenuItem.submenu = editMenu

  app.mainMenu = mainMenu

  const width = options?.width ?? 460
  const height = options?.height ?? 840
  const window = kit.NSWindow.alloc().initWithContentRectStyleMaskBackingDefer(
    rect(0, 0, width, height),
    STYLE_TITLED | STYLE_CLOSABLE | STYLE_MINIATURIZABLE | STYLE_RESIZABLE,
    BACKING_BUFFERED,
    false
  )
  window.title = title
  window.minSize = { width: 380, height: 560 }
  if (options?.appearance === "dark") {
    window.appearance = kit.NSAppearance.appearanceNamed("NSAppearanceNameDarkAqua")
  } else if (options?.appearance === "light") {
    window.appearance = kit.NSAppearance.appearanceNamed("NSAppearanceNameAqua")
  }

  const isDark = (): boolean => {
    if (options?.appearance === "dark") return true
    if (options?.appearance === "light") return false
    return String(window.effectiveAppearance?.name ?? "").toLowerCase().includes("dark")
  }

  const background = toNSColor(paletteOf(isDark()).background)
  window.backgroundColor = background
  window.titlebarAppearsTransparent = true

  const scrollView = kit.NSScrollView.alloc().initWithFrame(rect(0, 0, width, height))
  scrollView.hasVerticalScroller = true
  scrollView.autohidesScrollers = true
  scrollView.drawsBackground = true
  scrollView.backgroundColor = background
  // NSViewWidthSizable | NSViewHeightSizable
  scrollView.autoresizingMask = 2 | 16
  window.contentView = scrollView

  let viewportW = width
  const handle = makeHost({
    getViewportWidth: () => viewportW,
    getDarkMode: isDark,
    getHostWindow: () => window,
    attachRootView: (view, contentHeight) => {
      const docView = view as NSViewLike
      docView.frame = rect(0, 0, viewportW, Math.max(contentHeight, scrollView.bounds.size.height))
      if (scrollView.documentView !== docView) scrollView.documentView = docView
    },
    onTitle: (next) => {
      window.title = next
    },
    runsMounts: options?.runsMounts
  })

  const exit = () => {
    running = false
    handle.dispose()
    process.exit(0)
  }

  const windowDelegate = objcNew<WindowDelegateLike>(ctors.WindowDelegate)
  windowDelegate._onResize = (w) => {
    if (Math.abs(w - viewportW) > 1) {
      viewportW = w
      handle.relayout()
    }
  }
  windowDelegate._onClose = exit
  window.delegate = windowDelegate

  const app$ = mount(component, props, handle, options)
  const provided = options?.layer ? Layer.provide(app$, options.layer) : app$
  Effect.runFork(Layer.launch(provided as Layer.Layer<never>))

  window.center()
  window.makeKeyAndOrderFront(null)
  app.finishLaunching()
  app.activateIgnoringOtherApps(true)

  const capture = (outputPath: string, target?: unknown) => {
    handle.relayout()
    const win = (target as NSWindowLike | undefined) ?? window
    win.displayIfNeeded()
    captureWindowToPng(win, outputPath)
  }

  options?.onReady?.({ window, host: handle, capture, exit })

  const anyEvent = BigInt("0xffffffffffffffff")
  const pump = () => {
    if (!running) return
    let drained = 0
    while (drained < 16) {
      const event = app.nextEventMatchingMaskUntilDateInModeDequeue(anyEvent, null, "kCFRunLoopDefaultMode", true)
      if (!event) break
      if (!handle.handleKeyEvent(event, app.keyWindow ?? window)) app.sendEvent(event)
      drained += 1
    }
    app.updateWindows()
    setTimeout(pump, drained > 0 ? 4 : 16)
  }
  setTimeout(pump, 0)
}
