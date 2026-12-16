import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Assert } from "effect/testing"
import { FetchWeather, WeatherMessage } from "./Weather.ts"

const geocoding = {
  results: [{
    name: "Beverly Hills",
    latitude: 34.07,
    longitude: -118.4,
    admin1: "California"
  }]
}

const forecast = {
  current: {
    temperature_2m: 72.4,
    relative_humidity_2m: 45,
    wind_speed_10m: 9.8,
    weather_code: 0
  }
}

const fetchWeather = (
  responses: { readonly geocoding?: Response; readonly forecast?: Response }
) => {
  const urls: Array<URL> = []
  const client = HttpClient.make((request, url) => {
    urls.push(url)
    return Effect.succeed(HttpClientResponse.fromWeb(
      request,
      url.hostname.startsWith("geocoding")
        ? responses.geocoding ?? Response.json(geocoding)
        : responses.forecast ?? Response.json(forecast)
    ))
  })
  return FetchWeather.make({ zipCode: "90210" }).effect.pipe(
    Effect.provide(
      FetchWeather.layer.pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client))
      )
    ),
    Effect.map((message) => ({ message, urls }))
  )
}

describe("FetchWeather", () => {
  it.effect("looks up a US zip code and its current forecast", () =>
    Effect.gen(function*() {
      const { message, urls } = yield* fetchWeather({})
      Assert.strictEquals(urls[0].searchParams.get("name"), "90210")
      Assert.strictEquals(urls[0].searchParams.get("countryCode"), "US")
      Assert.equals(
        message,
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
    }))

  it.effect("reports a zip code with no geocoding match", () =>
    Effect.gen(function*() {
      const { message } = yield* fetchWeather({
        geocoding: Response.json({ results: [] })
      })
      Assert.equals(
        message,
        WeatherMessage.FailedFetchWeather({ error: "Location not found" })
      )
    }))

  it.effect("reports an HTTP error as a failed fetch", () =>
    Effect.gen(function*() {
      const { message } = yield* fetchWeather({
        geocoding: Response.json({ results: [] }, { status: 429 })
      })
      Assert.equals(
        message,
        WeatherMessage.FailedFetchWeather({
          error: "Failed to fetch weather data"
        })
      )
    }))
})
