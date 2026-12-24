import { Schema } from "effect"

export const GEOCODING_API = "https://geocoding-api.open-meteo.com/v1/search"
export const WEATHER_API = "https://api.open-meteo.com/v1/forecast"

const GeocodingResult = Schema.Struct({
  name: Schema.String,
  latitude: Schema.Number,
  longitude: Schema.Number,
  admin1: Schema.optional(Schema.String)
})

export const GeocodingResponse = Schema.Struct({
  results: Schema.optional(Schema.Array(GeocodingResult))
})

export const WeatherResponse = Schema.Struct({
  current: Schema.Struct({
    temperature_2m: Schema.Number,
    relative_humidity_2m: Schema.Number,
    wind_speed_10m: Schema.Number,
    weather_code: Schema.Number
  })
})

export const describeWeatherCode = (code: number): string => {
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
