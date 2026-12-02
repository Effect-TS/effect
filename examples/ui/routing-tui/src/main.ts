import { NodeRuntime } from "@effect/platform-node"
import { RouterStack } from "@effect/ui"
import { OpenTuiHost } from "@effect/ui-opentui"
import { Effect } from "effect"
import { App } from "./App.ts"
import { AppRoute } from "./routes.ts"

// A terminal has no address bar: the first screen comes from the command
// line, as in `pnpm start /issues/2`. A URL the routes don't parse starts at `/`.
OpenTuiHost.run(App, RouterStack.props(AppRoute)).pipe(
  Effect.provide(RouterStack.layer({ routes: AppRoute, url: process.argv[2] })),
  NodeRuntime.runMain
)
