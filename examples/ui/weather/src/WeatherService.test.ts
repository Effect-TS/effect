import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { WeatherService } from "./WeatherService.ts"

const mockGeocodingResponse = {
  results: [
    {
      name: "Beverly Hills",
      latitude: 34.07362,
      longitude: -118.40036,
      admin1: "California"
    }
  ]
}

const mockWeatherResponse = {
  current: {
    temperature_2m: 72.4,
    relative_humidity_2m: 45,
    wind_speed_10m: 9.8,
    weather_code: 0
  }
}

const layerWithHttp = (
  handler: Parameters<typeof HttpClient.make>[0]
) =>
  WeatherService.layer.pipe(
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient, HttpClient.make(handler))
    )
  )

const jsonResponse = (
  request: Parameters<typeof HttpClientResponse.fromWeb>[0],
  body: unknown,
  status = 200
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status })
  )

describe("WeatherService", () => {
  it.effect("fetches geocoding and forecast data for a zip code", () =>
    Effect.gen(function*() {
      let geocodeParams: Record<string, unknown> | undefined
      const weather = yield* WeatherService.use((service) =>
        service.fetchByZipCode(" 90210 ")
      ).pipe(
        Effect.provide(
          layerWithHttp((request) =>
            Effect.sync(() => {
              if (request.url.includes("geocoding")) {
                geocodeParams = Object.fromEntries(request.urlParams)
                return jsonResponse(request, mockGeocodingResponse)
              }
              if (request.url.includes("forecast")) {
                return jsonResponse(request, mockWeatherResponse)
              }
              throw new Error(`Unexpected request URL: ${request.url}`)
            })
          )
        )
      )
      assert.strictEqual(geocodeParams?.name, "90210")
      assert.strictEqual(geocodeParams?.countryCode, "US")
      assert.deepStrictEqual(weather, {
        zipCode: "90210",
        temperature: 72,
        description: "Clear sky",
        humidity: 45,
        windSpeed: 10,
        locationName: "Beverly Hills",
        region: "California"
      })
    }))

  it.effect("rejects a blank zip code without issuing HTTP requests", () =>
    Effect.gen(function*() {
      let calls = 0
      const error = yield* WeatherService.use((service) =>
        service.fetchByZipCode("   ")
      ).pipe(
        Effect.flip,
        Effect.provide(
          layerWithHttp((request) =>
            Effect.sync(() => {
              calls++
              return jsonResponse(request, {})
            })
          )
        )
      )
      assert.strictEqual(error.message, "Zip code required")
      assert.strictEqual(calls, 0)
    }))

  it.effect("reports Location not found when geocoding returns no matches", () =>
    Effect.gen(function*() {
      const error = yield* WeatherService.use((service) =>
        service.fetchByZipCode("00000")
      ).pipe(Effect.flip)
      assert.strictEqual(error.message, "Location not found")
    }).pipe(
      Effect.provide(
        layerWithHttp((request) =>
          Effect.succeed(jsonResponse(request, { results: [] }))
        )
      )
    ))

  it.effect("reports Failed to fetch weather data on geocoder HTTP error", () =>
    Effect.gen(function*() {
      const error = yield* WeatherService.use((service) =>
        service.fetchByZipCode("90210")
      ).pipe(Effect.flip)
      assert.strictEqual(error.message, "Failed to fetch weather data")
    }).pipe(
      Effect.provide(
        layerWithHttp((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(null, { status: 429 })
            )
          )
        )
      )
    ))

  it.effect("reports Failed to fetch weather data on forecast HTTP error", () =>
    Effect.gen(function*() {
      const error = yield* WeatherService.use((service) =>
        service.fetchByZipCode("90210")
      ).pipe(Effect.flip)
      assert.strictEqual(error.message, "Failed to fetch weather data")
    }).pipe(
      Effect.provide(
        layerWithHttp((request) =>
          Effect.succeed(
            request.url.includes("geocoding")
              ? jsonResponse(request, mockGeocodingResponse)
              : HttpClientResponse.fromWeb(
                request,
                new Response(null, { status: 500 })
              )
          )
        )
      )
    ))
})
