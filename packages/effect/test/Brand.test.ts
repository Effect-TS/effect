import { describe, it } from "@effect/vitest"
import { Brand, Result, Schema } from "effect"
import { Assert } from "effect/testing"

function assertSuccess<T extends Brand.Brand<any>>(ctor: Brand.Constructor<T>, value: Brand.Brand.Unbranded<T>) {
  Assert.success(ctor.result(value), value as T)
}

function assertFailure<T extends Brand.Brand<any>>(
  ctor: Brand.Constructor<T>,
  value: Brand.Brand.Unbranded<T>,
  message: string
) {
  Assert.failure(ctor.result(value).pipe(Result.mapError((e) => e.message)), message)
}

describe("Brand", () => {
  it("formats validation failures as BrandError", () => {
    type Int = number & Brand.Brand<"Int">
    const Int = Brand.check<Int>(Schema.isInt())
    const result = Int.result(1.1)
    Assert.isFailure(result)
    Assert.strictEquals(String(result.failure), "BrandError(Expected an integer)")
  })

  it("creates nominal brands without runtime validation", () => {
    type MyNumber = number & Brand.Brand<"MyNumber">
    const MyNumber = Brand.nominal<MyNumber>()

    Assert.strictEquals(MyNumber(1), 1)
    Assert.strictEquals(MyNumber(1.1), 1.1)
    Assert.strictEquals(MyNumber(-1), -1)

    Assert.isTrue(MyNumber.is(1))
    Assert.isTrue(MyNumber.is(1.1))
    Assert.isTrue(MyNumber.is(-1))

    Assert.some(MyNumber.option(1), 1 as MyNumber)
    Assert.some(MyNumber.option(1.1), 1.1 as MyNumber)
    Assert.some(MyNumber.option(-1), -1 as MyNumber)

    assertSuccess(MyNumber, 1)
    assertSuccess(MyNumber, 1.1)
    assertSuccess(MyNumber, -1)
  })

  it("validates custom predicates created with make", () => {
    type Int = number & Brand.Brand<"Int">
    const Int = Brand.make<Int>(
      (n) => Number.isInteger(n) || `Expected ${n} to be an integer`
    )

    Assert.strictEquals(Int(1), 1)
    Assert.throws(() => Int(1.1))
    Assert.strictEquals(Int(-1), -1)

    Assert.isTrue(Int.is(1))
    Assert.isFalse(Int.is(1.1))
    Assert.isTrue(Int.is(-1))

    Assert.some(Int.option(1), 1 as Int)
    Assert.isNone(Int.option(1.1))
    Assert.some(Int.option(-1), -1 as Int)

    assertSuccess(Int, 1)
    assertFailure(Int, 1.1, "Expected 1.1 to be an integer")
    assertSuccess(Int, -1)
  })

  describe("check", () => {
    it("validates a single schema check", () => {
      type Int = number & Brand.Brand<"Int">
      const Int = Brand.check<Int>(Schema.isInt())

      Assert.strictEquals(Int(1), 1)
      Assert.throws(() => Int(1.1))
      Assert.strictEquals(Int(-1), -1)

      Assert.isTrue(Int.is(1))
      Assert.isFalse(Int.is(1.1))
      Assert.isTrue(Int.is(-1))

      Assert.some(Int.option(1), 1 as Int)
      Assert.isNone(Int.option(1.1))
      Assert.some(Int.option(-1), -1 as Int)

      assertSuccess(Int, 1)
      assertFailure(Int, 1.1, "Expected an integer")
      assertSuccess(Int, -1)
    })

    it("accumulates failures from multiple schema checks", () => {
      type PositiveInt = number & Brand.Brand<"PositiveInt">
      const PositiveInt = Brand.check<PositiveInt>(Schema.isInt(), Schema.isGreaterThan(0))

      assertSuccess(PositiveInt, 1)
      assertFailure(PositiveInt, 1.1, "Expected an integer")
      assertFailure(PositiveInt, -1, "Expected a value greater than 0")
      assertFailure(
        PositiveInt,
        -1.1,
        `Expected an integer
Expected a value greater than 0`
      )
    })

    it("stops after an aborted failed schema check", () => {
      type PositiveInt = number & Brand.Brand<"PositiveInt">
      const PositiveInt = Brand.check<PositiveInt>(
        Schema.isInt().abort(), // abort the first check
        Schema.isGreaterThan(0)
      )

      assertSuccess(PositiveInt, 1)
      assertFailure(PositiveInt, 1.1, "Expected an integer")
      assertFailure(PositiveInt, -1, "Expected a value greater than 0")
      assertFailure(PositiveInt, -1.1, `Expected an integer`)
    })
  })

  it("combines existing brand constructors with all", () => {
    type Int = number & Brand.Brand<"Int">
    const Int = Brand.check<Int>(Schema.isInt())

    type Positive = number & Brand.Brand<"Positive">
    const Positive = Brand.check<Positive>(Schema.isGreaterThan(0))

    const PositiveInt = Brand.all(Int, Positive)

    Assert.strictEquals(PositiveInt(1), 1)
    Assert.throws(() => PositiveInt(1.1))
    Assert.throws(() => PositiveInt(-1))

    Assert.isTrue(PositiveInt.is(1))
    Assert.isFalse(PositiveInt.is(1.1))
    Assert.isFalse(PositiveInt.is(-1))

    Assert.some(PositiveInt.option(1), 1 as any)
    Assert.isNone(PositiveInt.option(1.1))
    Assert.isNone(PositiveInt.option(-1))

    assertSuccess(PositiveInt, 1)
    assertFailure(PositiveInt, 1.1, "Expected an integer")
    assertFailure(
      PositiveInt,
      -1.1,
      `Expected an integer
Expected a value greater than 0`
    )
  })
})
