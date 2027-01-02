import * as Effect from "../../../Effect.ts"
import * as Option from "../../../Option.ts"
import * as Schema from "../../../Schema.ts"
import * as Command from "../../Command.ts"
import * as Html from "../../html/Html.ts"
import { onCommit } from "../../internal/services.ts"
import * as Renderer from "../../Renderer.ts"
import { focusedOf, isElement, showsIn } from "./dom.ts"

// Check after the render. The user may have moved on, or the focused
// element may have been removed, leaving focus on the document body.
export const canMoveFocus = (root: Element): boolean => {
  const focused = focusedOf(root)
  return focused === null || focused === root.ownerDocument.body || showsIn(root, focused)
}

const options = {
  [onCommit]: true,
  args: {
    ref: Renderer.Ref,
    within: Schema.Union([Renderer.Ref, Schema.Struct({ closest: Schema.String })]),
    preventScroll: Schema.optional(Schema.Boolean)
  }
}

export const FocusWithin = Command.make(
  "FocusWithin",
  options,
  ({ preventScroll, ref, within }) =>
    Renderer.Refs.use((refs) =>
      Effect.gen(function*() {
        const target = yield* refs.lookup(ref)
        if (Option.isNone(target)) return
        if (isElement(target.value)) {
          const root = "closest" in within
            ? target.value.closest(within.closest)
            : Option.getOrNull(yield* refs.lookup(within))
          if (isElement(root) && !canMoveFocus(root)) return
        }
        yield* Html.Host.useSync((host) => host.focus(target.value as Element, preventScroll ? { preventScroll } : {}))
      })
    )
)
