import { Console, Effect, Option, Schema } from "effect"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { LoggedInLayout } from "./components/LoggedInLayout.ts"
import { Session } from "./domain/session/Session.ts"
import { DashboardPage } from "./pages/dashboard/DashboardPage.ts"
import { HomePage } from "./pages/HomePage.ts"
import { LoginPage } from "./pages/login/LoginPage.ts"
import { NotFound } from "./pages/NotFound.ts"
import { SettingsPage } from "./pages/settings/SettingsPage.ts"
import { AppRoute, LoggedInRoute, LoggedOutRoute } from "./routes.ts"
import { SessionStore } from "./session/services/SessionStore.ts"

export const AppModel = UiSchema.TaggedEnum({
  LoggedOut: { route: LoggedOutRoute },
  LoggedIn: { route: LoggedInRoute, session: Session }
})
export type AppModel = typeof AppModel.Type

const isLoggedOutRoute = Schema.is(LoggedOutRoute)
const isLoggedInRoute = Schema.is(LoggedInRoute)

const guard = (route: AppRoute, session: Option.Option<Session>): AppModel =>
  Option.match(session, {
    onNone: () =>
      AppModel.LoggedOut({
        route: isLoggedOutRoute(route) ? route : LoggedOutRoute.Login()
      }),
    onSome: (session) =>
      AppModel.LoggedIn({
        route: isLoggedInRoute(route) ? route : LoggedInRoute.Dashboard(),
        session
      })
  })

const redirected = (model: AppModel, route: AppRoute) =>
  model.route._tag !== route._tag

const AppProps = Schema.Struct({
  route: AppRoute,
  session: Schema.Option(Session)
})

export const appProps = Effect.gen(function*() {
  const route = yield* Router.currentRoute(AppRoute)
  const store = yield* SessionStore
  const session = yield* store.get.pipe(
    Effect.orElseSucceed(() => Option.none())
  )
  return { route, session }
})

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  SignedIn: { session: Session },
  SignedOut: {},
  FailedSaveSession: { error: Schema.String },
  FailedClearSession: { error: Schema.String }
})

export class SaveSession extends Command.Service<SaveSession>()(
  "auth/SaveSession",
  {
    args: { session: Session },
    success: Schema.Union([AppMessage, Component.Noop])
  }
) {
  static readonly layer = this.toLayer(
    SessionStore.useSync((store) => ({ session }) =>
      store.set(session).pipe(
        Effect.match({
          onSuccess: () => Component.noop,
          onFailure: (error) =>
            AppMessage.FailedSaveSession({ error: error.message })
        })
      )
    )
  )
}

export class ClearSession extends Command.Service<ClearSession>()(
  "auth/ClearSession",
  { success: Schema.Union([AppMessage, Component.Noop]) }
) {
  static readonly layer = this.toLayer(
    SessionStore.useSync((store) => () =>
      store.remove.pipe(
        Effect.match({
          onSuccess: () => Component.noop,
          onFailure: (error) =>
            AppMessage.FailedClearSession({ error: error.message })
        })
      )
    )
  )
}

export class LogError extends Command.Service<LogError>()(
  "auth/LogError",
  { args: { entries: Schema.Array(Schema.String) } }
) {
  static readonly layer = this.toLayer(({ entries }) =>
    Console.error(...entries)
  )
}

const AppNavigation = Router.navigable(AppRoute)

// The guard's route is a runtime value, so it uses `Router.replace`.
const redirectTo = (route: AppRoute) =>
  Router.replace(AppRoute, route).pipe(Command.asNoop)

export const AppNoDeps = Html.component({
  name: "App",
  props: AppProps,
  model: AppModel,
  message: AppMessage
}).make({
  init: ($) => {
    const model = guard($.props.route, $.props.session)
    return redirected(model, $.props.route)
      ? $.set(model).run(redirectTo(model.route))
      : model
  },

  update: {
    ChangedRoute: ($, { route }) => {
      const next = guard(
        route,
        $.model._tag === "LoggedIn"
          ? Option.some($.model.session)
          : Option.none()
      )
      return redirected(next, route)
        ? $.set(next).run(redirectTo(next.route))
        : next
    },

    SignedIn: ($, { session }) =>
      $.set(AppModel.LoggedIn({ route: LoggedInRoute.Dashboard(), session }))
        .run(
          SaveSession.make({ session }),
          AppNavigation.Dashboard
            .replace()
            .pipe(Command.asNoop)
        ),

    SignedOut: ($) =>
      $.set(AppModel.LoggedOut({ route: LoggedOutRoute.Home() })).run(
        ClearSession.make(),
        AppNavigation.Home
          .replace()
          .pipe(Command.asNoop)
      ),

    FailedSaveSession: ($, { error }) =>
      $.run(LogError.make({ entries: ["Failed to save session:", error] })),

    FailedClearSession: ($, { error }) =>
      $.run(LogError.make({ entries: ["Failed to clear session:", error] }))
  },

  subscriptions: ({ model }) => [
    Router.subscription(
      AppRoute,
      model.route,
      (route) => AppMessage.ChangedRoute({ route })
    )
  ],

  head: (
    { model }
  ) => [
    Head.title(
      model.route._tag === "Home" ? "Auth" : `${model.route._tag} | Auth`
    )
  ],

  view: (h, model) =>
    h.div
      .class("min-h-screen bg-gray-100")
      .children(
        AppModel.match(model, {
          LoggedOut: ({ route }) =>
            h.div
              .class("py-8")
              .children(
                LoggedOutRoute.match(route, {
                  Home: () => HomePage(h),
                  Login: () =>
                    LoginPage(h, {
                      onEmit: {
                        SignedIn: ({ session }) =>
                          AppMessage.SignedIn({ session })
                      }
                    }),
                  NotFound: (route) =>
                    NotFound(h, {
                      path: route.params["*"],
                      backHref: LoggedOutRoute.Home.href(),
                      backText: "Go Home"
                    })
                })
              ),
          LoggedIn: ({ route, session }) =>
            LoggedInLayout(h, { route, session }).children(
              LoggedInRoute.match(route, {
                Dashboard: () => DashboardPage(h, session),
                Settings: () =>
                  SettingsPage(h, {
                    session,
                    onSignOut: AppMessage.SignedOut()
                  }),
                NotFound: (route) =>
                  NotFound(h, {
                    path: route.params["*"],
                    backHref: LoggedInRoute.Dashboard.href(),
                    backText: "Go to Dashboard"
                  })
              })
            )
        })
      )
})

export const App = AppNoDeps.pipe(
  Component.provide([SaveSession.layer, ClearSession.layer, LogError.layer])
)
