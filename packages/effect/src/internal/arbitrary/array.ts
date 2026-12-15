import * as Effect from "../../Effect.ts"
import * as InternalArray from "../array.ts"
import { done } from "../core.ts"
import * as Model from "./model.ts"

/** @internal */
export interface Shape {
  readonly fixedCount: number
  readonly optionalCount: number
  readonly repeatCount: number
  readonly tailCount: number
  readonly minimum: number
}

interface Edit<A> {
  readonly _tag: "Edit"
  readonly children: ReadonlyArray<Model.Retained<A>>
  readonly elementStart: number
}

/** @internal */
export function edits<A>(
  children: ReadonlyArray<Model.Retained<A>>,
  minimum: number,
  elementStart = 0,
  tuple?: Shape
): Model.ShrinkPull<Edit<A> | Model.Discarded> {
  const fixed = tuple?.fixedCount ?? 0
  const repeatEnd = children.length - (tuple?.tailCount ?? 0)
  // Only trailing optional fields can disappear, and only once the rest is empty.
  const required = fixed - (tuple?.optionalCount ?? 0)
  let removableOptional = children.length <= fixed ? children.length - Math.max(required, minimum) : 0
  let index = 0
  let removable: number | undefined
  let itemShrinks: Model.ShrinkPull<Model.Retained<A> | Model.Discarded> | undefined
  // Adapt fast-check v4.9.0's ArrayArbitrary (MIT): remove progressively smaller prefixes,
  // shrink the head, then visit the tail. The index loop avoids recursive slice traversal.
  // Unlike a suffix-local minimum, the whole-array minimum lets us remove interior elements
  // even when a retained prefix already accounts for part of the required length.
  // https://github.com/dubzzz/fast-check/blob/v4.9.0/packages/fast-check/src/arbitrary/_internals/ArrayArbitrary.ts
  return Effect.gen(function*() {
    if (removableOptional > 0) {
      const count = removableOptional
      removableOptional = Math.floor(count / 2)
      return { _tag: "Edit", children: children.slice(0, -count), elementStart: 0 } as const
    }
    while (index < children.length) {
      removable ??= index >= fixed && index < repeatEnd
        ? Math.min(repeatEnd - index, children.length - minimum)
        : 0
      if (removable > 0) {
        const count = removable
        removable = Math.floor(count / 2)
        return {
          _tag: "Edit",
          children: children.slice(0, index).concat(children.slice(index + count)),
          elementStart: 0
        } as const
      }
      if (index >= elementStart) itemShrinks ??= children[index].shrinks?.()
      if (itemShrinks !== undefined) {
        const item = yield* Model.pullNext(itemShrinks)
        if (item !== undefined) {
          if (item._tag === "Discarded") return item
          return {
            _tag: "Edit",
            children: InternalArray.replaceAt(children, index, item),
            elementStart: index
          } as const
        }
        itemShrinks = undefined
      }
      index++
      removable = undefined
    }
    return yield* done()
  })
}

/** @internal */
export function sample<A>(
  children: ReadonlyArray<Model.Sample<A>>,
  shape: Shape,
  shrinks = true
): Model.Sample<Array<A>> {
  const value = children.map((child) => child.value)
  if (!shrinks) return Model.makeSample(value)
  if (children.length <= shape.minimum || shape.repeatCount === 0 && shape.optionalCount === 0) {
    return Model.productSample(children, (children) => children.map((child) => child.value))
  }
  const shrink = (items: ReadonlyArray<Model.Retained<A>>, start = 0): Model.ShrinkPull<Model.Attempt<Array<A>>> =>
    Effect.map(edits(items, shape.minimum, start, shape), (edit) =>
      edit._tag === "Discarded"
        ? edit
        : Model.makeSample(edit.children.map((child) => child.value), shrink(edit.children, edit.elementStart)))
  return Model.makeSampleWithLazyShrinks(value, () => shrink(children.map(Model.retain)))
}
