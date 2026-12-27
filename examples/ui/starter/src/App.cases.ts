import { Case } from "effect/ui/testing"
import { App } from "./App.ts"

export const AppCases = Case.make(App, {
  welcome: {},
  named: { model: { name: "Ada" } }
})
