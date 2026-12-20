import { Context, Effect, type Option, type Result, Schema } from "effect"
import { type Component, View } from "effect/ui"
import { Html, Markdown, MarkdownParser } from "effect/ui/html"
import { describe, expect, it } from "tstyche"

class Clock extends Context.Service<Clock, { readonly now: Effect.Effect<number> }>()(
  "Clock"
) {}
class Tracker extends Context.Service<Tracker, { readonly seen: Effect.Effect<void> }>()(
  "Tracker"
) {}

declare const clockChild: View.Child<never, Clock>
declare const clockContent: View.Content<never, Clock>
declare const outlet: View.Outlet
declare const trackerChild: View.Child<never, Tracker>
declare const document: Markdown.Document
declare const h: Html.H<never>

const definitions = {
  Clock: Schema.Struct({ zone: Schema.String }),
  Note: Schema.Struct({})
}

type IslandsRequirements<I> = I extends Markdown.Islands<any, infer R> ? R
  : never

describe("Markdown.islandsFor", () => {
  it("decodes each view's attributes through its schema", () => {
    Markdown.islandsFor(definitions, {
      Clock: (_h, attributes) => {
        expect(attributes).type.toBe<{ readonly zone: string }>()
        return clockChild
      },
      Note: (h) => h.hr
    })
  })

  it("collects the services the island views need", () => {
    const islands = Markdown.islandsFor(definitions, {
      Clock: (_h, { zone }) => zone === "UTC" ? clockChild : trackerChild,
      Note: (h, _attributes, content) => h.aside.children(content)
    })

    expect<IslandsRequirements<typeof islands>>().type.toBe<Clock | Tracker>()
  })

  it("needs no services when no view does", () => {
    const islands = Markdown.islandsFor(definitions, {
      Clock: (h, { zone }) => h.span.children(zone),
      Note: (h) => h.hr
    })

    expect<IslandsRequirements<typeof islands>>().type.toBe<never>()
  })

  it("infers no requirements when island views can return text or outlet nodes", () => {
    const islands = Markdown.islandsFor(definitions, {
      Clock: (h, { zone }) => zone === "" ? View.text("none") : h.span.children(zone),
      Note: () => outlet
    })
    const rendered = Markdown.view(h, document, { islands })

    expect<IslandsRequirements<typeof islands>>().type.toBe<never>()
    expect<View.Requirements<typeof rendered>>().type.toBe<never>()
  })

  it("preserves service requirements when island views return View.Content or unions with text", () => {
    const fromContent = Markdown.islandsFor(definitions, {
      Clock: () => clockContent,
      Note: () => View.text("none")
    })
    const fromUnion = Markdown.islandsFor(definitions, {
      Clock: (_h, { zone }) => zone === "" ? View.text("none") : clockChild,
      Note: (h) => h.hr
    })
    const rendered = Markdown.view(h, document, { islands: fromContent })

    expect<IslandsRequirements<typeof fromContent>>().type.toBe<Clock>()
    expect<IslandsRequirements<typeof fromUnion>>().type.toBe<Clock>()
    expect<View.Requirements<typeof rendered>>().type.toBe<Clock>()
  })

  it("requires a view for every definition", () => {
    expect(Markdown.islandsFor).type.not.toBeCallableWith(definitions, {
      Note: (h: Html.H<never>) => h.hr
    })
  })

  it("passes the services on to the component that renders the document", () => {
    const Post = Html.component({
      name: "Post",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        Markdown.view(h, document, {
          islands: Markdown.islandsFor(definitions, {
            Clock: () => clockChild,
            Note: (h) => h.hr
          })
        })
    })

    expect<Component.Requirements<typeof Post>>().type.toBe<Clock>()
  })

  it("combines block and inline islands that need different services", () => {
    const Post = Html.component({
      name: "Post",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        Markdown.view(h, document, {
          islands: Markdown.islandsFor(definitions, {
            Clock: () => clockChild,
            Note: (h, _attributes, content) => h.aside.children(content)
          }),
          inlineIslands: Markdown.islandsFor({ Seen: Schema.Struct({}) }, {
            Seen: () => trackerChild
          })
        })
    })

    expect<Component.Requirements<typeof Post>>().type.toBe<Clock | Tracker>()
  })

  it("lets inline islands need the services named in explicit type arguments", () => {
    expect(Markdown.view<never, Clock>).type.toBeCallableWith(h, document, {
      inlineIslands: Markdown.islandsFor({ Seen: Schema.Struct({}) }, { Seen: () => clockChild })
    })
  })
})

describe("MarkdownParser types", () => {
  const Page = Schema.Struct({
    title: Schema.String,
    order: Schema.NumberFromString.pipe(Schema.withDecodingDefaultKey(Effect.succeed("0"))),
    subtitle: Schema.optionalKey(Schema.String)
  })

  it("infers strict Result and decoded frontmatter types, defaults to Option<never>, and rejects invalid schemas", () => {
    type Strict<A> = Result.Result<MarkdownParser.Parsed<A>, MarkdownParser.ParseError>
    const maybePage = Page as typeof Page | undefined
    const options: MarkdownParser.Options = { frontmatter: Page }
    const lenient: MarkdownParser.LenientParsed = MarkdownParser.parseMarkdownLenient("", { frontmatter: Page })

    expect(MarkdownParser.parseMarkdown("", options))
      .type.toBe<Result.Result<Markdown.Document, MarkdownParser.ParseError>>()
    expect(MarkdownParser.parseMarkdownWithFrontmatter("", { frontmatter: Page }))
      .type.toBe<Strict<Schema.Schema.Type<typeof Page>>>()
    expect(MarkdownParser.parseMarkdownLenient("", { frontmatter: Page }).frontmatter)
      .type.toBe<Option.Option<Schema.Schema.Type<typeof Page>>>()
    expect(MarkdownParser.parseMarkdownWithFrontmatter("", { frontmatter: maybePage }))
      .type.toBe<Strict<Schema.Schema.Type<typeof Page>>>()
    expect(MarkdownParser.parseMarkdownWithFrontmatter("")).type.toBe<Strict<never>>()
    expect(MarkdownParser.parseMarkdownLenient("", {}).frontmatter).type.toBe<Option.Option<never>>()
    expect(MarkdownParser.parseMarkdownWithFrontmatter("", options)).type.toBeAssignableTo<Strict<unknown>>()
    expect(lenient.frontmatter).type.toBe<Option.Option<unknown>>()

    expect(MarkdownParser.parseMarkdownWithFrontmatter).type.not.toBeCallableWith("", {
      frontmatter: Schema.Record(Schema.String, Schema.String)
    })
    expect(MarkdownParser.parseMarkdownWithFrontmatter).type.not.toBeCallableWith("", {
      frontmatter: Schema.Struct({
        title: Schema.String.pipe(
          Schema.withDecodingDefaultKey(Clock.use((clock) => Effect.map(clock.now, String)))
        )
      })
    })
  })
})
