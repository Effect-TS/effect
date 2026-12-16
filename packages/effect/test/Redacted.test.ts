import { describe, it } from "@effect/vitest"
import { Chunk, Equal, Hash, Redacted } from "effect"
import { Assert } from "effect/testing"

describe("Redacted", () => {
  it("chunk constructor", () => {
    const redacted = Redacted.make(Chunk.fromIterable("redacted".split("")))
    Assert.isTrue(Equal.equals(redacted, Redacted.make(Chunk.fromIterable("redacted".split("")))))
  })

  it("value", () => {
    const redacted = Redacted.make(Chunk.fromIterable("redacted".split("")))
    const value = Redacted.value(redacted)
    Assert.isTrue(Equal.equals(value, Chunk.fromIterable("redacted".split(""))))
  })

  it("pipe supports extracting the protected value", () => {
    const value = { asd: 123 }
    const redacted = Redacted.make(value)
    const extractedValue = redacted.pipe(Redacted.value)
    Assert.strictEquals(value, extractedValue)
  })

  it("toString returns a redacted placeholder", () => {
    const redacted = Redacted.make("redacted")
    Assert.strictEquals(`${redacted}`, "<redacted>")
  })

  it("toJSON serializes the redacted placeholder", () => {
    const redacted = Redacted.make("redacted")
    Assert.strictEquals(JSON.stringify(redacted), "\"<redacted>\"")
  })

  it("label appears in redacted output and wipe errors", () => {
    const redacted = Redacted.make("redacted", { label: "MY_LABEL" })
    Assert.strictEquals(redacted.label, "MY_LABEL")
    Assert.strictEquals(redacted.toString(), "<redacted:MY_LABEL>")
    Assert.strictEquals(JSON.stringify(redacted), `"<redacted:MY_LABEL>"`)

    Assert.isTrue(Redacted.wipeUnsafe(redacted))
    Assert.strictEquals(
      Assert.throws(() => Redacted.value(redacted), Error).message,
      "Unable to get redacted value with label: \"MY_LABEL\""
    )
  })

  it("wipeUnsafe removes access to the protected value", () => {
    const redacted = Redacted.make("redacted")
    Assert.isTrue(Redacted.wipeUnsafe(redacted))
    Assert.strictEquals(Assert.throws(() => Redacted.value(redacted), Error).message, "Unable to get redacted value")
  })

  it("Equal compares the protected values of two Redacted values", () => {
    Assert.isTrue(Equal.equals(Redacted.make(1), Redacted.make(1)))
    Assert.isFalse(Equal.equals(Redacted.make(1), Redacted.make(2)))
  })

  it("Hash is derived from the protected value", () => {
    Assert.strictEquals(Hash.hash(Redacted.make(1)), Hash.hash(Redacted.make(1)))
    Assert.isTrue(Hash.hash(Redacted.make(1)) !== Hash.hash(Redacted.make(2)))
  })
})
