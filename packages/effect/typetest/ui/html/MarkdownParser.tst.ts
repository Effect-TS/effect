import { Context, type Effect, type Option, Schema, SchemaGetter } from "effect"
import { MarkdownParser } from "effect/ui/html"
import { describe, expect, it } from "tstyche"

class DefaultTitle extends Context.Service<DefaultTitle, { readonly value: Effect.Effect<string> }>()(
  "DefaultTitle"
) {}

const Page = Schema.Struct({
  title: Schema.String,
  order: Schema.NumberFromString,
  published: Schema.DateFromString,
  subtitle: Schema.optionalKey(Schema.String)
})

const BrandedPage = Page.pipe(Schema.brand("BrandedPage"))

const RefinedPage = Page.pipe(
  Schema.refine((value): value is typeof value & { readonly order: 1 } => value.order === 1)
)

const TransformedPage = Page.pipe(
  Schema.decodeTo(
    Schema.Struct({
      heading: Schema.String,
      rank: Schema.Number
    }),
    {
      decode: SchemaGetter.transform((value) => ({
        heading: value.title,
        rank: value.order
      })),
      encode: SchemaGetter.transform((value) => ({
        title: value.heading,
        order: value.rank,
        published: new Date(0)
      }))
    }
  )
)

class PageClass extends Schema.Class<PageClass>("PageClass")({
  title: Schema.String,
  order: Schema.NumberFromString
}) {}

describe("MarkdownParser frontmatter types", () => {
  it("infers the decoded schema type for parseMarkdownWithFrontmatter and parseMarkdownLenient", () => {
    const strict = MarkdownParser.parseMarkdownWithFrontmatter("", { frontmatter: Page })
    expect(strict.frontmatter).type.toBe<Option.Option<Schema.Schema.Type<typeof Page>>>()
    expect(strict.frontmatter).type.not.toBe<Option.Option<Readonly<Record<string, string>>>>()

    const lenient = MarkdownParser.parseMarkdownLenient("", { frontmatter: Page })
    expect(lenient.frontmatter).type.toBe<Option.Option<Schema.Schema.Type<typeof Page>>>()
    expect(lenient.problems).type.toBe<ReadonlyArray<MarkdownParser.Problem>>()
  })

  it("infers the decoded type for schemas derived with brand, refine, decodeTo, and Class", () => {
    const branded = MarkdownParser.parseMarkdownWithFrontmatter("", { frontmatter: BrandedPage })
    expect(branded.frontmatter).type.toBe<Option.Option<Schema.Schema.Type<typeof BrandedPage>>>()

    const refined = MarkdownParser.parseMarkdownWithFrontmatter("", { frontmatter: RefinedPage })
    expect(refined.frontmatter).type.toBe<Option.Option<Schema.Schema.Type<typeof RefinedPage>>>()

    const transformed = MarkdownParser.parseMarkdownWithFrontmatter("", { frontmatter: TransformedPage })
    expect(transformed.frontmatter).type.toBe<Option.Option<Schema.Schema.Type<typeof TransformedPage>>>()

    const fromClass = MarkdownParser.parseMarkdownLenient("", { frontmatter: PageClass })
    expect(fromClass.frontmatter).type.toBe<Option.Option<PageClass>>()
  })

  it("infers Option<never> when no frontmatter schema is provided", () => {
    const noOptions = MarkdownParser.parseMarkdownWithFrontmatter("")
    expect(noOptions.frontmatter).type.toBe<Option.Option<never>>()

    const emptyOptions = MarkdownParser.parseMarkdownWithFrontmatter("", {})
    expect(emptyOptions.frontmatter).type.toBe<Option.Option<never>>()

    const islandsOnly = MarkdownParser.parseMarkdownLenient("", {
      islands: { Note: Schema.Struct({}) }
    })
    expect(islandsOnly.frontmatter).type.toBe<Option.Option<never>>()

    const explicitUndefined = MarkdownParser.parseMarkdownWithFrontmatter("", {
      frontmatter: undefined
    })
    expect(explicitUndefined.frontmatter).type.toBe<Option.Option<never>>()
  })

  it("handles optional and union frontmatter schemas", () => {
    const maybePage = Page as typeof Page | undefined
    const strict = MarkdownParser.parseMarkdownWithFrontmatter("", { frontmatter: maybePage })
    expect(strict.frontmatter).type.toBe<Option.Option<Schema.Schema.Type<typeof Page>>>()

    const optionalProp: { readonly frontmatter?: typeof Page | undefined } = {}
    const lenient = MarkdownParser.parseMarkdownLenient("", optionalProp)
    expect(lenient.frontmatter).type.toBe<Option.Option<Schema.Schema.Type<typeof Page>>>()
  })

  it("keeps unparameterized Options, Parsed, and LenientParsed backwards compatible", () => {
    const options: MarkdownParser.Options = {
      frontmatter: Schema.Struct({ title: Schema.String })
    }
    const strictWithUntypedOptions = MarkdownParser.parseMarkdownWithFrontmatter("", options)
    expect(strictWithUntypedOptions.frontmatter).type.toBe<Option.Option<unknown>>()

    const parsedStringOnly: MarkdownParser.Parsed = MarkdownParser.parseMarkdownWithFrontmatter("", {
      frontmatter: Schema.Struct({ title: Schema.String })
    })
    expect(parsedStringOnly.frontmatter).type.toBe<Option.Option<Readonly<Record<string, string>>>>()

    const parsedNone: MarkdownParser.Parsed = MarkdownParser.parseMarkdownWithFrontmatter("")
    expect(parsedNone.frontmatter).type.toBe<Option.Option<Readonly<Record<string, string>>>>()

    const lenientStringOnly: MarkdownParser.LenientParsed = MarkdownParser.parseMarkdownLenient("", {
      frontmatter: Schema.Struct({ title: Schema.String })
    })
    expect(lenientStringOnly.frontmatter).type.toBe<Option.Option<Readonly<Record<string, string>>>>()
  })

  it("rejects non-struct schemas and schemas requiring decoding services", () => {
    expect(MarkdownParser.parseMarkdownWithFrontmatter).type.not.toBeCallableWith("", {
      frontmatter: Schema.String
    })

    const NeedsService = Schema.Struct({
      title: Schema.String.pipe(
        Schema.withDecodingDefaultKey(DefaultTitle.use((service) => service.value))
      )
    })
    expect(MarkdownParser.parseMarkdownWithFrontmatter).type.not.toBeCallableWith("", {
      frontmatter: NeedsService
    })
  })
})
