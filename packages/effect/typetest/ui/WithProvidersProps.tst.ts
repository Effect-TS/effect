import { Schema } from "effect"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { describe, expect, it } from "tstyche"

const Session = Component.define({
  name: "Session",
  props: Schema.Struct({ user: Schema.String, tenant: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  shares: ({ props }) => props.user
}).make({ init: () => null, update: ($) => $.model })

const Flag = Component.define({
  name: "Flag",
  model: Schema.Boolean,
  message: Schema.Never,
  shares: ({ model }) => model
}).make({ init: () => true, update: ($) => $.model })

const Shell = Html.component({
  name: "Shell",
  props: Schema.Struct({ user: Schema.String }),
  model: Schema.String,
  message: Schema.Never,
  reads: { session: Session, flag: Flag }
}).make({
  init: () => "acme",
  update: ($) => $.model,
  view: (h) => h.div(h.reads.session)
})

describe("Component.withProviders props", () => {
  // SPIKE: open item. Unannotated `(props, model)` isn't inferred here yet: the list check stops `Es` from being
  // inferred when an entry holds a context-sensitive function. Annotated parameters work in both forms.
  it("the data-first form takes annotated parameters, and discharges the provider", () => {
    const App = Component.withProviders(Shell, [
      Flag,
      [Session, (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })]
    ])
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect<Component.Props<typeof App>>().type.toBe<{ readonly user: string }>()
  })

  it("the curried form takes annotated parameters", () => {
    const App = Shell.pipe(Component.withProviders([
      Flag,
      [Session, (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })]
    ]))
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
  })

  it("rejects wrong or missing props", () => {
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, [
      [Session, (props: { readonly user: string }) => ({ user: props.user })]
    ])
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, [Session])
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, [
      [Session, (props: { readonly nope: number }) => ({ user: String(props.nope), tenant: "" })]
    ])
  })

  it("rejects the same provider listed twice", () => {
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, [
      Flag,
      [Flag, () => ({})]
    ])
  })
})
