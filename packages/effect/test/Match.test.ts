import { describe, it } from "@effect/vitest"
import { Filter, Match, Option, pipe } from "effect"
import { Assert } from "effect/testing"
import { withIgnoredProperties } from "./utils/structFields.ts"

describe("Match", () => {
  it("fn keeps the selector arguments", () => {
    type Todo = { readonly completed: boolean }
    type Todos = Array<Todo>
    type Filter = "All" | "Active" | "Completed"

    const filterTodos = Match.fn((_todos: Todos, filter: Filter) => filter).pipe(
      Match.withReturnType<Todos>(),
      Match.when("All", (_filter, todos) => todos),
      Match.when("Active", (_filter, todos) => todos.filter((todo) => !todo.completed)),
      Match.when("Completed", (_filter, todos) => todos.filter((todo) => todo.completed)),
      Match.exhaustive
    )
    const todos: Todos = [{ completed: false }, { completed: true }]

    Assert.strictEquals(filterTodos(todos, "All"), todos)
    Assert.strictEquals(filterTodos(todos, "Active").length, 1)
    Assert.strictEquals(filterTodos(todos, "Active")[0], todos[0])
    Assert.strictEquals(filterTodos(todos, "Completed").length, 1)
    Assert.strictEquals(filterTodos(todos, "Completed")[0], todos[1])
  })

  it("fn can match a projected value", () => {
    type Todo = { readonly status: "Active" | "Completed"; readonly title: string }
    const formatTodo = Match.fn((todo: Todo) => todo.status).pipe(
      Match.when("Active", (_status, todo) => `Active: ${todo.title}`),
      Match.when("Completed", (_status, todo) => `Completed: ${todo.title}`),
      Match.exhaustive
    )

    Assert.strictEquals(formatTodo({ status: "Active", title: "Write tests" }), "Active: Write tests")
  })

  it("fn passes its arguments to record handlers", () => {
    const describe = Match.fn((_prefix: string, event: { readonly _tag: "Opened" } | { readonly _tag: "Closed" }) =>
      event
    ).pipe(
      Match.tagsExhaustive({
        Opened: (_event, prefix) => `${prefix} opened`,
        Closed: (_event, prefix) => `${prefix} closed`
      })
    )
    Assert.strictEquals(describe("door", { _tag: "Closed" }), "door closed")

    const label = Match.fn((_suffix: string, value: "a" | "b") => value).pipe(
      Match.literalsExhaustive({ a: (value, suffix) => value + suffix, b: (value, suffix) => value + suffix })
    )
    Assert.strictEquals(label("!", "b"), "b!")
  })

  it("type passes handlers the input alone", () => {
    const argCount = (...args: Array<unknown>) => args.length

    const single = Match.type<string | number>().pipe(
      Match.when(Match.string, parseInt),
      Match.orElse(argCount)
    )
    Assert.strictEquals(single("8"), 8)
    Assert.strictEquals(single(1), 1)

    const multi = Match.type<string | number>().pipe(
      Match.when(Match.string, argCount),
      Match.when(Match.number, argCount),
      Match.exhaustive
    )
    Assert.strictEquals(multi(1), 1)

    const tags = Match.typeTags<{ readonly _tag: "A" }>()({ A: argCount })
    Assert.strictEquals(tags({ _tag: "A" }), 1)
  })

  it("tag matches an exact _tag and falls through for null", () => {
    const match = pipe(
      Match.type<{ _tag: "A" } | null>(),
      Match.tag("A", () => "hit"),
      Match.orElse(() => "miss")
    )

    Assert.strictEquals(match({ _tag: "A" }), "hit")
    Assert.strictEquals(match(null), "miss")
  })

  it("tagStartsWith matches a _tag prefix and falls through otherwise", () => {
    const match = pipe(
      Match.type<{ _tag: "A.one" } | null>(),
      Match.tagStartsWith("A", () => "hit"),
      Match.orElse(() => "miss")
    )

    Assert.strictEquals(match({ _tag: "A.one" }), "hit")
    Assert.strictEquals(match(null), "miss")
  })

  it("literalsExhaustive dispatches string and numeric literals to their handlers", () => {
    const match = pipe(
      Match.type<"draft" | 404>(),
      Match.literalsExhaustive({
        draft: (value) => `string:${value}`,
        404: (value) => `number:${value}`
      })
    )

    Assert.strictEquals(match("draft"), "string:draft")
    Assert.strictEquals(match(404), "number:404")
  })

  it("literals only uses own handler keys and falls through otherwise", () => {
    const match = pipe(
      Match.type<"draft" | "review" | "toString" | null>(),
      Match.literals({ draft: () => "draft", review: () => "review" }),
      Match.orElse(() => "miss")
    )

    Assert.strictEquals(match("review"), "review")
    Assert.strictEquals(match("toString"), "miss")
    Assert.strictEquals(match(null), "miss")
  })

  it("tags and discriminators skip undefined handlers", () => {
    const tags = pipe(
      Match.type<{ readonly _tag: "A" } | { readonly _tag: "B" }>(),
      Match.tags({ A: undefined, B: () => "B" }),
      Match.orElse(() => "miss")
    )
    const discriminators = pipe(
      Match.type<{ readonly kind: "A" } | { readonly kind: "B" }>(),
      Match.discriminators("kind")({ A: undefined, B: () => "B" }),
      Match.orElse(() => "miss")
    )

    Assert.strictEquals(tags({ _tag: "B" }), "B")
    Assert.strictEquals(tags({ _tag: "A" }), "miss")
    Assert.strictEquals(discriminators({ kind: "B" }), "B")
    Assert.strictEquals(discriminators({ kind: "A" }), "miss")
  })

  it("discovers enumerable own pattern fields and reads non-enumerable input fields", () => {
    const key = Symbol("key")
    const match = pipe(
      Match.type<unknown>(),
      Match.when(withIgnoredProperties({ a: 1, [key]: "expected" }), () => "hit"),
      Match.orElse(() => "miss")
    )
    const input = Object.defineProperties({ a: 1, [key]: "expected" }, {
      a: { enumerable: false },
      [key]: { enumerable: false }
    })

    Assert.strictEquals(match(input), "hit")
    Assert.strictEquals(match({ a: 1, [key]: "other" }), "miss")
    Assert.strictEquals(match({ a: 2, [key]: "expected" }), "miss")
    Assert.strictEquals(match({}), "miss")
  })

  it("array patterns match prefixes and reject shorter arrays", () => {
    const match = Match.type<ReadonlyArray<number>>().pipe(
      Match.when([Match.any, Match.any], () => "hit"),
      Match.orElse(() => "miss")
    )

    Assert.strictEquals(match([1]), "miss")
    Assert.strictEquals(match([1, 2]), "hit")
    Assert.strictEquals(match([1, 2, 3]), "hit")
  })

  it("whenFilter passes the extracted value and otherwise falls through with the original input", () => {
    let calls = 0
    const queryToDomainLabel = Filter.fromPredicateOption((query: string) => {
      calls++
      const label = query.trim().toLowerCase()
      return label.length > 0 ? Option.some(label) : Option.none()
    })
    const describeQuery = (query: string) =>
      Match.value(query).pipe(
        Match.when("", () => "empty"),
        Match.whenFilter(queryToDomainLabel, (label) => `search:${label}`),
        Match.orElse((query) => `invalid:[${query}]`)
      )

    Assert.strictEquals(describeQuery("  ACME  "), "search:acme")
    Assert.strictEquals(calls, 1)
    Assert.strictEquals(describeQuery(""), "empty")
    Assert.strictEquals(calls, 1)
    Assert.strictEquals(describeQuery("   "), "invalid:[   ]")
    Assert.strictEquals(calls, 2)

    const describeType = Match.type<string>().pipe(
      Match.whenFilter(queryToDomainLabel, (label) => `search:${label}`),
      Match.orElse((query) => `invalid:[${query}]`)
    )

    Assert.strictEquals(describeType("  ACME  "), "search:acme")
    Assert.strictEquals(describeType("   "), "invalid:[   ]")
    Assert.strictEquals(calls, 4)
  })

  it("whenFilter cases keep the guard and evaluate contract of Case", () => {
    let calls = 0
    let fail = false
    const matcher = Match.type<string>().pipe(
      Match.whenFilter(
        Filter.fromPredicateOption((s: string) => {
          calls++
          if (fail) throw new Error("boom")
          return s === "" ? Option.none() : Option.some(s.length)
        }),
        (n) => n * 10
      )
    )
    Assert.isTrue(matcher._tag === "TypeMatcher")
    const [_case] = matcher.cases

    Assert.isTrue(_case.guard("abc"))
    Assert.strictEquals(_case.evaluate("abc"), 30)
    Assert.isFalse(_case.guard(""))

    // a throwing guard must not leave an earlier extraction behind
    Assert.isTrue(_case.guard("abc"))
    fail = true
    Assert.throws(() => _case.guard("abc"))
    fail = false
    Assert.strictEquals(_case.evaluate("abc"), 30)
    Assert.strictEquals(calls, 5)
  })
})
