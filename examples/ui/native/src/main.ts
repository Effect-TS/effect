// The app's entry, in place of Expo's `registerRootComponent`. It mounts
// `App` on each surface native starts, with no React in the bundle.
import * as Native from "@effect/ui-native/Native"
import * as NativeApp from "@effect/ui-native/NativeApp"
import * as NativeRouter from "@effect/ui-native/NativeRouter"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as RouterStack from "effect/ui/RouterStack"
import { App } from "./App.ts"
import { AppRoute } from "./routes.ts"

const props = Effect.gen(function*() {
  const { stack } = yield* RouterStack.props(AppRoute)
  const { os } = yield* Native.Device
  return { stack, backdrop: os === "macos" }
})

NativeApp.register(
  NativeApp.mount(App, props).pipe(
    Layer.provide(
      NativeRouter.layer({ routes: AppRoute, prefixes: ["effect-ui://"] })
    )
  )
)
