import { assert, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { KeyValueStore } from "effect/persistence"
import { TestClock } from "effect/testing"
import { Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { App, appProps } from "./App.ts"
import type { Session } from "./domain/session/Session.ts"
import { AppRoute } from "./routes.ts"
import { SessionStore } from "./session/services/SessionStore.ts"

const alice: Session = {
  userId: "1",
  email: "alice@example.com",
  name: "alice"
}

const AppTest = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    SessionStore.layer.pipe(Layer.provide(KeyValueStore.layerMemory)),
    TestHost.layer()
  )

const storedSession = SessionStore.use((store) => store.get)

const storeSession = (session: Session) =>
  SessionStore.use((store) => store.set(session))

const currentUrl = Effect.map(Router.Router, (router) => router.location().url)

const signInHeading = HtmlLocator.role("heading", { name: "Sign In" })

it.layer(AppTest("/login"), { buildPerTest: true })("App at /login", (it) => {
  it.effect("a successful login saves the session and lands on the dashboard", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, appProps)
      yield* play.type(HtmlLocator.label("Email"), alice.email)
      yield* play.type(HtmlLocator.label("Password"), "password")
      yield* play.click(HtmlLocator.role("button", { name: "Sign In" }))
      yield* TestClock.adjust("1 second")
      yield* play.expect(Locator.text("Welcome back, alice!")).toExist()
      assert.deepStrictEqual(yield* storedSession, Option.some(alice))
      assert.strictEqual(yield* currentUrl, "/dashboard")
    }))

  it.effect("a stored session redirects from /login to the dashboard", () =>
    Effect.gen(function*() {
      yield* storeSession(alice)
      const play = yield* HtmlPlay.make(App, appProps)
      yield* play.expect(Locator.text("Welcome back, alice!")).toExist()
      assert.strictEqual(yield* currentUrl, "/dashboard")
    }))
})

it.layer(AppTest("/dashboard"), { buildPerTest: true })(
  "App at /dashboard",
  (it) => {
    it.effect("no session redirects to the login page", () =>
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, appProps)
        yield* play.expect(signInHeading).toExist()
        assert.strictEqual(yield* currentUrl, "/login")
      }))
  }
)

it.layer(AppTest("/settings"), { buildPerTest: true })(
  "App at /settings",
  (it) => {
    it.effect("signing out clears the session and lands on the home page", () =>
      Effect.gen(function*() {
        yield* storeSession(alice)
        const play = yield* HtmlPlay.make(App, appProps)
        yield* play.click(HtmlLocator.role("button", { name: "Sign Out" }))
        yield* play.expect(
          HtmlLocator.role("heading", { name: "Welcome to Auth Example" })
        ).toExist()
        assert.deepStrictEqual(yield* storedSession, Option.none())
        assert.strictEqual(yield* currentUrl, "/")
      }))
  }
)

it.layer(AppTest("/"), { buildPerTest: true })("App at /", (it) => {
  it.effect("a signed-out navigation to /settings redirects to the login page", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, appProps)
      const router = yield* Router.Router
      yield* router.navigate("/settings")
      yield* play.expect(signInHeading).toExist()
      assert.strictEqual(yield* currentUrl, "/login")
    }))
})
