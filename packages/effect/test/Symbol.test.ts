import * as Symbol_ from "effect/Symbol"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("Symbol", () => {
  describe("isSymbol", () => {
    it("returns true for primitive symbols created with Symbol()", () => {
      Assert.isTrue(Symbol_.isSymbol(Symbol()))
    })

    it("returns true for global registry symbols created with Symbol.for()", () => {
      Assert.isTrue(Symbol_.isSymbol(Symbol.for("test")))
    })

    it("returns true for well-known primitive symbols", () => {
      Assert.isTrue(Symbol_.isSymbol(Symbol.iterator))
      Assert.isTrue(Symbol_.isSymbol(Symbol.hasInstance))
      Assert.isTrue(Symbol_.isSymbol(Symbol.toPrimitive))
    })

    it("returns false for strings", () => {
      Assert.isFalse(Symbol_.isSymbol("symbol"))
      Assert.isFalse(Symbol_.isSymbol(""))
    })

    it("returns false for numbers", () => {
      Assert.isFalse(Symbol_.isSymbol(0))
      Assert.isFalse(Symbol_.isSymbol(NaN))
    })

    it("returns false for booleans", () => {
      Assert.isFalse(Symbol_.isSymbol(true))
      Assert.isFalse(Symbol_.isSymbol(false))
    })

    it("returns false for null and undefined", () => {
      Assert.isFalse(Symbol_.isSymbol(null))
      Assert.isFalse(Symbol_.isSymbol(undefined))
    })

    it("returns false for objects and arrays", () => {
      Assert.isFalse(Symbol_.isSymbol({}))
      Assert.isFalse(Symbol_.isSymbol([]))
    })

    it("returns false for functions", () => {
      Assert.isFalse(Symbol_.isSymbol(() => {}))
    })
  })
})
