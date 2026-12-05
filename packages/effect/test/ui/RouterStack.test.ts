import { it as effectIt } from "@effect/vitest"
import { Array as Arr, Effect, Schema } from "effect"
import { Component, Head, Route, Router, RouterStack } from "effect/ui"
import { Html, HtmlHead, HtmlServer } from "effect/ui/html"
import { TestHost } from "effect/ui/testing"
import { assert, describe, it } from "vitest"

const AppRoute = Route.union({
  Home: Route.make("/"),
  Person: Route.make("/people/:id", { params: { id: Schema.Number } })
})

describe("RouterStack.follow", () => {
  it("keeps the top entry's id for a route on the same page, and never reuses an id", () => {
    const person = (id: number) => AppRoute.Person({ params: { id } })
    const ids = (stack: RouterStack.Stack<typeof AppRoute.Type>) => stack.map((entry) => entry.id)
    let stack: RouterStack.Stack<typeof AppRoute.Type> = [
      { id: 0, route: AppRoute.Home() },
      { id: 1, route: person(1) }
    ]
    stack = RouterStack.follow(AppRoute, stack, {
      index: 1,
      id: 2,
      route: person(2)
    })
    assert.deepStrictEqual(ids(stack), [0, 2])
    stack = RouterStack.follow(AppRoute, stack, {
      index: 1,
      id: 3,
      route: person(2)
    })
    assert.deepStrictEqual(ids(stack), [0, 2])
    // A new entry's id is never one the stack holds.
    stack = RouterStack.follow(AppRoute, stack, {
      index: 2,
      id: 2,
      route: person(2)
    })
    assert.deepStrictEqual(ids(stack), [0, 2, 3])
  })

  it("matches entries by history index rather than stack position", () => {
    const person = (id: number) => AppRoute.Person({ params: { id } })
    let stack: RouterStack.Stack<typeof AppRoute.Type> = [
      { id: 0, route: person(3), index: 3 }
    ]
    // Back from index 3 to index 2 drops the index-3 entry.
    stack = RouterStack.follow(AppRoute, stack, { index: 2, id: 1, route: person(2) })
    assert.deepStrictEqual(stack, [{ id: 1, route: person(2), index: 2 }])

    // Replace at index 2 replaces the top entry with a new id.
    stack = RouterStack.follow(AppRoute, stack, { index: 2, id: 2, route: AppRoute.Home() })
    assert.deepStrictEqual(stack, [{ id: 2, route: AppRoute.Home(), index: 2 }])

    // Same-page navigation at index 2 keeps the entry's id.
    stack = RouterStack.follow(AppRoute, stack, { index: 2, id: 3, route: AppRoute.Home() })
    assert.deepStrictEqual(stack, [{ id: 2, route: AppRoute.Home(), index: 2 }])

    // Push to index 3 keeps index 2 covered, then Back to index 2 keeps its id.
    stack = RouterStack.follow(AppRoute, stack, { index: 3, id: 4, route: person(4) })
    assert.deepStrictEqual(stack, [
      { id: 2, route: AppRoute.Home(), index: 2 },
      { id: 4, route: person(4), index: 3 }
    ])
    stack = RouterStack.follow(AppRoute, stack, { index: 2, id: 5, route: AppRoute.Home() })
    assert.deepStrictEqual(stack, [{ id: 2, route: AppRoute.Home(), index: 2 }])

    // Explicit index 0 does not fall back to array position.
    stack = RouterStack.follow(AppRoute, stack, { index: 0, id: 6, route: AppRoute.Home() })
    assert.deepStrictEqual(stack, [{ id: 6, route: AppRoute.Home(), index: 0 }])
    stack = RouterStack.follow(AppRoute, stack, { index: 0, id: 7, route: AppRoute.Home() })
    assert.deepStrictEqual(stack, [{ id: 6, route: AppRoute.Home(), index: 0 }])
  })
})

describe("RouterStack.layer", () => {
  it("starts each build at `url`, on a history of its own", async () => {
    const layer = RouterStack.layer({
      routes: AppRoute,
      url: AppRoute.Person.href({ params: { id: 2 } })
    })
    const visit = Effect.gen(function*() {
      const router = yield* Router.Router
      const start = router.location().route
      yield* router.push(AppRoute.Person({ params: { id: 1 } }))
      return start
    }).pipe(Effect.provide(layer), Effect.scoped)
    const start = AppRoute.Person({ params: { id: 2 } })
    assert.deepStrictEqual(await Effect.runPromise(visit), start)
    assert.deepStrictEqual(await Effect.runPromise(visit), start)
  })
})

type Stack = RouterStack.Stack<typeof AppRoute.Type>

const stackOf = (ids: Arr.NonEmptyReadonlyArray<number>): Stack =>
  Arr.map(ids, (id, index) => ({
    id: index,
    route: id === 0 ? AppRoute.Home() : AppRoute.Person({ params: { id } })
  }))

const titleOf = (route: typeof AppRoute.Type) => route._tag === "Home" ? "Home" : `Person ${route.params.id}`

describe("RouterStack.Screens", () => {
  effectIt.effect(
    "draws every entry, keeps a covered one's Model, and takes the head from the top one",
    () =>
      Effect.gen(function*() {
        let inits = 0
        const Page = Component.define({
          name: "Page",
          props: Schema.Struct({ title: Schema.String }),
          model: Schema.Null,
          message: Schema.Never
        }).make({
          init: () => {
            inits++
            return null
          },
          update: ($) => $.model,
          head: ({ props }) => [Head.title(props.title)],
          view: (h) => h.text(h.props.title)
        })
        const App = Component.define({
          name: "App",
          model: Schema.NonEmptyArray(Schema.Number),
          message: Schema.NonEmptyArray(Schema.Number)
        }).make({
          init: () => [0],
          update: (_, ids) => ids,
          view: (h, ids) =>
            h.el(
              "main",
              RouterStack.Screens(h, {
                entries: stackOf(ids),
                screen: (s, { route }, covered) =>
                  s.el("section").attr("hidden", covered ? "" : undefined).children(
                    Page(s, { key: "page", props: { title: titleOf(route) } })
                  )
              })
            )
        })
        const root = yield* TestHost.mount(App, {})
        yield* TestHost.settle
        assert.strictEqual(root.head().title, "Home")
        root.send([0, 1])
        yield* TestHost.settle
        assert.strictEqual(root.text(), "HomePerson 1")
        assert.strictEqual(root.head().title, "Person 1")
        root.send([0])
        yield* TestHost.settle
        assert.strictEqual(root.text(), "Home")
        assert.strictEqual(root.head().title, "Home")
        assert.strictEqual(inits, 2)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  )

  it("leaves a covered screen's HTML head entries out", async () => {
    const Page = Html.component({
      name: "Page",
      props: Schema.Struct({ title: Schema.String }),
      model: Schema.Null,
      message: Schema.Never
    }).make({
      init: () => null,
      update: ($) => $.model,
      head: ({ props }) => [
        Head.title(props.title),
        HtmlHead.meta({ name: "description", content: props.title }),
        HtmlHead.bodyClass(props.title === "Home" ? "home" : "person")
      ],
      view: (h) => h.p(h.props.title)
    })
    const App = Html.component({
      name: "App",
      model: Schema.Null,
      message: Schema.Never
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        h.main(RouterStack.Screens(h, {
          entries: stackOf([0, 1]),
          screen: (s, { route }, covered) =>
            s.el("section").attr("hidden", covered ? "" : undefined).children(
              Page(s, { key: "page", props: { title: titleOf(route) } })
            )
        }))
    })
    const rendered = await Effect.runPromise(HtmlServer.renderToHtml(App, {}))
    assert.include(rendered.head, "<title data-eui>Person 1</title>")
    assert.include(rendered.head, "content=\"Person 1\"")
    assert.notInclude(rendered.head, "Home")
    assert.include(rendered.html, "Home")
  })
})

describe("RouterStack.props and follow mid-history", () => {
  const show = (route: typeof AppRoute.Type) => route._tag === "Home" ? "Home" : `P${route.params.id}`
  const state = (index: number) => ({ "effect/ui": { index } })
  const StackApp = Component.define({
    name: "StackApp",
    props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
    model: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
    message: Schema.Struct({ navigation: RouterStack.Navigation(AppRoute) })
  }).make({
    init: ($) => ({ stack: $.props.stack }),
    update: ($, { navigation }) => ({
      stack: RouterStack.follow(AppRoute, $.model.stack, navigation)
    }),
    subscriptions: ({ model }) => [
      RouterStack.subscription(AppRoute, model.stack, (navigation) => ({ navigation }))
    ],
    view: (h, model) =>
      h.el(
        "main",
        RouterStack.Screens(h, {
          entries: model.stack,
          screen: (s, { route }, covered) => s.el("section").children(`[${show(route)}${covered ? " covered" : ""}]`)
        })
      )
  })

  effectIt.effect(
    "pops and replaces from the Router's starting index after mounting mid-history",
    () =>
      Effect.gen(function*() {
        const history = Router.memoryHistory("/")
        history.replace("/", state(0))
        history.push("/people/1", state(1))
        history.push("/people/2", state(2))
        history.push("/people/3", state(3))

        yield* Effect.gen(function*() {
          const router = yield* Router.Router
          const root = yield* TestHost.mount(StackApp, RouterStack.props(AppRoute))
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 3)
          assert.strictEqual(root.text(), "[P3]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [3])

          // Back from index 3 to index 2 pops /people/3 instead of keeping it covered.
          yield* router.back
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 2)
          assert.strictEqual(root.text(), "[P2]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [2])

          // Replace at index 2 replaces the top entry instead of pushing a new one.
          yield* router.replace(AppRoute.Home())
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 2)
          assert.strictEqual(root.text(), "[Home]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [2])
          const homeId = root.model()!.stack[0]!.id

          // Push to index 3 keeps Home covered; Back to index 2 restores Home with the same id.
          yield* router.push(AppRoute.Person({ params: { id: 4 } }))
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 3)
          assert.strictEqual(root.text(), "[Home covered][P4]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [2, 3])

          yield* router.back
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 2)
          assert.strictEqual(root.text(), "[Home]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [2])
          assert.strictEqual(root.model()!.stack[0]!.id, homeId)

          // Back past the mount point to index 1 pops Home; Forward mounts Home fresh over P1.
          yield* router.back
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 1)
          assert.strictEqual(root.text(), "[P1]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [1])

          yield* router.forward
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 2)
          assert.strictEqual(root.text(), "[P1 covered][Home]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [1, 2])
        }).pipe(
          Effect.provide(Router.memory({ routes: AppRoute, history })),
          Effect.scoped
        )
      }).pipe(Effect.provide(TestHost.layer()))
  )

  effectIt.effect(
    "keeps the mounted screen on a same-page patchSearch after mounting mid-history",
    () =>
      Effect.gen(function*() {
        const SearchRoute = Route.union({
          Home: Route.make("/"),
          Person: Route.make("/people/:id", {
            params: { id: Schema.Number },
            search: { tab: Schema.optional(Schema.String) }
          })
        })
        let inits = 0
        const PersonScreen = Component.define({
          name: "PersonScreen",
          props: Schema.Struct({ tab: Schema.optional(Schema.String) }),
          model: Schema.Null,
          message: Schema.Never
        }).make({
          init: () => {
            inits++
            return null
          },
          update: ($) => $.model,
          view: (h) => h.text(h.props.tab ?? "none")
        })
        const App = Component.define({
          name: "App",
          props: Schema.Struct({ stack: RouterStack.Stack(SearchRoute) }),
          model: Schema.Struct({ stack: RouterStack.Stack(SearchRoute) }),
          message: Schema.Struct({ navigation: RouterStack.Navigation(SearchRoute) })
        }).make({
          init: ($) => ({ stack: $.props.stack }),
          update: ($, { navigation }) => ({
            stack: RouterStack.follow(SearchRoute, $.model.stack, navigation)
          }),
          subscriptions: ({ model }) => [
            RouterStack.subscription(SearchRoute, model.stack, (navigation) => ({ navigation }))
          ],
          view: (h, model) =>
            h.el(
              "main",
              RouterStack.Screens(h, {
                entries: model.stack,
                screen: (s, { route }) =>
                  SearchRoute.match(route, {
                    Home: () => s.el("section", "home"),
                    Person: ({ search }) => PersonScreen(s, { key: "person", props: { tab: search.tab } })
                  })
              })
            )
        })

        const history = Router.memoryHistory("/")
        history.replace("/", state(0))
        history.push("/people/1", state(1))
        history.push("/people/2", state(2))

        yield* Effect.gen(function*() {
          const router = yield* Router.Router
          const root = yield* TestHost.mount(App, RouterStack.props(SearchRoute))
          yield* TestHost.settle
          assert.strictEqual(root.text(), "none")
          assert.strictEqual(inits, 1)
          const initialId = root.model()!.stack[0]!.id

          yield* router.patchSearch(root.model()!.stack[0]!.route, { tab: "bio" })
          yield* TestHost.settle
          assert.strictEqual(root.model()!.stack.length, 1)
          assert.strictEqual(root.model()!.stack[0]!.id, initialId)
          assert.strictEqual(root.model()!.stack[0]!.index, 2)
          assert.strictEqual(root.text(), "bio")
          assert.strictEqual(inits, 1)
        }).pipe(
          Effect.provide(Router.memory({ routes: SearchRoute, history })),
          Effect.scoped
        )
      }).pipe(Effect.provide(TestHost.layer()))
  )

  effectIt.effect(
    "handles jumping forward across entries and going back",
    () =>
      Effect.gen(function*() {
        const history = Router.memoryHistory("/")
        history.replace("/", state(0))
        history.push("/people/1", state(1))
        history.push("/people/2", state(2))
        history.push("/people/3", state(3))
        history.go(-3)

        yield* Effect.gen(function*() {
          const router = yield* Router.Router
          const root = yield* TestHost.mount(StackApp, RouterStack.props(AppRoute))
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 0)
          assert.strictEqual(root.text(), "[Home]")
          const homeId = root.model()!.stack[0]!.id

          // Jump straight from index 0 to index 3, skipping entries 1 and 2.
          history.go(3)
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 3)
          assert.strictEqual(root.text(), "[Home covered][P3]")
          assert.deepStrictEqual(root.model()!.stack.map((e) => e.index), [0, 3])

          // Back from index 3 to index 2 drops P3 and keeps Home covered.
          yield* router.back
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 2)
          assert.strictEqual(root.text(), "[Home covered][P2]")
          assert.strictEqual(root.model()!.stack[0]!.id, homeId)

          // Back from index 2 to index 1 drops P2 and keeps Home covered.
          yield* router.back
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 1)
          assert.strictEqual(root.text(), "[Home covered][P1]")
          assert.strictEqual(root.model()!.stack[0]!.id, homeId)

          // Back from index 1 to index 0 restores Home with its original id.
          yield* router.back
          yield* TestHost.settle
          assert.strictEqual(router.location().index, 0)
          assert.strictEqual(root.text(), "[Home]")
          assert.strictEqual(root.model()!.stack[0]!.id, homeId)
        }).pipe(
          Effect.provide(Router.memory({ routes: AppRoute, history })),
          Effect.scoped
        )
      }).pipe(Effect.provide(TestHost.layer()))
  )
})
