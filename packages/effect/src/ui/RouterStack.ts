/**
 * A screen stack on the Router: each history entry is a screen, and the
 * screens of earlier entries stay mounted under the current one.
 *
 * **Details**
 *
 * The root holds the entries up to the current one, as a `Stack`: a list of
 * routes with an `id` each. `props` reads it when the root mounts,
 * `subscription` reports each navigation, and `follow` applies it to the
 * list. `Screens` draws the top entry and keeps the covered ones alive, so
 * Back shows a screen as it was left, with its Model, scroll offsets, focus
 * and Commands in flight. Nothing is saved or restored on Back, so `layer`
 * turns the Router's restore off.
 *
 * A covered screen has no nodes, and gets no head entries. Its
 * Subscriptions keep running, but OpenTUI's key and paste Subscriptions,
 * such as `OpenTuiSubscription.shortcuts`, skip it: keys go to the screen
 * the user sees. Forward after Back starts the page fresh.
 *
 * **Example** (A terminal issue tracker)
 *
 * ```ts
 * import { Command, Route, Router, RouterStack, UiSchema } from "effect/ui"
 * import { OpenTui, OpenTuiCommand, OpenTuiHost, OpenTuiSubscription } from "@effect/ui-opentui"
 * import { Effect, Schema } from "effect"
 * import { IssueList, IssuePage } from "./pages.ts"
 *
 * const AppRoute = Route.union({
 *   Issues: Route.make("/"),
 *   Issue: Route.make("/issues/:id", { params: { id: Schema.Int } })
 * })
 *
 * const Message = UiSchema.TaggedEnum({
 *   Navigated: { navigation: RouterStack.Navigation(AppRoute) },
 *   PressedBack: {}
 * })
 *
 * const App = OpenTui.component({
 *   name: "App",
 *   props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
 *   model: RouterStack.Stack(AppRoute),
 *   message: Message
 * }).make({
 *   init: ($) => $.props.stack,
 *   update: {
 *     Navigated: ($, { navigation }) => $.set(RouterStack.follow(AppRoute, $.model, navigation)),
 *     PressedBack: ($) =>
 *       $.run($.model.length > 1 ? Router.Back.make().pipe(Command.asNoop) : OpenTuiCommand.quit())
 *   },
 *   subscriptions: ({ model }) => [
 *     RouterStack.subscription(AppRoute, model, (navigation) => Message.Navigated({ navigation })),
 *     OpenTuiSubscription.shortcuts([{ key: "escape", message: Message.PressedBack() }])
 *   ],
 *   view: (h, stack) =>
 *     RouterStack.Screens(h, {
 *       entries: stack,
 *       screen: (s, { route }) =>
 *         AppRoute.match(route, {
 *           Issues: () => IssueList(s, { key: "issues" }),
 *           Issue: ({ params }) => IssuePage(s, { key: "issue", props: params })
 *         })
 *     })
 * })
 *
 * OpenTuiHost.run(App, RouterStack.props(AppRoute)).pipe(
 *   Effect.provide(RouterStack.layer({ routes: AppRoute, url: process.argv[2] }))
 * )
 * ```
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Arr from "../Array.ts"
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as Schema from "../Schema.ts"
import * as Component from "./Component.ts"
import type * as Route from "./Route.ts"
import * as Router from "./Router.ts"
import type * as Subscription from "./Subscription.ts"
import type * as View from "./View.ts"

/**
 * An entry of a stack: an `id` that stays the same while the entry is in
 * the stack, and its route.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Entry<A> {
  readonly id: number
  readonly route: A
}

/**
 * The Schema of an `Entry` whose route is `route`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Entry = <S extends Schema.Top>(route: S) => Schema.Struct({ id: Schema.Number, route })

/**
 * The entries up to the current one, the current one last. There's always
 * a current one.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type Stack<A> = readonly [Entry<A>, ...Array<Entry<A>>]

/**
 * The Schema of a `Stack` of the routes, for a root's props and Model.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Stack = <U extends Router.Routes & Schema.Top>(routes: U) => Schema.NonEmptyArray(Entry(routes))

/**
 * A navigation `subscription` reports: the route it went to, the index of
 * the history entry it went to, and the `id` a new entry gets, which no
 * earlier navigation had.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Navigation<A> {
  readonly route: A
  readonly index: number
  readonly id: number
}

/**
 * The Schema of a `Navigation` of the routes, for a message.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Navigation = <U extends Router.Routes & Schema.Top>(
  routes: U
) =>
  Schema.Struct({
    route: routes,
    index: Schema.Number,
    id: Schema.Number
  })

/**
 * The options of `layer`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Options {
  readonly routes: Route.AnyUnion
  /**
   * The URL the app starts at, such as a command-line argument. One the
   * routes don't parse, or none, starts at the routes' base root.
   */
  readonly url?: string | undefined
  /** Opens an href the routes don't parse. By default it's dropped. */
  readonly load?: ((href: string) => void) | undefined
  /** Leaves the app, for a move back past the first entry. By default nothing happens. */
  readonly exit?: (() => void) | undefined
}

/**
 * Provides the `Router` and its Commands on a history in memory, for a
 * screen stack.
 *
 * @stability unstable
 * @category layers
 * @since 4.2.0
 */
export const layer = (options: Options): Layer.Layer<Router.Services> =>
  // Each build gets its own history.
  Layer.unwrap(Effect.sync(() => {
    const { routes, url } = options
    const base = routes.base()
    const history = Router.memoryHistory(
      url !== undefined && routes.resolve(url)._tag === "Some"
        ? url
        : base === "#"
        ? "#/"
        : base || "/"
    )
    return Router.make({
      routes,
      history: {
        ...history,
        go: (delta) => history.index() + delta < 0 ? options.exit?.() : history.go(delta),
        load: options.load ?? (() => {})
      },
      restore: false
    })
  }))

/**
 * The props of a root whose only prop is the stack: `{ stack }`, with the
 * Router's current entry.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const props = <U extends Router.Routes>(
  routes: U
): Effect.Effect<{ readonly stack: Stack<U["Type"]> }, never, Router.Router> =>
  Effect.map(Router.currentRoute(routes), (route) => ({
    stack: [{ id: 0, route }]
  }))

/**
 * The Subscription that reports each navigation to a root holding a stack.
 * Apply it with `follow`.
 *
 * @stability unstable
 * @category subscriptions
 * @since 4.2.0
 */
export const subscription = <U extends Router.Routes, Msg>(
  routes: U,
  held: Stack<U["Type"]>,
  f: (navigation: Navigation<U["Type"]>) => Msg
): Subscription.Subscription<Msg, Router.Router> =>
  Router.subscription(
    routes,
    held[held.length - 1]!.route,
    (route, { index }) => f({ route, index, id: issued += 1 })
  )

// Navigation ids never repeat: a `#hash` entry keeps its location's seq,
// and a popped screen can still be sliding out under its id.
let issued = 0

/**
 * The stack after a navigation.
 *
 * **Details**
 *
 * The stack keeps the entries before the navigation's `index`. The entry
 * at the index keeps its `id`, so its screen stays mounted, while its
 * route is on the same page: after Back, a `patchSearch`, or a link to the
 * current route. Otherwise it gets a new `id`.
 *
 * @stability unstable
 * @category combinators
 * @since 4.2.0
 */
export const follow = <U extends Router.Routes>(
  routes: U,
  stack: Stack<U["Type"]>,
  navigation: Navigation<U["Type"]>
): Stack<U["Type"]> => {
  const { index, route } = navigation
  const at = stack[index]
  const same = at !== undefined && at.route._tag === route._tag &&
    routes.printPath(at.route) === routes.printPath(route)
  const id = same
    ? at.id
    : Math.max(navigation.id, ...stack.map((entry) => entry.id + 1))
  return Arr.append(stack.slice(0, index), { id, route })
}

type Draw = (
  s: View.HelperBase<never, unknown>,
  entry: Entry<unknown>
) => View.Node<never, any>

// Built on the first `Screens`, so an app that only uses `layer`, such as
// a native one, doesn't bundle them.
const makeStacked = () => {
  const EntrySchema = Entry(Schema.Unknown)
  const DrawSchema = Schema.declare((u): u is Draw => typeof u === "function")

  const Screen = Component.define({
    name: "Screen",
    props: Schema.Struct({ entry: EntrySchema, draw: DrawSchema }),
    model: Schema.Null,
    message: Schema.Never,
    restore: false
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (s) => s.props.draw(s, s.props.entry)
  })

  return Component.define({
    name: "Screens",
    props: Schema.Struct({
      entries: Schema.Array(EntrySchema),
      draw: DrawSchema
    }),
    model: Schema.Null,
    message: Schema.Never,
    restore: false
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const { draw, entries } = h.props
      const top = entries[entries.length - 1]!
      return h.keepAlive(
        ({ key, props }) => {
          const id = Number(key)
          return props.entries.some((entry) => entry.id === id)
        },
        (s) => Screen(s, { key: String(top.id), props: { entry: top, draw } })
      )
    }
  })
}

let stacked: ReturnType<typeof makeStacked> | undefined

/**
 * The options of `Screens`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface ScreensOptions<A, N> {
  /** The entries, the top one last. */
  readonly entries: Stack<A>
  /** Draws an entry's screen, with the screen's own `h`. */
  readonly screen: (s: View.HelperBase<never, unknown>, entry: Entry<A>) => N
}

/**
 * Draws the top entry of a stack, and keeps the screens of the entries
 * below it alive until they leave the stack.
 *
 * **Details**
 *
 * Each entry is its own screen, keyed by its `id`, so two entries of one
 * route are two screens. `screen` draws an entry with the screen's own
 * `h`, so what it draws sends no messages to the stack's parent: draw a
 * component per route, which navigates with the Router's Commands.
 * `screen` runs whenever the parent renders.
 *
 * A covered screen is parked: its nodes are out of the tree, so it costs
 * nothing to draw, and Back shows it as it was left. In OpenTUI that
 * includes focus, unless the screen changed `.focused` while covered. The
 * host needs `createContainer`, as `h.keepAlive` does.
 *
 * @stability unstable
 * @category components
 * @since 4.2.0
 */
export const Screens = <Msg, A, N extends View.Node<never, unknown>>(
  h: View.HelperBase<Msg, unknown>,
  options: ScreensOptions<A, N>
): View.Child<Msg, View.Requirements<N>> =>
  (stacked ??= makeStacked())(h, {
    props: { entries: options.entries, draw: options.screen as Draw }
  }) as View.Child<Msg, View.Requirements<N>>
