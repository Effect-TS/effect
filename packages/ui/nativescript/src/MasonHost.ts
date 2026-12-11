/**
 * The NativeScript host for `effect/ui`'s HTML vocabulary: mounts
 * `Html.component` trees onto native iOS and Android views from
 * `@triniwiz/nativescript-masonkit`, which lays them out with CSS Flexbox and
 * Grid. Controlled inputs, events, links and the `Html` services work as in
 * the browser host, and extensions draw `<select>`, `<svg>`, `<video>` and
 * `<dialog>` natively.
 *
 * @stability experimental
 * @since 4.2.0
 */
import { Application, Frame, GridLayout, Page, Utils, type View as NSView } from "@nativescript/core"
import { Scroll, View as MasonView } from "@triniwiz/nativescript-masonkit"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import type * as Scope from "effect/Scope"
import type * as Component from "effect/ui/Component"
import * as Html from "effect/ui/html/Html"
import * as HtmlSubscription from "effect/ui/html/HtmlSubscription"
import * as Renderer from "effect/ui/Renderer"
import * as Router from "effect/ui/Router"
import type * as View from "effect/ui/View"
import * as internalDialog from "./internal/dialogExtension.ts"
import { createMasonElement, createTextNode, getTagName, isTextNode, isViewNode } from "./internal/elements.ts"
import { createEventController, type EventController } from "./internal/events.ts"
import { installTapToDismissKeyboard, syncNativeInput } from "./internal/inputNative.ts"
import * as internalSelect from "./internal/select.ts"
import {
  ensureRuntimeGlobals,
  makeNativeAnimationFrames,
  makeNativeGlobalEvents,
  makeNativeHtmlHost,
  makeNativeMediaQueries
} from "./internal/services.ts"
import { applyAttr, applyNonControlledProp, initAccessibility, setPopoverOpenState } from "./internal/styles.ts"
import * as internalSvg from "./internal/svg.ts"
import { createTopLayerView, safeAreaInsetsOf } from "./internal/topLayer.ts"
import * as internalVideo from "./internal/video.ts"
import type { DialogPresenter } from "./MasonDialog.ts"

/**
 * A text node MasonKit adopts natively: writing `data` updates the native
 * text and requests layout.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MasonTextNode {
  readonly _kind: "text"
  readonly nodeType: 3
  readonly nodeName: "#text"
  data: string
  text: string
}

/**
 * A node `MasonHost` manages: a NativeScript or MasonKit `View`, or a
 * {@link MasonTextNode}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type MasonNode = NSView | MasonTextNode

/**
 * The class `MasonHost` instantiates for an HTML tag.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type ElementConstructor = new() => NSView

/**
 * Window safe-area insets in DIPs.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface SafeAreaInsets {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

/**
 * A MasonKit root stacked above the app, which extensions present overlays
 * such as `<dialog>` into.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TopLayer {
  readonly view: NSView
  /** The window's safe-area insets in DIPs, read when an overlay opens. */
  readonly safeAreaInsets: () => SafeAreaInsets
}

/**
 * The host's event dispatch, as extensions drive it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ExtensionEvents {
  /** Dispatches `name` to the element's own handlers only. Returns `false` when a handler prevented it. */
  readonly fireDirect: (
    node: NSView,
    name: string,
    payload: unknown,
    preventDefault?: (() => void) | undefined
  ) => boolean
  /** While on, native change notifications are not reported as user edits. */
  readonly setSuppressing: (on: boolean) => void
  /** Reports a value the extension changed for the user as `input` then `change`. */
  readonly emitControlEdit: (node: NSView) => void
}

/**
 * What an {@link Extension} reads from the host it is composed into.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ExtensionHost {
  readonly events: ExtensionEvents
  /** The element's lowercase tag; `#text` for text nodes. */
  readonly tagOf: (node: MasonNode) => string | undefined
  readonly isElement: (node: MasonNode | undefined) => node is NSView
  readonly parentOf: (node: MasonNode) => MasonNode | undefined
  readonly childrenOf: (node: MasonNode) => ReadonlyArray<MasonNode>
  readonly textOf: (node: MasonNode) => string
  /** Creates an element through the host's element factory. */
  readonly createElement: (tag: string) => NSView
  readonly createText: (text: string) => MasonTextNode
  /** Whether the app controls `name` on `view` through `setProp`. */
  readonly isControlled: (view: NSView, name: string) => boolean
  readonly resolveAssetUrl: (url: string, tag: string, attribute: string) => string
  /** The host's top layer; `undefined` when it has none. */
  readonly topLayer: TopLayer | undefined
}

/**
 * The hooks one host runs for an {@link Extension}.
 *
 * **Details**
 *
 * Each hook runs for every element and acts only on the ones the extension
 * owns; `tag` is the element's lowercase tag. Hooks that return a boolean
 * return `true` when they handled the call, which stops the host and later
 * extensions from handling it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ExtensionHooks {
  readonly created?: ((view: NSView, tag: string) => void) | undefined
  /** Children stay in the logical tree only; the extension draws them. */
  readonly ownsChildren?: ((tag: string) => boolean) | undefined
  /** Shown by the extension rather than attached inside its parent. */
  readonly portal?: ((tag: string) => boolean) | undefined
  readonly setAttr?:
    | ((
      view: NSView,
      tag: string,
      name: string,
      value: string | undefined,
      previous: string | undefined
    ) => boolean)
    | undefined
  /** Sets a controlled prop; `value` is `undefined` when the app stops controlling it. */
  readonly setControlled?: ((view: NSView, tag: string, name: string, value: unknown) => boolean) | undefined
  /** The host changed controlled prop `name` of `view`, from the app or reverting a rejected edit. */
  readonly controlledWritten?: ((view: NSView, tag: string, name: string) => void) | undefined
  readonly inserted?: ((node: MasonNode) => void) | undefined
  /** A text node's content changed. */
  readonly setText?: ((node: MasonTextNode, text: string) => void) | undefined
  /** A child left `parent`, by removal or by moving elsewhere. */
  readonly childrenChanged?: ((parent: MasonNode) => void) | undefined
  /**
   * `view` is leaving the tree, visited once per element of the removed
   * subtree before it detaches, so `parentOf` still resolves.
   */
  readonly removed?: ((view: NSView, tag: string) => void) | undefined
  readonly commit?: (() => void) | undefined
  readonly dispose?: (() => void) | undefined
}

/**
 * Element behavior composed into {@link makeHost}, for elements whose native
 * view is drawn from their logical subtree or shown outside their parent.
 *
 * **Details**
 *
 * `make` runs once per host and returns that host's {@link ExtensionHooks}.
 * `elements` supplies element classes for the tags the extension draws; the
 * host reads it when it first creates an element, and
 * `MakeHostOptions.elements` wins over it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Extension {
  readonly elements?: (() => Readonly<Record<string, ElementConstructor>>) | undefined
  readonly make: (host: ExtensionHost) => ExtensionHooks
}

/**
 * Passes when a root component renders HTML or is host-neutral, and otherwise
 * names the host its vocabulary requires.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type MasonRoot<V> = [Renderer.HostOf<V>] extends [Html.Host] ? unknown
  : {
    readonly "MasonHost.mount shows HTML elements. This root's vocabulary needs": Renderer.HostOf<V>
  }

/**
 * Options accepted by {@link makeHost} and {@link layer}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MakeHostOptions {
  /** Classes for HTML tags, over the built-in MasonKit ones. */
  readonly elements?: Readonly<Record<string, ElementConstructor>> | undefined
  /** Creates every element in place of the built-in classes, such as fake views in tests. */
  readonly createElement?: ((tag: string) => NSView) | undefined
  /** Called whenever the document `<title>` changes. */
  readonly onTitle?: ((title: string) => void) | undefined
  /**
   * Controls how `Mount.make` and `Mount.makeStream` work runs. By default,
   * runs `@effect/ui-nativescript/` mounts and safely skips browser-DOM
   * `effect/ui/kit` mounts. Pass `true` to run all mounts, `false` to skip all
   * mounts, or a custom stand-in function.
   */
  readonly runsMounts?: Renderer.Host<MasonNode>["runsMounts"] | undefined
  /**
   * Rewrites `src` and `poster` URLs before they reach the native view. There
   * is no document origin natively, so root-relative URLs need a base. Wins
   * over `assetBaseUrl`.
   */
  readonly resolveUrl?:
    | ((url: string, context: { readonly tag: string; readonly attribute: string }) => string)
    | undefined
  /**
   * The base relative and root-relative `src` and `poster` URLs resolve
   * against, such as `https://cdn.example.com` or `~/assets` for an app
   * folder.
   */
  readonly assetBaseUrl?: string | undefined
  /**
   * Called when an `<a href>` is tapped and no click handler prevented it;
   * return `true` when handled. Otherwise hrefs the `Router` in context parses
   * navigate it, and `http(s):`, `mailto:`, `tel:` and `sms:` URLs open with
   * the system handler.
   */
  readonly onNavigate?: ((href: string) => boolean | void) | undefined
  /**
   * Element behaviors to compose, in place of {@link defaultExtensions}
   * (`<select>`, `<svg>`, `<video>` and `<dialog>`); `[]` composes none. An
   * element no extension owns renders as a block with its children inline,
   * so a `<dialog>` without {@link dialogExtension} is always shown.
   */
  readonly extensions?: ReadonlyArray<Extension> | undefined
  /**
   * Presents `<dialog>` for the default extensions. With `extensions`, pass it
   * to {@link dialogExtension} instead.
   */
  readonly dialogPresenter?: DialogPresenter | undefined
  /**
   * The MasonKit root above the app that extensions present overlays such as
   * `<dialog>` into. `run` provides the one it stacks above its `Frame`.
   */
  readonly topLayer?: TopLayer | undefined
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
  readonly host?: MakeHostOptions | undefined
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
  /** The `ActionBar` title until the tree sets `Head.title`. */
  readonly title?: string | undefined
  /** Hides the `ActionBar`, for apps that draw their own header. Defaults to `false`. */
  readonly actionBarHidden?: boolean | undefined
  /** MasonKit's CSS preflight (`box-sizing: border-box`, zero margins). Defaults to `true`. */
  readonly preflight?: boolean | undefined
  /** Class names for the root scroll container. Defaults to `mason-root`. */
  readonly rootClassName?: string | undefined
  /** Provides the services the app requires. */
  readonly layer?: Layer.Layer<R, never, never> | undefined
  /**
   * Builds the app's root view in place of the default `Frame`, `Page` and
   * MasonKit `Scroll`. Call `mountInto` with the container to render into.
   */
  readonly createRoot?: ((mountInto: (container: NSView, page?: Page) => void) => NSView) | undefined
}

/**
 * The props the host keeps as the app set them: a user edit the app does not
 * accept is reverted.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.0
 */
export const controlledProps: ReadonlySet<string> = new Set([
  "value",
  "checked",
  "selected",
  "open",
  "popoverOpen"
])

const NATIVE_MOUNT_PREFIX = "@effect/ui-nativescript/"

type MountRunner = Exclude<Renderer.Host<MasonNode>["runsMounts"], boolean>

const defaultRunsMounts: MountRunner = (
  hostMount,
  send,
  changes
) => {
  if (!hostMount.mount.name.startsWith(NATIVE_MOUNT_PREFIX)) return Effect.void
  const run = (hostMount.mount as unknown as {
    readonly run?: (
      node: unknown,
      args: unknown,
      changes: Parameters<MountRunner>[2],
      send: Parameters<MountRunner>[1]
    ) => Effect.Effect<void>
  }).run
  return typeof run === "function"
    ? run(hostMount.node, hostMount.mount.args, changes, send)
    : Effect.void
}

const NO_INSETS: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 }

const INPUT_TRAIT_ATTRS: ReadonlySet<string> = new Set([
  "type",
  "inputmode",
  "autocapitalize",
  "autocorrect",
  "spellcheck",
  "enterkeyhint",
  "autocomplete"
])

interface HostInternals {
  readonly navigate?: ((href: string) => boolean) | undefined
}

const routerNavigation: Effect.Effect<HostInternals> = Effect.map(
  Effect.serviceOption(Router.Router),
  (router): HostInternals =>
    Option.isNone(router)
      ? {}
      : {
        navigate: (href) => {
          const r = router.value
          if (Option.isNone(r.routes.parse(href) as Option.Option<unknown>)) return false
          Effect.runFork(r.navigate(href))
          return true
        }
      }
)

type MasonParentView = NSView & {
  insertBefore?: (child: unknown, ref: unknown) => void
  addChild?: (child: unknown) => void
  removeChild?: (child: unknown) => void
}

/**
 * `<select>`, `<optgroup>` and `<datalist>`: a `<select>` shows its selected
 * option's label and opens the platform's action dialog when tapped. A picked
 * option sets `value` and raises `input` then `change`. Options stay in the
 * logical tree only.
 *
 * @stability experimental
 * @category extensions
 * @since 4.2.0
 */
export const selectExtension: () => Extension = internalSelect.selectExtension

/**
 * `<svg>` drawn natively, with Core Animation shape layers on iOS and a
 * Canvas overlay on Android. The outermost `<svg>` redraws its subtree of
 * `<g>`, `<path>`, `<circle>`, `<ellipse>`, `<rect>`, `<line>`, `<polyline>`
 * and `<polygon>` at commit. Its `width` and `height` attributes size it at
 * stylesheet precedence, so CSS still overrides them.
 *
 * @stability experimental
 * @category extensions
 * @since 4.2.0
 */
export const svgExtension: () => Extension = internalSvg.svgExtension

/**
 * `<video>` on `AVPlayerViewController` (iOS) and `VideoView` (Android),
 * filling the element's CSS box. It reads `src` or the first playable
 * `<source>` child, `poster`, `controls`, `autoplay`, `muted` and `loop`, and
 * raises `play`, `pause`, `ended` and `loadedmetadata`.
 *
 * @stability experimental
 * @category extensions
 * @since 4.2.0
 */
export const videoExtension: () => Extension = internalVideo.videoExtension

/**
 * `<dialog>` shown by `presenter` instead of inside its parent: from
 * `showModal()` (the `modal` prop), the `open` attribute or prop, or
 * `popoverOpen`. A dismissal the user asks for, such as a backdrop tap,
 * raises `cancel`, and a dialog the platform closes, such as a dismissed
 * sheet, raises `close`.
 *
 * **Details**
 *
 * Without `presenter`, dialogs show in the host's {@link TopLayer}, or in one
 * attached to the app window when the host has none, and sheets
 * (`data-presentation="sheet"`) show as native sheets.
 *
 * @stability experimental
 * @category extensions
 * @since 4.2.0
 */
export const dialogExtension: (presenter?: DialogPresenter | undefined) => Extension = internalDialog.dialogExtension

/**
 * The extensions {@link makeHost} composes when `MakeHostOptions.extensions`
 * is not given: {@link selectExtension}, {@link svgExtension},
 * {@link videoExtension}, and {@link dialogExtension} with
 * `options.dialogPresenter`.
 *
 * @stability experimental
 * @category extensions
 * @since 4.2.0
 */
export const defaultExtensions = (options?: MakeHostOptions | undefined): ReadonlyArray<Extension> => [
  selectExtension(),
  svgExtension(),
  videoExtension(),
  dialogExtension(options?.dialogPresenter)
]

/**
 * Builds the `Renderer.Host` for HTML trees on MasonKit views, with the event
 * controller the `Html` services dispatch through and `dispose`, which
 * releases what its extensions hold.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeHost = (
  options?: MakeHostOptions | undefined
): Renderer.Host<MasonNode> & {
  readonly eventController: EventController
  readonly dispose: () => void
} => makeHostWith(options, {})

const makeHostWith = (
  options: MakeHostOptions | undefined,
  internal: HostInternals
): Renderer.Host<MasonNode> & {
  readonly eventController: EventController
  readonly dispose: () => void
} => {
  ensureRuntimeGlobals()

  const parents = new WeakMap<MasonNode, MasonNode>()
  const childrenMap = new WeakMap<MasonNode, Array<MasonNode>>()
  const wantedControlled = new WeakMap<NSView, Map<string, unknown>>()
  const pendingReverts = new Set<NSView>()
  let revertScheduled = false
  let lastTitle: string | undefined

  const extensions = options?.extensions ?? defaultExtensions(options)
  let elements: Readonly<Record<string, ElementConstructor>> | undefined
  const elementsOf = (): Readonly<Record<string, ElementConstructor>> => {
    if (elements !== undefined) return elements
    // Assigned last to first, so earlier extensions and then `options.elements` win.
    const merged: Record<string, ElementConstructor> = {}
    for (let i = extensions.length - 1; i >= 0; i--) {
      Object.assign(merged, extensions[i]!.elements?.())
    }
    return (elements = Object.assign(merged, options?.elements))
  }
  const createView = (tag: string): NSView =>
    options?.createElement ? options.createElement(tag) : createMasonElement(tag, elementsOf())

  const getChildren = (node: MasonNode): Array<MasonNode> => {
    let list = childrenMap.get(node)
    if (list === undefined) {
      list = []
      childrenMap.set(node, list)
    }
    return list
  }

  const textOf = (node: MasonNode): string => {
    if (isTextNode(node)) return node.data
    let out = ""
    for (const child of getChildren(node)) out += textOf(child)
    return out
  }

  const resolveAssetUrl = (url: string, tag: string, attribute: string): string => {
    if (options?.resolveUrl) return options.resolveUrl(url, { tag, attribute })
    const base = options?.assetBaseUrl
    if (!base || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("~") || url.startsWith("//")) {
      return url
    }
    const trimmedBase = base.endsWith("/") ? base.slice(0, -1) : base
    return url.startsWith("/") ? `${trimmedBase}${url}` : `${trimmedBase}/${url}`
  }

  const events = createEventController(
    {
      parentOf: (node) => parents.get(node),
      childrenOf: (node) => getChildren(node)
    },
    (node, handled) => {
      if (!wantedControlled.has(node)) return
      if (handled) scheduleRevert(node)
      else revertControlled(node)
    }
  )

  const tagOf = (node: MasonNode): string => getTagName(node) ?? ""

  const hooks: ReadonlyArray<ExtensionHooks> = extensions.map((extension) =>
    extension.make({
      events,
      tagOf: getTagName,
      isElement: (node): node is NSView => node !== undefined && isViewNode(node),
      parentOf: (node) => parents.get(node),
      childrenOf: getChildren,
      textOf,
      createElement: createView,
      createText: createTextNode,
      isControlled: (view, name) => wantedControlled.get(view)?.has(name) === true,
      resolveAssetUrl,
      topLayer: options?.topLayer
    })
  )
  const anyHook = (test: (h: ExtensionHooks) => boolean | undefined): boolean => hooks.some(test)

  const isPortalElement = (node: MasonNode): boolean => isViewNode(node) && anyHook((h) => h.portal?.(tagOf(node)))

  const rendersChildrenItself = (parent: MasonNode): boolean =>
    isViewNode(parent) && anyHook((h) => h.ownsChildren?.(tagOf(parent)))

  const childrenChanged = (parent: MasonNode): void => {
    for (const h of hooks) h.childrenChanged?.(parent)
  }

  const findNextNativeSibling = (
    siblings: ReadonlyArray<MasonNode>,
    fromIndex: number
  ): MasonNode | undefined => {
    for (let i = fromIndex; i < siblings.length; i++) {
      const candidate = siblings[i]!
      if (!isPortalElement(candidate)) return candidate
    }
    return undefined
  }

  const writeControlledProp = (view: NSView, name: string, value: unknown): void => {
    const tag = tagOf(view)
    if (anyHook((h) => h.setControlled?.(view, tag, name, value))) return
    if (writeCoreControlledProp(view, name, value)) {
      for (const h of hooks) h.controlledWritten?.(view, tag, name)
    }
  }

  const writeCoreControlledProp = (view: NSView, name: string, value: unknown): boolean => {
    const anyView = view as unknown as Record<string, unknown>
    if (name === "value") {
      const next = value == null ? "" : String(value)
      const current = String(anyView["value"] ?? anyView["text"] ?? "")
      if (current === next) return false
      events.setSuppressing(true)
      try {
        anyView["value"] = next
        if ("text" in anyView && typeof anyView["text"] === "string") {
          anyView["text"] = next
        }
      } finally {
        events.setSuppressing(false)
      }
      events.syncReportedValue(view, next)
      return true
    }
    if (name === "checked") {
      const next = Boolean(value)
      if (Boolean(anyView["checked"]) === next) return false
      events.setSuppressing(true)
      try {
        anyView["checked"] = next
      } finally {
        events.setSuppressing(false)
      }
      return true
    }
    if (name === "popoverOpen") {
      const next = Boolean(value)
      if (anyView["popoverOpen"] === next) return false
      setPopoverOpenState(view, next)
      return true
    }
    if (name === "open") {
      const next = Boolean(value)
      if (Boolean(anyView["open"]) === next) return false
      anyView["open"] = next
      return true
    }
    if (anyView[name] === value) return false
    anyView[name] = value
    return true
  }

  const revertControlled = (view: NSView): void => {
    const wanted = wantedControlled.get(view)
    if (!wanted) return
    for (const [prop, value] of wanted) {
      writeControlledProp(view, prop, value)
    }
  }

  const scheduleRevert = (view: NSView): void => {
    pendingReverts.add(view)
    if (!revertScheduled) {
      revertScheduled = true
      queueMicrotask(() => {
        revertScheduled = false
        try {
          for (const node of pendingReverts) {
            revertControlled(node)
          }
        } finally {
          pendingReverts.clear()
        }
      })
    }
  }

  const detachNative = (parent: MasonNode, child: MasonNode): void => {
    if (isPortalElement(child) || rendersChildrenItself(parent)) return
    const p = parent as MasonParentView
    try {
      p.removeChild?.(child)
    } catch {
      // MasonKit throws when the native child is already gone.
    }
  }

  const attachNative = (
    parent: MasonNode,
    child: MasonNode,
    nativeRef: MasonNode | undefined
  ): void => {
    if (isPortalElement(child) || rendersChildrenItself(parent)) return
    const p = parent as MasonParentView
    if (typeof p.insertBefore === "function") {
      p.insertBefore(child, nativeRef ?? null)
    } else if (typeof p.addChild === "function" && isViewNode(child)) {
      p.addChild(child)
    }
  }

  // A native accessibility element hides its descendants from VoiceOver and
  // TalkBack, so a control without `aria-label` is labelled with its text.
  const accessibleControls = new Set<NSView>()
  const dirtyAccessible = new Set<NSView>()

  const markAccessibleAncestors = (start: MasonNode | undefined): void => {
    let cur: MasonNode | undefined = start
    while (cur !== undefined) {
      if (isViewNode(cur) && accessibleControls.has(cur)) {
        dirtyAccessible.add(cur)
      }
      cur = parents.get(cur)
    }
  }

  const removedSubtree = (node: MasonNode): void => {
    if (isViewNode(node)) {
      accessibleControls.delete(node)
      dirtyAccessible.delete(node)
      pendingReverts.delete(node)
      const tag = tagOf(node)
      for (const h of hooks) h.removed?.(node, tag)
    }
    for (const child of getChildren(node)) {
      removedSubtree(child)
    }
  }

  const refreshAccessibilityLabels = (): void => {
    if (dirtyAccessible.size === 0) return
    for (const view of dirtyAccessible) {
      if (!accessibleControls.has(view)) continue
      const anyView = view as unknown as Record<string, unknown>
      if (anyView["aria-label"] != null) continue
      const label = textOf(view).replace(/\s+/g, " ").trim()
      if (anyView["accessibilityLabel"] !== label) anyView["accessibilityLabel"] = label
    }
    dirtyAccessible.clear()
  }

  const followLink = (href: string): boolean => {
    if (options?.onNavigate) return options.onNavigate(href) === true
    if (internal.navigate?.(href) === true) return true
    if (/^(https?:|mailto:|tel:|sms:)/i.test(href)) {
      try {
        return Utils.openUrl(href)
      } catch {
        return false
      }
    }
    return false
  }

  const detachLogical = (node: MasonNode): void => {
    const oldParent = parents.get(node)
    if (oldParent === undefined) return
    const list = getChildren(oldParent)
    const idx = list.indexOf(node)
    if (idx >= 0) list.splice(idx, 1)
    parents.delete(node)
    detachNative(oldParent, node)
  }

  return {
    eventController: events,

    createElement(tag) {
      const view = createView(tag)
      const tagName = getTagName(view)
      if (tagName === undefined) return view
      if (initAccessibility(view, tagName)) {
        accessibleControls.add(view)
        dirtyAccessible.add(view)
      }
      if (tagName === "button") {
        events.wireSubmitTrigger(view)
      } else if (tagName === "a") {
        events.wireAnchorTrigger(view, followLink)
      }
      for (const h of hooks) h.created?.(view, tagName)
      return view
    },

    createText(text) {
      return createTextNode(text)
    },

    setText(node, text) {
      if (!isTextNode(node) || node.data === text) return
      node.text = text
      node.data = text
      markAccessibleAncestors(parents.get(node))
      for (const h of hooks) h.setText?.(node, text)
    },

    setAttr(node, name, value, previous) {
      if (!isViewNode(node)) return
      const lower = name.toLowerCase()
      const tagName = tagOf(node)
      if (anyHook((h) => h.setAttr?.(node, tagName, name, value, previous))) return
      if ((lower === "src" || lower === "poster") && value) {
        applyAttr(node, name, resolveAssetUrl(value, tagName, lower), previous)
        return
      }
      applyAttr(node, name, value, previous)
      if (lower === "aria-label" && accessibleControls.has(node)) {
        dirtyAccessible.add(node)
      }
      if (INPUT_TRAIT_ATTRS.has(lower) && (tagName === "input" || tagName === "textarea")) {
        syncNativeInput(node, tagName)
      }
    },

    setProp(node, name, value) {
      if (!isViewNode(node)) return
      if (!controlledProps.has(name)) {
        applyNonControlledProp(node, name, value)
        return
      }
      if (name === "value" || name === "checked") {
        events.ensureControlledListener(node)
      }
      let wanted = wantedControlled.get(node)
      if (value === undefined) {
        wanted?.delete(name)
        const tag = tagOf(node)
        if (!anyHook((h) => h.setControlled?.(node, tag, name, undefined))) {
          if (name === "popoverOpen") {
            setPopoverOpenState(node, false)
          } else if (name === "value") {
            writeCoreControlledProp(node, "value", "")
          } else if (name === "checked" || name === "open") {
            writeCoreControlledProp(node, name, false)
          }
        }
        return
      }
      if (wanted === undefined) {
        wanted = new Map()
        wantedControlled.set(node, wanted)
      }
      wanted.set(name, value)
      writeControlledProp(node, name, value)
    },

    insertBefore(parent, node, ref) {
      const oldParent = parents.get(node)
      if (oldParent !== undefined) {
        detachLogical(node)
        markAccessibleAncestors(oldParent)
        childrenChanged(oldParent)
      }

      const siblings = getChildren(parent)
      const refIndex = ref === undefined ? -1 : siblings.indexOf(ref)
      const insertIndex = refIndex < 0 ? siblings.length : refIndex
      // Found before the splice: portals at or after the reference have no native position.
      const nativeRef = refIndex < 0 ? undefined : findNextNativeSibling(siblings, refIndex)

      siblings.splice(insertIndex, 0, node)
      parents.set(node, parent)
      attachNative(parent, node, nativeRef)
      markAccessibleAncestors(parent)
      for (const h of hooks) h.inserted?.(node)
    },

    remove(node) {
      removedSubtree(node)
      const parent = parents.get(node)
      detachLogical(node)
      if (parent !== undefined) {
        markAccessibleAncestors(parent)
        childrenChanged(parent)
      }
    },

    removeChildren(parent, nodes) {
      for (const node of nodes) {
        removedSubtree(node)
        detachLogical(node)
      }
      markAccessibleAncestors(parent)
      childrenChanged(parent)
    },

    parentOf(node) {
      return parents.get(node)
    },

    nextOf(node) {
      const parent = parents.get(node)
      if (parent === undefined) return undefined
      const siblings = getChildren(parent)
      const idx = siblings.indexOf(node)
      return idx >= 0 ? siblings[idx + 1] : undefined
    },

    setEvents(node, handlers, dispatch, eventOptions) {
      if (!isViewNode(node)) return
      events.setEvents(node, handlers, dispatch, eventOptions)
    },

    elements: [Html.name],
    controlled: controlledProps,
    runsMounts: options?.runsMounts ?? defaultRunsMounts,

    commit() {
      refreshAccessibilityLabels()
      for (const h of hooks) h.commit?.()
    },

    head(head) {
      const title = (head as { readonly title?: string | undefined } | undefined)?.title
      if (title !== undefined && title !== lastTitle) {
        lastTitle = title
        options?.onTitle?.(title)
      }
    },

    dispose() {
      for (const h of hooks) h.dispose?.()
      accessibleControls.clear()
      dirtyAccessible.clear()
      pendingReverts.clear()
    }
  }
}

const makeContext = (
  host: ReturnType<typeof makeHost>
): Context.Context<Renderer.Renderer | Html.Host> =>
  Context.make(Renderer.Renderer, { host }).pipe(
    Context.add(Html.Host, makeNativeHtmlHost(host.eventController)),
    Context.add(HtmlSubscription.AnimationFrames, makeNativeAnimationFrames()),
    Context.add(HtmlSubscription.MediaQueries, makeNativeMediaQueries()),
    Context.add(HtmlSubscription.GlobalEvents, makeNativeGlobalEvents())
  )

const acquireHost = (
  options: MakeHostOptions | undefined
): Effect.Effect<ReturnType<typeof makeHost>, never, Scope.Scope> =>
  Effect.flatMap(routerNavigation, (internal) =>
    Effect.acquireRelease(
      Effect.sync(() => makeHostWith(options, internal)),
      (host) => Effect.sync(host.dispose)
    ))

/**
 * Provides `Renderer.Renderer`, `Html.Host`, and the native
 * `HtmlSubscription` services for the life of the Layer. Links follow the
 * `Router` in context, if any.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = (
  options?: MakeHostOptions | undefined
): Layer.Layer<Renderer.Renderer | Html.Host> => Layer.effectContext(Effect.map(acquireHost(options), makeContext))

/**
 * Mounts an HTML component tree into a NativeScript container view for the
 * life of the current Scope, returning its `Renderer.Root`.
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
    & MasonRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  container: NSView,
  options?: MountOptions<V, RF, Events> | undefined
): Effect.Effect<
  Renderer.Root<Model, Msg, Props>,
  never,
  Exclude<R | RF | RP, Html.Host> | Scope.Scope
> =>
  Effect.flatMap(acquireHost(options?.host), (host) =>
    Effect.provideContext(
      Renderer.mount(component as any, props as any, container, {
        fallback: options?.fallback as any,
        query: options?.query,
        head: options?.head,
        onEmit: options?.onEmit
      }),
      makeContext(host)
    )) as any

/**
 * A Layer that mounts an HTML component tree into a NativeScript container
 * view for as long as the Layer is alive.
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
    & MasonRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  container: NSView,
  options?: MountOptions<V, RF, Events> | undefined
): Layer.Layer<never, never, Exclude<R | RF | RP, Html.Host>> =>
  Layer.effectDiscard(mountEffect(component, props, container, options)) as any

/**
 * Starts a NativeScript application that renders `component` in a `Frame`,
 * `Page` and MasonKit `Scroll`, with a {@link TopLayer} above them for
 * `<dialog>`, and keeps the `ActionBar` title in step with `Head.title`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const run = <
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
    & MasonRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  options?: RunOptions<V, RF, Events, Exclude<R | RF | RP, Html.Host>> | undefined
): void => {
  ensureRuntimeGlobals()
  if (options?.preflight !== false) {
    ;(MasonView as unknown as { preflight: boolean }).preflight = true
  }

  let safeAreaOf: (() => SafeAreaInsets) | undefined
  const mountInto = (container: NSView, page?: Page, topLayer?: NSView): void => {
    const onTitle = (title: string) => {
      if (page?.actionBar) page.actionBar.title = title
      options?.host?.onTitle?.(title)
    }
    const app = mount(component, props, container, {
      ...options,
      host: {
        ...(topLayer ? { topLayer: { view: topLayer, safeAreaInsets: () => safeAreaOf?.() ?? NO_INSETS } } : {}),
        ...options?.host,
        onTitle
      }
    })
    const provided = options?.layer ? Layer.provide(app, options.layer) : app
    Effect.runFork(Layer.launch(provided as Layer.Layer<never>))
  }

  Application.run({
    create: () => {
      if (options?.createRoot) return options.createRoot(mountInto)

      // Covers the whole window; dialog presenters keep content inside the safe area.
      const topLayer = createTopLayerView()

      const frame = new Frame()
      frame.navigate({
        create: () => {
          const page = new Page()
          page.actionBarHidden = options?.actionBarHidden ?? false
          if (options?.title && page.actionBar) page.actionBar.title = options.title

          const scroll = new Scroll() as unknown as NSView
          scroll.className = options?.rootClassName ?? "mason-root"
          const scrollStyle = scroll.style as unknown as Record<string, unknown>
          scrollStyle["width"] = "100%"
          scrollStyle["height"] = "100%"

          page.content = scroll
          mountInto(scroll, page, topLayer)
          return page
        },
        animated: false
      })

      const appRoot = new GridLayout()
      ;(appRoot as unknown as Record<string, unknown>)["iosOverflowSafeArea"] = true
      appRoot.addChild(frame)
      appRoot.addChild(topLayer)
      let uninstallTapDismiss: (() => void) | undefined
      appRoot.on("loaded", () => {
        uninstallTapDismiss?.()
        uninstallTapDismiss = installTapToDismissKeyboard(appRoot)
      })
      appRoot.on("unloaded", () => {
        uninstallTapDismiss?.()
        uninstallTapDismiss = undefined
      })
      safeAreaOf = () => safeAreaInsetsOf(appRoot)
      return appRoot
    }
  })
}
