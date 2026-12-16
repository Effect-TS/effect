import { Config, ConfigProvider, Context, Effect, Schema } from "effect"
import { describe, expect, it } from "tstyche"

describe("Config", () => {
  describe("services", () => {
    class Host extends Context.Service<Host, string>()("Host") {}
    class Port extends Context.Service<Port, number>()("Port") {}
    const host = Config.String("host").pipe(Config.mapEffect(() => Host))
    const port = Config.mapEffect(Config.Int("port"), () => Port)

    it("preserves service-free annotations and explicit generic calls", () => {
      type Options = { host: string }
      const options: Config.Wrap<Options> = { host: Config.String("host") }
      expect(Config.unwrap<Options>(options)).type.toBe<Config.Config<Options>>()
      expect(Config.mapEffect<string, number>(options.host, (value) => Effect.succeed(value.length)))
        .type.toBe<Config.Config<number>>()
      const read = (value: unknown) => Config.isConfig(value) ? value : undefined
      expect<ReturnType<typeof read>>().type.toBe<Config.Config<unknown> | undefined>()
      const make = <T, R>(wrapped: Config.Wrap<T, R>): Config.Config<T, R> => Config.unwrap(wrapped)
      expect(make<Options, Host>({ host })).type.toBe<Config.Config<Options, Host>>()
    })

    it("narrows config unions without losing success or service types", () => {
      const read = Effect.fnUntraced(function*(value: string | Config.Config<string>) {
        if (Config.isConfig(value)) return yield* value
        return value
      })
      expect<ReturnType<typeof read>>().type.toBe<Effect.Effect<string, Config.ConfigError>>()
      const guarded = (value: typeof host | string) => Config.isConfig(value) ? value : host
      expect<ReturnType<typeof guarded>>().type.toBe<Config.Config<string, Host>>()
      const unwrap = (wrapped: Config.Wrap<{ host: string }>) =>
        Config.isConfig(wrapped) ? wrapped : Config.all(wrapped)
      expect<ReturnType<typeof unwrap>>().type.toBe<Config.Config<{ host: string }>>()
      const narrow = (value: any) => Config.isConfig(value) ? value : undefined
      expect<ReturnType<typeof narrow>>().type.toBe<Config.Config<unknown> | undefined>()
      expect(Config.isConfig).type.toBeAssignableTo<(value: unknown) => value is Config.Config<unknown>>()
    })

    it("tracks both parsing and yielding", () => {
      expect(host).type.toBe<Config.Config<string, Host>>()
      expect(host).type.not.toBeAssignableTo<Config.Config<string>>()
      expect<Config.Success<typeof host>>().type.toBe<string>()
      expect<Config.Services<typeof host>>().type.toBe<Host>()
      expect(host.parse(ConfigProvider.fromUnknown({}))).type.toBe<Effect.Effect<string, Config.ConfigError, Host>>()
      const program = Effect.gen(function*() {
        return yield* host
      })
      expect<Effect.Services<typeof program>>().type.toBe<Host>()
    })

    it("unions requirements through branches and collections", () => {
      const both = host.pipe(Config.map((s) => s.trim()), Config.flatMap(() => port), Config.nested("server"))
      expect(both).type.toBe<Config.Config<number, Host | Port>>()
      expect(Config.orElse(host, () => port)).type.toBe<Config.Config<string | number, Host | Port>>()
      expect(Config.all([host, port])).type.toBe<Config.Config<[string, number], Host | Port>>()
      expect(Config.all({ host, port })).type.toBe<Config.Config<{ host: string; port: number }, Host | Port>>()
      expect(Config.all(new Set([host]))).type.toBe<Config.Config<Array<string>, Host>>()
      expect(Config.withDefault(port, 80)).type.toBe<Config.Config<number, Port>>()
      const wrapped: Config.Wrap<{ host: string; port?: number }, Host | Port> = { host, port }
      expect(Config.unwrap(wrapped)).type.toBe<Config.Config<{ host: string; port?: number }, Host | Port>>()
      expect(Config.unwrap({ host, nested: { port } })).type.toBe<
        Config.Config<{ host: string; nested: { port: number } }, Host | Port>
      >()
    })

    it("requires only decoding services", () => {
      const schema = {} as Schema.Codec<string, string, Host, Port>
      expect(Config.schema(schema)).type.toBe<Config.Config<string, Host>>()
      expect(Config.Array(schema)).type.toBe<Config.Config<ReadonlyArray<string>, Host>>()
      const record = Config.Record(Schema.String, schema)
      expect<Config.Services<typeof record>>().type.toBe<Host>()
    })
  })

  it("all checks symbol fields and accepts object type aliases", () => {
    const key = Symbol()
    type Fields = {
      text: Config.Config<string>
      [key]: Config.Config<number>
    }
    const fields: Fields = { text: Config.String("text"), [key]: Config.Number("number") }
    expect(Config.all(fields)).type.toBe<Config.Config<{ text: string; [key]: number }>>()
    type IndexedFields = {
      [key: string]: Config.Config<number>
    }
    const indexed: IndexedFields = { value: fields[key] }
    expect(Config.all(indexed)).type.toBe<Config.Config<{ [key: string]: number }>>()
    expect(Config.all([fields.text, fields[key]])).type.toBe<Config.Config<[string, number]>>()
    expect(Config.all(new Set([fields[key]]))).type.toBe<Config.Config<Array<number>>>()
    expect(Config.all).type.not.toBeCallableWith({ [key]: 42 })
    expect(Config.all).type.not.toBeCallableWith(42)
    expect(Config.all).type.not.toBeCallableWith("value")
    expect(Config.all).type.not.toBeCallableWith({ text: fields.text, [key]: 42 })
  })

  it("literals", () => {
    const c = Config.Literals(["a", "b"])

    expect(c).type.toBe<Config.Config<"a" | "b">>()
    expect<Config.Success<typeof c>>().type.toBe<"a" | "b">()
  })

  it("withDefault", () => {
    const c = Config.schema(Schema.Literals(["a", "b"]))

    const c1 = c.pipe(Config.withDefault("a"))
    expect(c1).type.toBe<Config.Config<"a" | "b">>()

    const c2 = Config.withDefault(c, "a")
    expect(c2).type.toBe<Config.Config<"a" | "b">>()

    const c3 = c.pipe(Config.withDefault("c"))
    expect(c3).type.toBe<Config.Config<"a" | "b" | "c">>()
  })

  it("type level helpers", () => {
    const c = Config.schema(Schema.Literals(["a", "b"]))

    type S = Config.Success<typeof c>
    expect<S>().type.toBe<"a" | "b">()
  })

  it("Record", () => {
    const c = Config.Record(Schema.String, Schema.FiniteFromString)

    expect(c).type.toBe<Config.Config<{ readonly [x: string]: number }>>()

    const withPath = Config.Record(Schema.String, Schema.FiniteFromString, "values", { separator: ";" })
    expect(withPath).type.toBe<Config.Config<{ readonly [x: string]: number }>>()
  })

  it("Array", () => {
    const c = Config.Array(Schema.FiniteFromString)

    expect(c).type.toBe<Config.Config<ReadonlyArray<number>>>()

    const withPath = Config.Array(Schema.FiniteFromString, "values", { separator: ";" })
    expect(withPath).type.toBe<Config.Config<ReadonlyArray<number>>>()
  })

  it("parse", () => {
    const config = Config.String("a")
    const provider = ConfigProvider.fromUnknown({ a: "value" })

    config.parse(provider)
    // @ts-expect-error Expected 1 arguments, but got 2.
    config.parse(provider, ["prefix"])
  })
})
