import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import { Field } from "effect/ui/kit"
import { collectGarbage } from "../utils/gc.ts"

const render = Effect.fnUntraced(function*(withView: boolean, staticHtml: boolean) {
  // Use a fresh component definition so a retained instance keeps this render's target alive.
  const Page = Html.component({ name: "Page", model: Schema.Null, message: Schema.Never }).make({
    init: () => null,
    update: () => {},
    view: (h) =>
      h.main(
        withView
          ? Field(h, {
            props: {},
            view: (field) =>
              field.root(h.div).children(
                field.label(h.label).children("Notes"),
                field.control(h.input)
              )
          })
          : h.p("Notes")
      )
  })
  const result = yield* HtmlServer.renderToHtml(Page, {}, { budget: 0, static: staticHtml })
  assert.include(result.html, "Notes")
  return new WeakRef(Page)
})

describe("HtmlServer render lifetime", () => {
  for (const staticHtml of [false, true]) {
    // collectGarbage uses Node's V8 flags, unavailable on Bun and Deno.
    it.effect.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
      `releases components after a zero-budget render with static=${staticHtml}`,
      () =>
        Effect.gen(function*() {
          const control = yield* render(false, staticHtml)
          const withView = yield* render(true, staticHtml)
          yield* collectGarbage
          assert.isUndefined(control.deref())
          assert.isUndefined(withView.deref())
        })
    )
  }
})
