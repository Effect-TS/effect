import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { FetchWeather, Weather, WeatherMessage } from "./Weather.ts"

const zipInput = HtmlLocator.label("Zip code")
const submitButton = HtmlLocator.role("button", { name: "Get Weather" })
const loadingButton = HtmlLocator.role("button", { name: "Loading..." })
const alert = HtmlLocator.role("alert")

describe("Weather", () => {
  it.effect("shows loading, then the forecast for a zip code", () =>
    Effect.gen(function*() {
      const scene = yield* HtmlScene.make(Weather, {})
      scene.expect(HtmlLocator.role("article")).toBeAbsent()
        .type(zipInput, "90210")
        .click(submitButton)
        .expect(loadingButton).toBeDisabled()
        .expect(HtmlLocator.role("status")).toHaveText("Fetching weather...")
        .keepPending(FetchWeather)
        .submit(zipInput)
        .expectExact(FetchWeather.make({ zipCode: "90210" }))
        .resolve(
          FetchWeather,
          WeatherMessage.SucceededFetchWeather({
            weather: {
              zipCode: "90210",
              location: "Beverly Hills, California",
              temperature: 72,
              description: "Clear sky",
              humidity: 45,
              windSpeed: 10
            }
          })
        )
        .expect(submitButton).toBeEnabled()
        .expect(HtmlLocator.role("heading", { name: "90210" })).toExist()
        .expect(Locator.text("Beverly Hills, California")).toExist()
        .expect(Locator.text("72°F")).toExist()
    }))

  it.effect("shows the error when the lookup fails", () =>
    Effect.gen(function*() {
      const scene = yield* HtmlScene.make(Weather, {})
      scene.type(zipInput, "00000")
        .click(submitButton)
        .resolve(
          FetchWeather,
          WeatherMessage.FailedFetchWeather({ error: "Location not found" })
        )
        .expect(submitButton).toBeEnabled()
        .expect(alert).toHaveText("Location not found")
    }))

  it.effect("rejects a blank zip code without fetching", () =>
    Effect.gen(function*() {
      const scene = yield* HtmlScene.make(Weather, {})
      scene.type(zipInput, "   ")
        .click(submitButton)
        .expectNone()
        .expect(alert).toHaveText("Zip code required")
    }))
})
