import { Context, Data, Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

const GEOCODING_API = "https://geocoding-api.open-meteo.com/v1/search"
const WEATHER_API = "https://api.open-meteo.com/v1/forecast"

export const WeatherData = Schema.Struct({
  zipCode: Schema.String,
  temperature: Schema.Number,
  description: Schema.String,
  humidity: Schema.Number,
  windSpeed: Schema.Number,
  locationName: Schema.String,
  region: Schema.String
})
export type WeatherData = typeof WeatherData.Type

export class WeatherError extends Data.TaggedError("WeatherError")<{
  readonly message: string
}> {}

const GeocodingResult = Schema.Struct({
  name: Schema.String,
  latitude: Schema.Number,
  longitude: Schema.Number,
  admin1: Schema.optional(Schema.String)
})

const GeocodingResponse = Schema.Struct({
  results: Schema.optional(Schema.Array(GeocodingResult))
})

const WeatherResponse = Schema.Struct({
  current: Schema.Struct({
    temperature_2m: Schema.Number,
    relative_humidity_2m: Schema.Number,
    wind_speed_10m: Schema.Number,
    weather_code: Schema.Number
  })
})

const weatherCodeToDescription = (code: number): string => {
  switch (code) {
    case 0:
      return "Clear sky"
    case 1:
      return "Mainly clear"
    case 2:
      return "Partly cloudy"
    case 3:
      return "Overcast"
    case 45:
    case 48:
      return "Foggy"
    case 51:
    case 53:
    case 55:
      return "Drizzle"
    case 56:
    case 57:
      return "Freezing drizzle"
    case 61:
    case 63:
    case 65:
      return "Rain"
    case 66:
    case 67:
      return "Freezing rain"
    case 71:
    case 73:
    case 75:
    case 77:
      return "Snow"
    case 80:
    case 81:
    case 82:
      return "Rain showers"
    case 85:
    case 86:
      return "Snow showers"
    case 95:
    case 96:
    case 99:
      return "Thunderstorm"
    default:
      return "Unknown"
  }
}

export class WeatherService extends Context.Service<WeatherService, {
  readonly fetchByZipCode: (
    zipCode: string
  ) => Effect.Effect<WeatherData, WeatherError>
}>()("weather/WeatherService") {
  static readonly layer = Layer.effect(
    WeatherService,
    Effect.gen(function*() {
      const client = yield* HttpClient.HttpClient
      const decodeGeocoding = HttpClientResponse.schemaBodyJson(
        GeocodingResponse
      )
      const decodeWeather = HttpClientResponse.schemaBodyJson(WeatherResponse)

      const fetchByZipCode = Effect.fn("WeatherService.fetchByZipCode")(
        function*(zipCode: string) {
          const trimmed = zipCode.trim()
          if (trimmed === "") {
            return yield* new WeatherError({ message: "Zip code required" })
          }

          const geocodeRequest = HttpClientRequest.get(GEOCODING_API).pipe(
            HttpClientRequest.setUrlParams({
              name: trimmed,
              count: "1",
              language: "en",
              countryCode: "US",
              format: "json"
            })
          )
          const geocodeResponse = yield* client.execute(geocodeRequest)

          if (geocodeResponse.status !== 200) {
            return yield* new WeatherError({
              message: "Failed to fetch weather data"
            })
          }

          const geocodeData = yield* decodeGeocoding(geocodeResponse)
          const geoResult = geocodeData.results?.[0]
          if (geoResult === undefined) {
            return yield* new WeatherError({ message: "Location not found" })
          }

          const weatherRequest = HttpClientRequest.get(WEATHER_API).pipe(
            HttpClientRequest.setUrlParams({
              latitude: String(geoResult.latitude),
              longitude: String(geoResult.longitude),
              current:
                "temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code",
              temperature_unit: "fahrenheit",
              wind_speed_unit: "mph"
            })
          )
          const weatherResponse = yield* client.execute(weatherRequest)

          if (weatherResponse.status !== 200) {
            return yield* new WeatherError({
              message: "Failed to fetch weather data"
            })
          }

          const weatherData = yield* decodeWeather(weatherResponse)

          return {
            zipCode: trimmed,
            temperature: Math.round(weatherData.current.temperature_2m),
            description: weatherCodeToDescription(
              weatherData.current.weather_code
            ),
            humidity: weatherData.current.relative_humidity_2m,
            windSpeed: Math.round(weatherData.current.wind_speed_10m),
            locationName: geoResult.name,
            region: geoResult.admin1 ?? ""
          }
        },
        Effect.mapError((error) =>
          error._tag === "WeatherError"
            ? error
            : new WeatherError({ message: "Failed to fetch weather data" })
        )
      )

      return WeatherService.of({ fetchByZipCode })
    })
  )
}
