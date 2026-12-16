import { describe, it } from "@effect/vitest"
import * as EncodingError from "effect/encoding/EncodingError"
import { Assert } from "effect/testing"

describe("EncodingError", () => {
  it("constructs errors with encoding failure metadata", () => {
    const error = new EncodingError.EncodingError({
      kind: "Decode",
      module: "Base64",
      input: "!!!!",
      message: "Invalid input"
    })

    Assert.strictEquals(error._tag, "EncodingError")
    Assert.strictEquals(error.kind, "Decode")
    Assert.strictEquals(error.module, "Base64")
    Assert.strictEquals(error.input, "!!!!")
    Assert.strictEquals(error.message, "Invalid input")
    Assert.strictEquals(
      error[EncodingError.EncodingErrorTypeId],
      EncodingError.EncodingErrorTypeId
    )
  })

  it("identifies encoding errors", () => {
    const error = new EncodingError.EncodingError({
      kind: "Encode",
      module: "Hex",
      input: new Uint8Array(),
      message: "Invalid input"
    })

    Assert.isTrue(EncodingError.isEncodingError(error))
    Assert.isFalse(EncodingError.isEncodingError(new Error("Invalid input")))
    Assert.isFalse(EncodingError.isEncodingError({ _tag: "EncodingError" }))
  })
})
