import { all, declaration, test, withImports } from "#domain/Excerpt"
import { before } from "#domain/Fold"
import { it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { readFileSync } from "node:fs"
import { Playtest } from "./Playtest.ts"

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8")

const snippet = (id: string, name: string, code: string) => ({
  id,
  name,
  lines: code.split("\n").map((text) => [{ text, color: "" }]),
  folds: before("it.effect(", "Imports and setup")(code)
})

const tests = [
  {
    id: "counter" as const,
    snippet: snippet(
      "play",
      "Counter.play.test.ts",
      withImports(
        all(
          declaration("count"),
          test("resets one second after the click")
        )
      )(read("../components/Counter.play.test.ts"))
    )
  },
  {
    id: "signIn" as const,
    snippet: snippet(
      "playSignIn",
      "App.play.test.ts",
      withImports(
        all(
          declaration("alice"),
          declaration("AppTest"),
          declaration("storedSession"),
          declaration("currentUrl"),
          test(
            "a successful login saves the session and lands on the dashboard"
          )
        )
      )(read("../../../auth/src/App.play.test.ts"))
    )
  }
]

const slider = HtmlLocator.role("slider")
const playButton = HtmlLocator.role("button", { name: "Play" })
const replay = HtmlLocator.role("button", { name: "Replay" })
const count = Locator.attr("data-part", "count")
const clock = Locator.attr("data-part", "clock")
const command = Locator.attr("data-part", "command")
const current = Locator.attr("data-current")
const signInTab = HtmlLocator.role("tab", { name: "Sign in" })
// Inside the Sign in panel: the panel a tab leaves is removed once
// its exit has played, which needs a browser.
const inSignIn = (part: string) =>
  Locator.inside(
    HtmlLocator.role("tabpanel", { name: "Sign in" }),
    Locator.attr("data-part", part)
  )
const url = inSignIn("url")
const session = inSignIn("session")

// The figure's Command runs a whole test on a TestHost of its own,
// which finishes on a later task than this host's settle waits for.
// Yield to real time until it hands its frames in.
const loaded = Effect.fnUntraced(function*(
  play: Effect.Success<typeof mounted>
) {
  for (let tries = 0; tries < 20; tries++) {
    if ((play.root.model()?.frames.length ?? 0) > 0) break
    yield* TestClock.withLive(Effect.sleep("0 millis"))
    yield* TestHost.settle
  }
})

const mounted = HtmlPlay.make(Playtest, { tests })

const mount = Effect.gen(function*() {
  const play = yield* mounted
  yield* loaded(play)
  return play
})

it.layer(TestHost.layer(), { buildPerTest: true })(
  "Playtest",
  (it) => {
    it.effect("runs the real test one line at a time with the slider", () =>
      Effect.gen(function*() {
        const play = yield* mount
        yield* play.expect(current).toBeAbsent()
        yield* play.expect(clock).toHaveText("0 ms")
        yield* play.type(slider, "1")
        yield* play.expect(current).toHaveText(
          /HtmlPlay\.make\(Counter, \{\}\)/
        )
        yield* play.expect(count).toHaveText("0")
        yield* play.type(slider, "2")
        yield* play.expect(count).toHaveText("1")
        yield* play.expect(command).toHaveText("Not running")
        yield* play.type(slider, "3")
        yield* play.expect(command).toHaveText("Running")
        yield* play.type(slider, "4")
        yield* play.expect(clock).toHaveText("999 ms")
        yield* play.expect(count).toHaveText("1")
        yield* play.expect(command).toHaveText("Running")
        yield* play.type(slider, "6")
        yield* play.expect(clock).toHaveText("1,000 ms")
        yield* play.expect(command).toHaveText("Not running")
        yield* play.type(slider, "7")
        yield* play.expect(count).toHaveText("0")
        yield* play.expect(current).toHaveText(/toHaveText\("0"\)/)
        yield* play.type(slider, "0")
        yield* play.expect(current).toBeAbsent()
        yield* play.expect(clock).toHaveText("0 ms")
      }))

    it.effect("runs another test from its tab", () =>
      Effect.gen(function*() {
        const play = yield* mount
        yield* play.type(slider, "3")
        yield* play.click(signInTab)
        yield* loaded(play)
        // The new test starts before its first line.
        yield* play.expect(url).toHaveText("/login")
        yield* play.expect(session).toHaveText("None")
        yield* play.type(slider, "4")
        yield* play.expect(url).toHaveText("/login")
        yield* play.type(slider, "5")
        yield* play.expect(url).toHaveText("/dashboard")
        yield* play.expect(session).toHaveText("alice")
      }))

    it.effect("plays to the end on its own", () =>
      Effect.gen(function*() {
        const play = yield* mount
        yield* play.click(playButton)
        yield* play.expect(current).toHaveText(/HtmlPlay\.make/)
        yield* TestClock.adjust("1400 millis")
        yield* play.expect(current).toHaveText(/click\(addOne\)/)
        yield* TestClock.adjust("7 seconds")
        yield* play.expect(current).toHaveText(/toHaveText\("0"\)/)
        yield* play.expect(clock).toHaveText("1,000 ms")
        yield* play.click(replay)
        yield* play.expect(current).toHaveText(/HtmlPlay\.make/)
      }))

    it.effect("collapses imports and setup above it.effect until expanded", () =>
      Effect.gen(function*() {
        const play = yield* mount
        const setupToggle = HtmlLocator.role("button", {
          name: /Imports and setup/
        })
        const locatorDecl = Locator.text(
          "const count = HtmlLocator.role(\"status\")"
        )
        yield* play.expect(setupToggle).toExist()
        yield* play.expect(locatorDecl).toBeAbsent()
        yield* play.click(setupToggle)
        yield* play.expect(locatorDecl).toExist()
      }))
  }
)
