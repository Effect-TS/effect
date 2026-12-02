// An annotation a test suite defines, imported by its tests and its configuration
import { Schema } from "effect"
import { TestAnnotation } from "effect/testing"

export const issue = TestAnnotation.make("acme/Issue", {
  schema: Schema.String,
  initial: "",
  combine: (_, that) => that,
  render: (issue) => issue === "" ? undefined : `issue ${issue}`
})
