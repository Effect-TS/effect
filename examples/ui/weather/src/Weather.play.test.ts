import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Layer } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Weather } from "./Weather.ts"
import {
  type WeatherData,
  WeatherError,
  WeatherService
} from "./WeatherService.ts"

const beverlyHills: WeatherData = {
  zipCode: "90210",
  temperature: 72,
  description: "Clear sky",
  humidity: 45,
  windSpeed: 10,
  locationName: "Beverly Hills",
  region: "California"
}

const zipInput = HtmlLocator.label("Zip code")
const submitButton = HtmlLocator.role("button", { name: "Get Weather" })
const loadingButton = HtmlLocator.role("button", { name: "Loading..." })
const weatherCard = HtmlLocator.role("article")

const makePendingService = Effect.fnUntraced(function*() {
  const requests: Array<string> = []
  const pending = yield* Deferred.make<WeatherData, WeatherError>()
  const layer = Layer.succeed(WeatherService)(
    WeatherService.of({
      fetchByZipCode: (zipCode) => {
        requests.push(zipCode)
        return Deferred.await(pending)
      }
    })
  ).pipe(Layer.provideMerge(TestHost.layer()))

  return {
    layer,
    requests,
    resolve: (data: WeatherData) => Deferred.succeed(pending, data),
    fail: (message: string) =>
      Deferred.fail(pending, new WeatherError({ message }))
  }
})

describe("Weather", () => {
  it.effect("shows idle, loading, and success states for a zip code lookup", () =>
    Effect.gen(function*() {
      const harness = yield* makePendingService()

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Weather, {})
        yield* play.expect(zipInput).toExist()
        yield* play.expect(submitButton).toBeEnabled()
        yield* play.expect(weatherCard).toBeAbsent()
        assert.strictEqual(play.root.head().title, "Weather")

        yield* play.type(zipInput, "90210")
        yield* play.click(submitButton)

        yield* play.expect(loadingButton).toBeDisabled()
        yield* play.expect(HtmlLocator.role("status")).toHaveText(
          "Fetching weather..."
        )
        yield* play.expect(weatherCard).toBeAbsent()

        // Submitting again while loading is ignored.
        yield* play.submit(zipInput)
        assert.deepStrictEqual(harness.requests, ["90210"])

        yield* harness.resolve(beverlyHills)

        yield* play.expect(submitButton).toBeEnabled()
        yield* play.expect(
          Locator.inside(
            weatherCard,
            HtmlLocator.role("heading", { name: "90210" })
          )
        ).toExist()
        yield* play.expect(
          Locator.inside(weatherCard, Locator.text("Beverly Hills, California"))
        ).toExist()
        yield* play.expect(
          Locator.inside(weatherCard, Locator.text("72°F"))
        ).toExist()
        yield* play.expect(
          Locator.inside(weatherCard, Locator.text("Clear sky"))
        ).toExist()
        yield* play.expect(
          Locator.inside(weatherCard, Locator.text("45%"))
        ).toExist()
        yield* play.expect(
          Locator.inside(weatherCard, Locator.text("10 mph"))
        ).toExist()
      }).pipe(Effect.scoped, Effect.provide(harness.layer))
    }))

  it.effect("shows an error banner when the weather lookup fails", () =>
    Effect.gen(function*() {
      const harness = yield* makePendingService()

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Weather, {})
        yield* play.type(zipInput, "00000")
        yield* play.click(submitButton)
        yield* play.expect(loadingButton).toBeDisabled()

        yield* harness.fail("Location not found")

        yield* play.expect(submitButton).toBeEnabled()
        yield* play.expect(weatherCard).toBeAbsent()
        yield* play.expect(HtmlLocator.role("alert")).toHaveText(
          "Location not found"
        )
      }).pipe(Effect.scoped, Effect.provide(harness.layer))
    }))
})
