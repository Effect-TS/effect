import { describe, it } from "@effect/vitest"
import { pipe, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"

describe("UiSchema", () => {
  describe("TaggedEnum", () => {
    const Shape = UiSchema.TaggedEnum({
      Circle: { radius: Schema.Number.check(Schema.isGreaterThan(0)) },
      Rect: { width: Schema.Number, height: Schema.FiniteFromString },
      Empty: {}
    }).annotate({ title: "Shape" })

    it("constructors only add _tag", () => {
      Assert.equals(Shape.Circle({ radius: -1 }), {
        _tag: "Circle",
        radius: -1
      })
      Assert.equals(Shape.Empty(), { _tag: "Empty" })
    })

    it("is checks only _tag", () => {
      Assert.isTrue(Shape.is("Circle")({ _tag: "Circle" }))
      Assert.isFalse(Shape.is("Circle")(Shape.Empty()))
      Assert.isFalse(Shape.is("Circle")(null))
    })

    it("match supports data-first and data-last", () => {
      const cases = {
        Circle: () => "circle",
        Rect: () => "rect",
        Empty: () => "empty"
      }
      Assert.strictEquals(
        Shape.match(Shape.Rect({ width: 1, height: 2 }), cases),
        "rect"
      )
      Assert.strictEquals(pipe(Shape.Empty(), Shape.match(cases)), "empty")
    })

    it("decodes as a tagged union", () => {
      Assert.equals(
        Schema.decodeUnknownSync(Shape)({
          _tag: "Rect",
          width: 1,
          height: "2"
        }),
        Shape.Rect({ width: 1, height: 2 })
      )
      Assert.strictEquals(Shape.ast.annotations?.title, "Shape")
      Assert.strictEquals(
        Shape.cases.Rect.fields.height,
        Schema.FiniteFromString
      )
    })

    it("throws when a case declares its own _tag", () => {
      Assert.includes(
        Assert.throws(() => UiSchema.TaggedEnum({ A: { _tag: Schema.Literal("B") } } as any), Error).message,
        "Case A can't declare _tag"
      )
    })

    it("numeric keys become string tags", () => {
      const Code = UiSchema.TaggedEnum({ 404: {}, Ok: {} })
      Assert.equals(Code[404](), { _tag: "404" })
      Assert.isTrue(
        Code.is("404")(Schema.decodeUnknownSync(Code)({ _tag: "404" }))
      )
    })
  })
})
