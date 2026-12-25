import * as Effect from "../../../Effect.ts"
import * as Option from "../../../Option.ts"
import * as Schema from "../../../Schema.ts"
import * as Command from "../../Command.ts"
import * as Component from "../../Component.ts"
import * as Html from "../../html/Html.ts"
import * as Mount from "../../Mount.ts"
import * as Renderer from "../../Renderer.ts"
import * as View from "../../View.ts"
import { idSelector, visuallyHidden } from "./attributes.ts"
import { isElement } from "./dom.ts"
import { input } from "./formInputs.ts"

// The props of a control that submits one value when on and another, or
// nothing, when off.
interface FieldProps {
  readonly checked: boolean
  readonly disabled?: boolean | undefined
  readonly name?: string | undefined
  readonly value?: string | undefined
  readonly uncheckedValue?: string | undefined
  readonly form?: string | undefined
}

// What the form submits for these props, or nothing, like a checkbox: an off
// control without an `uncheckedValue` and a disabled one submit nothing.
const submitted = (props: FieldProps): string | undefined =>
  props.name === undefined || props.disabled === true
    ? undefined
    : props.checked
    ? (props.value ?? "on")
    : props.uncheckedValue

const proxies = new WeakSet<View.Node<any, any>>()

// The hidden input inside the root. A hidden input isn't interactive
// content, so it may sit inside a <button>, and a form still submits it.
export const field = (props: FieldProps): View.Node<never> | undefined => {
  const value = submitted(props)
  if (value === undefined) return undefined
  const node = View.toNode(
    new Html.VoidElement<never>("input")
      .attrs({
        type: "hidden",
        name: props.name,
        value,
        form: props.form
      })
  )
  proxies.add(node)
  return node
}

// The control without that input, for a control something else disabled
// after it read its own props, such as a field.
export const withoutField = <Msg, R>(
  control: View.Element<Msg, R>
): View.Element<Msg, R> => ({
  ...control,
  children: control.children.filter((node) => !proxies.has(node))
})

// The browser focuses an invalid input when it blocks a submission. This
// hands that focus on to the control drawn just before the input, for a
// control that has no message to do it with.
const FocusControl = Mount.make("FocusControl", {}, (node: HTMLInputElement) =>
  Effect.sync(() => {
    node.addEventListener("focus", () => (node.previousElementSibling as HTMLElement | null)?.focus())
    return Component.noop
  }))

// The attributes of a nameless native input that only the browser's
// validation sees.
export const validator = {
  required: "",
  tabindex: "-1",
  "aria-hidden": "true",
  style: visuallyHidden
} as const

// A required control drawn on a <button>, which the browser never
// validates, next to a nameless native checkbox that it does: unchecked, it
// blocks the form's submission and matches `:invalid`. A checkbox may not
// sit inside a <button>, so both go in a `display:contents` span. The
// built control says whether it's disabled, whoever disabled it, and a
// disabled one submits and validates nothing. A headless component passes
// its own `native` input, which moves focus to the control when focused.
export const validated = <Msg, R>(
  control: View.ElementBuilder<Msg, R, any, any>,
  checked: boolean,
  native: Html.VoidElement<Msg, never, Html.EventsOf<"input">, HTMLInputElement, "input"> = input().onMount(
    FocusControl()
  )
) => {
  const built = View.build(control, [])
  const disabled = built.attrs.disabled !== undefined
  return new Html.Element<Msg, R>("span").attr("style", "display:contents").children(
    disabled ? withoutField(built) : built,
    native.attrs({ type: "checkbox", ...validator }).checked(checked).disabled(disabled)
  )
}

// Enter on a native checkbox or radio presses the default button of its form,
// the first one that submits, and does nothing while that is disabled.
export const PressDefaultButton = Command.make(
  "PressDefaultButton",
  { args: { ref: Renderer.Ref, form: Schema.optional(Schema.String) } },
  ({ form: id, ref }) =>
    Renderer.Refs.use((refs) => refs.lookup(ref)).pipe(
      Effect.map(Option.map((control) => {
        if (!isElement(control)) return
        const root = control.getRootNode() as ParentNode
        const form = id === undefined
          ? (control as HTMLButtonElement).form
          : root.querySelector(idSelector(id))
        if (form === null) return
        Array.from(root.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input"))
          .find((button) => button.form === form && (button.type === "submit" || button.type === "image"))
          ?.click()
      })),
      Effect.as(Component.noop)
    )
)
