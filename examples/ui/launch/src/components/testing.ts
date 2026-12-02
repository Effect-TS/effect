import type { Html } from "@effect/ui/html"
import { TestHtmlHost } from "@effect/ui/html/testing"
import { TestHost } from "@effect/ui/testing"
import { Layer } from "effect"

// Every scroll a test asked for, oldest first.
export const scrolls: Array<Html.ScrollOptions> = []

/** The test host, with each scroll recorded in `scrolls`. */
export const TestLayer = Layer.merge(
  TestHost.layer(),
  TestHtmlHost.layer({
    scrollIntoView: (_element, options) => {
      scrolls.push(options)
    }
  })
)
