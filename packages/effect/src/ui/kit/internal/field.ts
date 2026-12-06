import * as Effect from "../../../Effect.ts"
import * as Component from "../../Component.ts"
import * as Html from "../../html/Html.ts"
import * as Mount from "../../Mount.ts"
import * as View from "../../View.ts"
import { visuallyHidden } from "./attributes.ts"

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

type Input<Msg> = Html.VoidElement<Msg, never, Html.EventsOf<"input">, HTMLInputElement, "input">

// A required control drawn on a <button>, which the browser never
// validates, next to a nameless native checkbox that it does: unchecked, it
// blocks the form's submission and matches `:invalid`. A checkbox may not
// sit inside a <button>, so both go in a `display:contents` span. The
// built control says whether it's disabled, whoever disabled it, and a
// disabled one submits and validates nothing. A headless component passes
// its own `input`, which moves focus to the control when focused.
export const validated = <Msg, R>(
  control: View.ElementBuilder<Msg, R, any, any>,
  checked: boolean,
  input?: Input<Msg>
) => {
  const built = View.build(control, [])
  const disabled = built.attrs.disabled !== undefined
  return new Html.Element<Msg, R>("span").attr("style", "display:contents").children(
    disabled ? withoutField(built) : built,
    (input ??
      new Html.VoidElement<Msg, never, Html.EventsOf<"input">, HTMLInputElement, "input">("input").onMount(
        FocusControl()
      ))
      .attrs({
        type: "checkbox",
        required: "",
        tabindex: "-1",
        "aria-hidden": "true",
        style: visuallyHidden
      })
      .checked(checked)
      .disabled(disabled)
  )
}
