/// <reference types="effect/ui/html/MarkdownContent" />
import { Schema } from "effect"
import { Html, Markdown } from "effect/ui/html"
import guide from "./guide.md"

export const App = Html.component({
  name: "Guide",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => Markdown.view(h, Markdown.decodeDocument(guide))
})
