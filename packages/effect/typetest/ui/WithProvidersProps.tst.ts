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

const Plain = Component.define({ name: "Plain", model: Schema.Null, message: Schema.Never })
  .make({ init: () => null, update: ($) => $.model, parts: () => ({}) })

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
  it("the data-first form infers the parameters, and discharges the provider", () => {
    const App = Component.withProviders(Shell, [Flag, [
      Session,
      (props, model) => ({ user: props.user, tenant: model })
    ]])
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect<Component.Props<typeof App>>().type.toBe<{ readonly user: string }>()
    const Only = Component.withProviders(Shell, [[Session, (props, model) => ({ user: props.user, tenant: model })]])
    expect<Component.Requirements<typeof Only>>().type.toBe<Component.Shared<"Flag">>()
  })

  it("the data-first form takes annotated parameters", () => {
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

  it("rejects a curried props function whose parameters don't take the component's", () => {
    const hosting = Component.withProviders([
      [Session, (props: { readonly nope: string }, model: string) => ({ user: props.nope, tenant: model })]
    ])
    expect(hosting).type.not.toBeCallableWith(Shell)
  })

  it("rejects a non-owner in a list with props", () => {
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, [
      Plain,
      [Session, (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })]
    ])
  })

  it("rejects a union of lists when either holds a provider with required props", () => {
    const providers = Math.random() > 0.5 ? [Flag] as const : [Session] as const
    expect(Component.withProviders).type.not.toBeCallableWith(providers)
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, providers)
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

  it("a props function for a union entry gives props every member takes", () => {
    const ById = Component.define({
      name: "ById",
      props: Schema.Struct({ id: Schema.String }),
      model: Schema.Null,
      message: Schema.Never,
      shares: ({ props }) => props.id
    }).make({ init: () => null, update: ($) => $.model })
    const ByAmount = Component.define({
      name: "ByAmount",
      props: Schema.Struct({ amount: Schema.Number }),
      model: Schema.Null,
      message: Schema.Never,
      shares: ({ props }) => props.amount
    }).make({ init: () => null, update: ($) => $.model })
    const flag = Math.random() > 0.5
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, [
      [flag ? ById : ByAmount, () => ({ id: "a" })]
    ])
    expect(Component.withProviders).type.toBeCallableWith(Shell, [
      flag ? [ById, () => ({ id: "a" })] as const : [ByAmount, () => ({ amount: 1 })] as const
    ])
  })

  it("rejects the same provider listed twice", () => {
    expect(Component.withProviders).type.not.toBeCallableWith(Shell, [
      Flag,
      [Flag, () => ({})]
    ])
  })
})
