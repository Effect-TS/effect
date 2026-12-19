/**
 * The NativeScript core element vocabulary for `effect/ui`: layouts such as
 * `stackLayout` and `gridLayout`, and controls such as `label`, `textField`
 * and `switch`, as tags on `h`, with typed plain-data event payloads, the
 * `NativeScript.Host` marker, and refs typed by view.
 *
 * Define components with `NativeScript.component`, which supplies the
 * vocabulary, and mount them with `NativeScriptHost`. Type reusable pure view
 * functions with `NativeScript.H<Msg>`.
 *
 * @stability experimental
 * @since 4.2.0
 */
import type {
  AbsoluteLayout,
  ActivityIndicator,
  Button,
  ContentView,
  DockLayout,
  FlexboxLayout,
  GridLayout,
  Image,
  Label,
  Progress,
  ScrollView,
  SearchBar,
  Slider,
  StackLayout,
  Switch,
  TextField,
  TextView,
  View as NSView,
  WrapLayout
} from "@nativescript/core"
import * as Context from "effect/Context"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import * as View from "effect/ui/View"

/**
 * The position and size of a view in its window, in device-independent
 * pixels.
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
 * What `NativeScriptCommand.animate` animates, passed to the view's
 * `animate`. `rotate` is in degrees and `duration` in milliseconds.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface AnimateOptions {
  readonly opacity?: number | undefined
  readonly scale?: { readonly x: number; readonly y: number } | undefined
  readonly translate?: { readonly x: number; readonly y: number } | undefined
  readonly rotate?: number | undefined
  readonly duration?: number | undefined
  readonly delay?: number | undefined
  readonly curve?: string | undefined
}

/**
 * The NativeScript core host marker and the view operations
 * `NativeScriptCommand` runs. Provided by `NativeScriptHost.layer`.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export class Host extends Context.Service<Host, {
  readonly focus: (node: NSView) => void
  readonly blur: (node: NSView) => void
  readonly measure: (node: NSView) => Rect
  readonly scrollTo?: ((node: NSView, x: number, y: number, animated?: boolean) => void) | undefined
  readonly animate: (node: NSView, options: AnimateOptions) => Promise<void>
}>()("@effect/ui-nativescript/NativeScript/Host") {}

declare module "effect/ui/Command" {
  interface FrameworkServices {
    readonly NativeScriptHost: Host
  }
}

/**
 * Payload of `tap`, `loaded`, `unloaded`, `focus`, `blur` and a search bar's
 * `clear`.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface EmptyPayload {}

/**
 * Payload of `textChange`: the view's text after the edit.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface TextChangePayload {
  readonly value: string
}

/**
 * Payload of a `switch`'s `checkedChange`.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface CheckedChangePayload {
  readonly checked: boolean
}

/**
 * Payload of a `slider`'s `valueChange`.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface ValueChangePayload {
  readonly value: number
}

/**
 * Payload of a text field's `returnPress` and a search bar's `submit`: the
 * view's text.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface SubmitPayload {
  readonly value: string
}

/**
 * Payload of a `scrollView`'s `scroll` event: the horizontal and vertical
 * offsets in DIPs.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface ScrollPayload {
  readonly scrollX: number
  readonly scrollY: number
}

/**
 * Events every view raises.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface BaseEvents {
  readonly tap: EmptyPayload
  readonly loaded: EmptyPayload
  readonly unloaded: EmptyPayload
}

/**
 * Events of a `textField` or `textView`.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface EditableTextEvents extends BaseEvents {
  readonly textChange: TextChangePayload
  readonly returnPress: SubmitPayload
  readonly focus: EmptyPayload
  readonly blur: EmptyPayload
}

/**
 * Events of a `searchBar`.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface SearchBarEvents extends BaseEvents {
  readonly textChange: TextChangePayload
  readonly submit: SubmitPayload
  readonly clear: EmptyPayload
}

/**
 * The events available on tag `K`.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export type EventsOf<K extends string> = K extends "textField" | "textView" ? EditableTextEvents
  : K extends "searchBar" ? SearchBarEvents
  : K extends "switch" ? BaseEvents & { readonly checkedChange: CheckedChangePayload }
  : K extends "slider" ? BaseEvents & { readonly valueChange: ValueChangePayload }
  : K extends "scrollView" ? BaseEvents & { readonly scroll: ScrollPayload }
  : BaseEvents

/**
 * The NativeScript view each tag creates, which refs to it resolve to.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TagNodeMap {
  readonly stackLayout: StackLayout
  readonly flexboxLayout: FlexboxLayout
  readonly gridLayout: GridLayout
  readonly wrapLayout: WrapLayout
  readonly absoluteLayout: AbsoluteLayout
  readonly dockLayout: DockLayout
  readonly scrollView: ScrollView
  readonly contentView: ContentView
  readonly label: Label
  readonly button: Button
  readonly textField: TextField
  readonly textView: TextView
  readonly switch: Switch
  readonly slider: Slider
  readonly progress: Progress
  readonly activityIndicator: ActivityIndicator
  readonly image: Image
  readonly searchBar: SearchBar
}

/**
 * Content allowed inside a container: elements, child components, slots and
 * element builders, but no text.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type NoTextContent<Msg, R = never> =
  | View.Element<Msg, R>
  | View.Child<Msg, R>
  | View.Outlet
  | View.ElementBuilder<Msg, R, any, any>

/**
 * A readonly array of children for a container.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type NoTextChildren<Msg, R = any> = ReadonlyArray<
  NoTextContent<Msg, R> | false | null | undefined
>

/**
 * One child argument accepted by a container. Strings and `View.Text` are
 * rejected at compile time and runtime: text is a property of `label`,
 * `button` and the text inputs.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type NoTextInput<Msg, R = never> =
  | NoTextContent<Msg, R>
  | false
  | null
  | undefined
  | NoTextChildren<Msg, R>

/**
 * Builder for every NativeScript view, with setters for the common view
 * properties and those of the controls.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export class LeafElement<
  out Msg,
  out R = never,
  in out E = Record<string, unknown>,
  in out Node = unknown,
  out Tag extends string = string
> extends View.ElementBuilder<Msg, R, E, Node, Tag> {
  /**
   * Phantom: keeps the NativeScript builder type through `View.WithRequirements`.
   *
   * @since 4.2.0
   */
  declare readonly "~With"?: LeafElement<Msg, R | this["~Add"], E, Node, Tag>

  /**
   * Sets the view's CSS class names.
   *
   * @since 4.2.0
   */
  class(value: string): this {
    return this.attr("class", value)
  }

  /**
   * Sets the view's `id`, for CSS and `getViewById`.
   *
   * @since 4.2.0
   */
  id(value: string): this {
    return this.attr("id", value)
  }

  /**
   * Sets properties of the view's `style`, such as `{ padding: 16 }`.
   * Repeated calls merge with earlier calls.
   *
   * @since 4.2.0
   */
  style(styles: Readonly<Record<string, unknown>>): this {
    const prev = this.elementProps["style"] as Readonly<Record<string, unknown>> | undefined
    return this.prop("style", prev === undefined ? styles : { ...prev, ...styles })
  }

  /**
   * Sets the text of a `label`, `button` or text input. Controlled: a user
   * edit the Model doesn't follow is reverted.
   *
   * @since 4.2.0
   */
  text(value: string): this {
    return this.prop("text", value)
  }

  /**
   * Sets the placeholder of a text input.
   *
   * @since 4.2.0
   */
  hint(value: string): this {
    return this.prop("hint", value)
  }

  /**
   * Sets whether a `label` or `button` wraps its text.
   *
   * @since 4.2.0
   */
  textWrap(value: boolean): this {
    return this.prop("textWrap", value)
  }

  /**
   * Sets whether a `switch` is on. Controlled.
   *
   * @since 4.2.0
   */
  checked(value: boolean): this {
    return this.prop("checked", value)
  }

  /**
   * Sets the value of a `slider` or `progress`. Controlled.
   *
   * @since 4.2.0
   */
  value(value: number): this {
    return this.prop("value", value)
  }

  /**
   * Sets the minimum value of a `slider`.
   *
   * @since 4.2.0
   */
  minValue(value: number): this {
    return this.prop("minValue", value)
  }

  /**
   * Sets the maximum value of a `slider` or `progress`.
   *
   * @since 4.2.0
   */
  maxValue(value: number): this {
    return this.prop("maxValue", value)
  }

  /**
   * Sets whether an `activityIndicator` spins.
   *
   * @since 4.2.0
   */
  busy(value: boolean): this {
    return this.prop("busy", value)
  }

  /**
   * Sets the source of an `image`: a URL, `~/` app path or `res://` resource.
   *
   * @since 4.2.0
   */
  src(value: string): this {
    return this.prop("src", value)
  }

  /**
   * Sets the view's `isEnabled`.
   *
   * @since 4.2.0
   */
  enabled(value: boolean): this {
    return this.prop("isEnabled", value)
  }

  /**
   * Sets the view's visibility. `collapse` also frees its space.
   *
   * @since 4.2.0
   */
  visibility(value: "visible" | "hidden" | "collapse"): this {
    return this.prop("visibility", value)
  }

  /**
   * Places the view in a row of its `gridLayout`.
   *
   * @since 4.2.0
   */
  row(value: number): this {
    return this.prop("row", value)
  }

  /**
   * Places the view in a column of its `gridLayout`.
   *
   * @since 4.2.0
   */
  col(value: number): this {
    return this.prop("col", value)
  }

  /**
   * Sets how many rows of its `gridLayout` the view spans.
   *
   * @since 4.2.0
   */
  rowSpan(value: number): this {
    return this.prop("rowSpan", value)
  }

  /**
   * Sets how many columns of its `gridLayout` the view spans.
   *
   * @since 4.2.0
   */
  colSpan(value: number): this {
    return this.prop("colSpan", value)
  }

  /**
   * Sets the edge of its `dockLayout` the view docks to.
   *
   * @since 4.2.0
   */
  dock(value: "left" | "top" | "right" | "bottom"): this {
    return this.prop("dock", value)
  }
}

/**
 * Builder for layouts and the views that hold content (`stackLayout`,
 * `gridLayout`, `scrollView`, `contentView` and the rest). Rejects text
 * children at compile time and runtime.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export class ContainerElement<
  out Msg,
  out R = never,
  in out E = Record<string, unknown>,
  in out Node = unknown,
  out Tag extends string = string
> extends LeafElement<Msg, R, E, Node, Tag> {
  /**
   * Phantom: keeps `children` through `View.WithRequirements`.
   *
   * @since 4.2.0
   */
  declare readonly "~With"?: ContainerElement<Msg, R | this["~Add"], E, Node, Tag>

  /**
   * Sets the orientation of a `stackLayout`, `wrapLayout` or `scrollView`.
   *
   * @since 4.2.0
   */
  orientation(value: "vertical" | "horizontal"): this {
    return this.prop("orientation", value)
  }

  /**
   * Sets the rows of a `gridLayout`, as a spec such as `"auto, *, 2*"`.
   *
   * @since 4.2.0
   */
  rows(spec: string): this {
    return this.prop("rows", spec)
  }

  /**
   * Sets the columns of a `gridLayout`, as a spec such as `"auto, *, 2*"`.
   *
   * @since 4.2.0
   */
  columns(spec: string): this {
    return this.prop("columns", spec)
  }

  /**
   * Adds element and child component children. Strings and `View.Text` are
   * rejected; put text in a `label`.
   *
   * @since 4.2.0
   */
  children<This, const C extends ReadonlyArray<NoTextInput<Msg, unknown>>>(
    this: This,
    ...inputs: C
  ): View.WithRequirements<This, View.Requirements<C[number]>>
  children(...inputs: ReadonlyArray<View.Input<Msg, unknown>>): unknown {
    return View.withNoTextContent(this, inputs, vocabulary)
  }
}

/**
 * Tags that hold child views.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const containerTags = [
  "stackLayout",
  "flexboxLayout",
  "gridLayout",
  "wrapLayout",
  "absoluteLayout",
  "dockLayout",
  "scrollView",
  "contentView"
] as const

/**
 * Tags of controls, which hold no children.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const leafTags = [
  "label",
  "button",
  "textField",
  "textView",
  "switch",
  "slider",
  "progress",
  "activityIndicator",
  "image",
  "searchBar"
] as const

/**
 * A tag that holds child views.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export type ContainerTag = typeof containerTags[number]

/**
 * A control tag.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export type LeafTag = typeof leafTags[number]

/**
 * Every tag of the vocabulary.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export type TagName = ContainerTag | LeafTag

/**
 * The element builders the NativeScript vocabulary adds to `h`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export type Tags<Msg> =
  & {
    readonly [K in ContainerTag]: View.Shorthand<
      ContainerElement<Msg, never, EventsOf<K>, TagNodeMap[K], K>
    >
  }
  & {
    readonly [K in LeafTag]: LeafElement<Msg, never, EventsOf<K>, TagNodeMap[K], K>
  }

/**
 * The type-level NativeScript vocabulary.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>
  readonly Host: Host
}

/**
 * The view helper for reusable pure NativeScript view functions, without a
 * component definition.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type H<Msg> = View.WithTags<Msg, unknown, Elements>

/**
 * Phantom type carrier so the `NativeScript` module namespace satisfies
 * `View.Vocabulary<Elements>`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const Elements: Elements | undefined = undefined

/**
 * The vocabulary name matched against `Host.elements`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const name = "nativescript"

const makeTags = (): Readonly<Record<string, LeafElement<any, any, any, any, any>>> => {
  const out: Record<string, LeafElement<any, any, any, any, any>> = {}
  for (const tag of containerTags) {
    out[tag] = View.shorthand(new ContainerElement(tag))
  }
  for (const tag of leafTags) {
    out[tag] = new LeafElement(tag)
  }
  return out
}

/**
 * Root element builders installed on `h`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const tags: Readonly<Record<string, LeafElement<any, any, any, any, any>>> = makeTags()

/**
 * Standalone NativeScript vocabulary value for `Component.define({ elements })`.
 * No tag holds text.
 *
 * @stability experimental
 * @category vocabulary
 * @since 4.2.0
 */
export const vocabulary: View.Vocabulary<Elements> = {
  name,
  tags,
  textParents: []
}

/**
 * Defines a component with the NativeScript vocabulary already supplied,
 * equivalent to `Component.define({ ...options, elements: NativeScript.vocabulary })`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const component: Component.Define<Elements> = Component.withElements(vocabulary)

/**
 * Declares a ref typed to the NativeScript view of `tag`.
 *
 * @stability experimental
 * @category refs
 * @since 4.2.0
 */
export const ref = <K extends TagName>(name: string, _tag: K): Renderer.Ref<TagNodeMap[K]> =>
  Renderer.ref<TagNodeMap[K]>(name)
