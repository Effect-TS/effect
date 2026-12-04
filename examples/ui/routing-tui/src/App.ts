import {
  OpenTui,
  OpenTuiCommand,
  OpenTuiSubscription
} from "@effect/ui-opentui"
import { Schema } from "effect"
import { Command, Head, Router, RouterStack, UiSchema } from "effect/ui"
import { issues } from "./issues.ts"
import { AppRoute } from "./routes.ts"

const AppNavigation = Router.navigable(AppRoute)

const ListMessage = UiSchema.TaggedEnum({
  Opened: { index: Schema.Number }
})

// The first screen. Enter on a row pushes the issue's route, as a link
// would in the browser.
const IssueList = OpenTui.component({
  name: "IssueList",
  model: Schema.Null,
  message: ListMessage
}).make({
  init: () => null,
  update: {
    Opened: ($, { index }) =>
      $.run(
        AppNavigation.Issue
          .push({ params: { id: issues[index]!.id } })
          .pipe(Command.asNoop)
      )
  },
  head: () => [Head.title("Issues")],
  view: (h) =>
    h.box
      .style({ flexDirection: "column", border: true, padding: 1 })
      .title("Issues")
      .children(
        // The select is uncontrolled: it keeps its own row, and the screen
        // stack keeps the select, so Back lands on the row the user left.
        h.select
          .style({ height: 4 })
          .focused(true)
          .options(
            issues.map((issue) => ({
              name: `#${issue.id} ${issue.title}`,
              description: ""
            }))
          )
          .on("itemSelected", ({ index }) => ListMessage.Opened({ index })),
        h.text
          .style({ fg: "#9ca3af" })
          .children(h.b("Enter"), ": open  ", h.b("Esc"), ": quit")
      )
})

const IssuePage = OpenTui.component({
  name: "IssuePage",
  props: Schema.Struct({ id: Schema.Int }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  head: ($) => [Head.title(`Issue #${$.props.id}`)],
  view: (h) => {
    const issue = issues.find((issue) => issue.id === h.props.id)
    return h.box
      .style({ flexDirection: "column", border: true, padding: 1 })
      .title(`#${h.props.id}`)
      .children(
        h.text(issue === undefined ? "No such issue" : issue.title),
        h.text(issue?.body ?? ""),
        h.text
          .style({ fg: "#9ca3af" })
          .children(h.b("Esc"), ": back")
      )
  }
})

export const AppMessage = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) },
  PressedEscape: {}
})

// The root holds the entries up to the current one. Each navigation comes
// in through `RouterStack.subscription`, and `RouterStack.follow` applies it.
export const App = OpenTui.component({
  name: "App",
  props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
  model: RouterStack.Stack(AppRoute),
  message: AppMessage
}).make({
  init: ($) => $.props.stack,
  update: {
    Navigated: ($, { navigation }) =>
      $.set(RouterStack.follow(AppRoute, $.model, navigation)),
    // Esc goes back a screen, and quits on the first one.
    PressedEscape: ($) =>
      $.run(
        $.model.length > 1
          ? Router.Back
            .make()
            .pipe(Command.asNoop)
          : OpenTuiCommand.quit()
      )
  },
  subscriptions: ({ model }) => [
    RouterStack.subscription(
      AppRoute,
      model,
      (navigation) => AppMessage.Navigated({ navigation })
    ),
    OpenTuiSubscription.shortcuts([{
      key: "escape",
      message: AppMessage.PressedEscape()
    }])
  ],
  // The covered screens stay mounted but hidden, and only the top one gets
  // keys.
  view: (h, stack) =>
    h.box.children(RouterStack.Screens(h, {
      entries: stack,
      screen: (s, { route }, covered) =>
        s.el("box")
          .prop("visible", !covered)
          .children(
            AppRoute.match(route, {
              Issues: () => IssueList(s, { key: "issues" }),
              Issue: ({ params }) =>
                IssuePage(s, { key: "issue", props: params })
            })
          )
    }))
})
