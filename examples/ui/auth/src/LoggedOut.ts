import { Session } from "#domain/Session"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HomePage } from "./pages/HomePage.ts"
import { LoginPage } from "./pages/login/LoginPage.ts"
import { NotFound } from "./pages/NotFound.ts"
import { LoggedOutRoute } from "./routes.ts"

export const LoggedOutMessage = UiSchema.TaggedEnum({
  SignedInLogin: { session: Session }
})

export const LoggedOutEvents = UiSchema.TaggedEnum({
  SignedIn: { session: Session }
})

export const LoggedOut = Html.component({
  name: "LoggedOut",
  props: Schema.Struct({ route: LoggedOutRoute }),
  model: Schema.Null,
  message: LoggedOutMessage,
  events: LoggedOutEvents
}).make({
  init: () => null,

  update: ($, { session }) => $.emit(LoggedOutEvents.SignedIn({ session })),

  view: (h) =>
    h.div
      .class("py-8")
      .children(
        LoggedOutRoute.match(h.props.route, {
          Home: () => HomePage(h),
          Login: () =>
            LoginPage(h, {
              onEmit: {
                SignedIn: ({ session }) =>
                  LoggedOutMessage.SignedInLogin({ session })
              }
            }),
          NotFound: (route) =>
            NotFound(h, {
              path: route.params["*"],
              backHref: LoggedOutRoute.Home.href(),
              backText: "Go Home"
            })
        })
      )
})
