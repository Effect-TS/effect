import { Effect, Schema } from "effect"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Button, Input } from "effect/ui/kit"
import { WeatherData, WeatherService } from "./WeatherService.ts"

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
  static readonly layer = this.toLayer(
    WeatherService.useSync((service) =>
      Effect.fn("weather/FetchWeather")(function*({ zipCode }) {
        return yield* service.fetchByZipCode(zipCode).pipe(
          Effect.match({
            onSuccess: (weather) =>
              WeatherMessage.SucceededFetchWeather({ weather }),
            onFailure: (error) =>
              WeatherMessage.FailedFetchWeather({ error: error.message })
          })
        )
      })
    )
  )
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
      return $.evolve({ weather: WeatherState.Loading() }).run(
        FetchWeather.make({ zipCode: $.model.zipCodeInput })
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
                id: "location",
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
            h.div
              .class("w-full max-w-md")
              .children(
                h.article
                  .class("bg-white rounded-xl shadow-lg p-8 w-full")
                  .children(
                    h.h2
                      .class(
                        "text-2xl font-bold text-gray-800 mb-3 text-center"
                      )
                      .children(data.zipCode),
                    h.p
                      .class("text-center text-gray-600 mb-6")
                      .children(
                        data.region !== ""
                          ? `${data.locationName}, ${data.region}`
                          : data.locationName
                      ),
                    h.div
                      .class("text-center mb-6")
                      .children(
                        h.div
                          .class("text-6xl font-bold text-blue-600")
                          .children(`${data.temperature}°F`),
                        h.div
                          .class("text-xl text-gray-600 mt-2")
                          .children(data.description)
                      ),
                    h.div
                      .class("grid grid-cols-2 gap-4 text-center")
                      .children(
                        h.div
                          .class("bg-blue-50 p-4 rounded-lg")
                          .children(
                            h.div
                              .class("text-sm text-gray-600")
                              .children("Humidity"),
                            h.div
                              .class("text-lg font-semibold")
                              .children(`${data.humidity}%`)
                          ),
                        h.div
                          .class("bg-blue-50 p-4 rounded-lg")
                          .children(
                            h.div
                              .class("text-sm text-gray-600")
                              .children("Wind Speed"),
                            h.div
                              .class("text-lg font-semibold")
                              .children(`${data.windSpeed} mph`)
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
