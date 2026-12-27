import * as Effect from "../../../Effect.ts"
import * as Option from "../../../Option.ts"
import * as Schema from "../../../Schema.ts"
import * as Command from "../../Command.ts"
import * as Html from "../../html/Html.ts"
import type * as HtmlCommand from "../../html/HtmlCommand.ts"
import { onCommit } from "../../internal/services.ts"
import * as Renderer from "../../Renderer.ts"
import { focusStaysWithin, isElement, showsIn } from "./dom.ts"

const FocusOptionsSchema = Schema.Struct({
  preventScroll: Schema.optional(Schema.Boolean)
})

const onCommitOptions = <const In extends Command.ArgsInput>(
  args: In
): { readonly args: In } => ({ args, [onCommit]: true }) as { readonly args: In }

export const FocusWithin: Command.Factory<
  {
    readonly ref: Renderer.Ref<any>
    readonly within: Renderer.Ref<any>
    readonly options?: Html.FocusOptions | undefined
  },
  HtmlCommand.Found
> = Command.make(
  "Kit.focusWithin",
  onCommitOptions({
    ref: Renderer.Ref,
    within: Renderer.Ref,
    options: Schema.optional(FocusOptionsSchema)
  }),
  ({ options, ref, within }) =>
    Renderer.Refs.use((refs) =>
      Effect.gen(function*() {
        const target = yield* refs.lookup(ref)
        if (Option.isNone(target)) return { found: false }
        const element = target.value as globalThis.Element
        const container = yield* refs.lookup(within)
        if (
          Option.isSome(container) && isElement(container.value) &&
          !focusStaysWithin(
            element,
            (focused) => showsIn(container.value as Element, focused)
          )
        ) {
          return { found: true }
        }
        yield* Html.Host.useSync((host) => host.focus(element, options ?? {}))
        return { found: true }
      })
    )
)
