import { Effect, Schema } from "effect"
import { HttpClient, HttpClientResponse, type UrlParams } from "effect/http"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Button, Input } from "effect/ui/kit"
import * as OpenMeteo from "./OpenMeteo.ts"

export const WeatherData = Schema.Struct({
  zipCode: Schema.String,
  location: Schema.String,
  temperature: Schema.Number,
  description: Schema.String,
  humidity: Schema.Number,
  windSpeed: Schema.Number
})
export type WeatherData = typeof WeatherData.Type

export const WeatherState = UiSchema.TaggedEnum({
  Idle: {},
  Loading: {},
  Success: { data: WeatherData },
  Failure: { error: Schema.String }
})
export type WeatherState = typeof WeatherState.Type

export const WeatherModel = Schema.Struct({
  zipCodeInput: Schema.String,
  weather: WeatherState
})
export type WeatherModel = typeof WeatherModel.Type

export const WeatherMessage = UiSchema.TaggedEnum({
  ChangedZipCode: { value: Schema.String },
  SubmittedWeatherForm: {},
  SucceededFetchWeather: { weather: WeatherData },
  FailedFetchWeather: { error: Schema.String }
})
export type WeatherMessage = typeof WeatherMessage.Type

export class FetchWeather extends Command.Service<FetchWeather>()(
  "weather/FetchWeather",
  {
    args: { zipCode: Schema.String },
    success: WeatherMessage
  }
) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const getJson = <A>(
      schema: Schema.Codec<A, unknown>,
      url: string,
      urlParams: UrlParams.Input
    ) =>
      client.get(url, { urlParams }).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema))
      )

    return Effect.fnUntraced(
      function*({ zipCode }: { readonly zipCode: string }) {
        const { results } = yield* getJson(
          OpenMeteo.GeocodingResponse,
          OpenMeteo.GEOCODING_API,
          {
            name: zipCode,
            count: 1,
            language: "en",
            countryCode: "US",
            format: "json"
          }
        )
        const place = results?.[0]
        if (place === undefined) {
          return WeatherMessage.FailedFetchWeather({
            error: "Location not found"
          })
        }

        const { current } = yield* getJson(
          OpenMeteo.WeatherResponse,
          OpenMeteo.WEATHER_API,
          {
            latitude: place.latitude,
            longitude: place.longitude,
            current:
              "temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code",
            temperature_unit: "fahrenheit",
            wind_speed_unit: "mph"
          }
        )
        return WeatherMessage.SucceededFetchWeather({
          weather: {
            zipCode,
            location: place.admin1 === undefined
              ? place.name
              : `${place.name}, ${place.admin1}`,
            temperature: Math.round(current.temperature_2m),
            description: OpenMeteo.describeWeatherCode(current.weather_code),
            humidity: current.relative_humidity_2m,
            windSpeed: Math.round(current.wind_speed_10m)
          }
        })
      },
      Effect.orElseSucceed(() =>
        WeatherMessage.FailedFetchWeather({
          error: "Failed to fetch weather data"
        })
      )
    )
  }))
}

export const WeatherNoDeps = Html.component({
  name: "Weather",
  model: WeatherModel,
  message: WeatherMessage
}).make({
  init: () => ({
    zipCodeInput: "",
    weather: WeatherState.Idle()
  }),

  update: {
    ChangedZipCode: ($, { value }) => $.evolve({ zipCodeInput: value }),

    SubmittedWeatherForm: ($) => {
      if ($.model.weather._tag === "Loading") return $.model
      const zipCode = $.model.zipCodeInput.trim()
      if (zipCode === "") {
        return $.evolve({
          weather: WeatherState.Failure({ error: "Zip code required" })
        })
      }
      return $.evolve({ weather: WeatherState.Loading() }).run(
        FetchWeather.make({ zipCode })
      )
    },

    SucceededFetchWeather: ($, { weather }) =>
      $.evolve({ weather: WeatherState.Success({ data: weather }) }),

    FailedFetchWeather: ($, { error }) =>
      $.evolve({ weather: WeatherState.Failure({ error }) })
  },

  head: () => [Head.title("Weather")],

  view: (h, model) => {
    const isLoading = model.weather._tag === "Loading"
    return h.div
      .class(
        "min-h-screen bg-gradient-to-br from-blue-100 to-blue-300 flex flex-col items-center justify-center gap-6 p-6"
      )
      .children(
        h.h1
          .class("text-4xl font-bold text-blue-900 mb-8")
          .children("Weather"),
        h.form
          .class("flex flex-col gap-4 items-center w-full max-w-md")
          .on("submit", WeatherMessage.SubmittedWeatherForm())
          .children(
            Input(h, {
              props: { value: model.zipCodeInput },
              onUpdate: ({ value }) => WeatherMessage.ChangedZipCode({ value })
            })
              .attrs({
                placeholder: "Enter a zip code",
                autocomplete: "off",
                "data-1p-ignore": "",
                "aria-label": "Zip code"
              })
              .class(
                "w-full px-4 py-2 rounded-lg border-2 border-blue-300 focus:border-blue-500 outline-none"
              ),
            Button(h, { props: { type: "submit", disabled: isLoading } })
              .class(
                "px-6 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 transition data-disabled:opacity-50"
              )
              .children(isLoading ? "Loading..." : "Get Weather")
          ),
        WeatherState.match(model.weather, {
          Idle: () => null,
          Loading: () =>
            h.div
              .attr("role", "status")
              .class("text-blue-600 font-semibold text-center")
              .children("Fetching weather..."),
          Failure: ({ error }) =>
            h.div
              .attr("role", "alert")
              .class(
                "p-4 bg-red-100 border border-red-400 text-red-700 rounded-lg"
              )
              .children(error),
          Success: ({ data }) =>
            h.article
              .class(
                "w-full max-w-md bg-white rounded-xl shadow-lg p-8 text-center"
              )
              .children(
                h.h2
                  .class("text-2xl font-bold text-gray-800 mb-3")
                  .children(data.zipCode),
                h.p
                  .class("text-gray-600 mb-6")
                  .children(data.location),
                h.div
                  .class("text-6xl font-bold text-blue-600")
                  .children(`${data.temperature}°F`),
                h.div
                  .class("text-xl text-gray-600 mt-2 mb-6")
                  .children(data.description),
                h.div
                  .class("grid grid-cols-2 gap-4")
                  .children(
                    [
                      ["Humidity", `${data.humidity}%`],
                      ["Wind Speed", `${data.windSpeed} mph`]
                    ].map(([label, value]) =>
                      h.div
                        .class("bg-blue-50 p-4 rounded-lg")
                        .children(
                          h.div
                            .class("text-sm text-gray-600")
                            .children(label),
                          h.div
                            .class("text-lg font-semibold")
                            .children(value)
                        )
                    )
                  )
              )
        })
      )
  }
})

export const Weather = WeatherNoDeps.pipe(
  Component.provide(FetchWeather.layer)
)
