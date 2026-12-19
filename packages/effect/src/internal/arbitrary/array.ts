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

/** @internal */
export function shrinkEdits<A, B>(
  children: ReadonlyArray<Model.Retained<A>>,
  minimum: number,
  onEdit: (children: Array<Model.Retained<A>>, elementStart: number) => Model.Attempt<B>,
  elementStart = 0,
  tuple?: Shape
): Model.ShrinkPull<Model.Attempt<B>> {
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
  const loop = (): Model.ShrinkPull<Model.Attempt<B>> =>
    Effect.suspend(() => {
      if (removableOptional > 0) {
        const count = removableOptional
        removableOptional = Math.floor(count / 2)
        return Effect.succeed(onEdit(children.slice(0, -count), 0))
      }
      while (index < children.length) {
        removable ??= index >= fixed && index < repeatEnd
          ? Math.min(repeatEnd - index, children.length - minimum)
          : 0
        if (removable > 0) {
          const count = removable
          removable = Math.floor(count / 2)
          return Effect.succeed(onEdit(children.slice(0, index).concat(children.slice(index + count)), 0))
        }
        if (index >= elementStart) itemShrinks ??= children[index].shrinks?.()
        if (itemShrinks !== undefined) {
          return Effect.matchCauseEffect(itemShrinks, {
            onFailure: Model.onTypedFailure(() => {
              itemShrinks = undefined
              removable = undefined
              index++
              return loop()
            }),
            onSuccess: (item) =>
              Effect.succeed(
                item._tag === "Discarded" ? item : onEdit(InternalArray.replaceAt(children, index, item), index)
              )
          })
        }
        index++
        removable = undefined
      }
      return done()
    })
  return loop()
}

function values<A>(children: ReadonlyArray<{ readonly value: A }>): Array<A> {
  return children.map((child) => child.value)
}

/** @internal */
export function sample<A>(
  children: ReadonlyArray<Model.Sample<A>>,
  shape: Shape,
  shrinks = true
): Model.Sample<Array<A>> {
  if (!shrinks) return Model.makeSample(values(children))
  if (children.length <= shape.minimum || shape.repeatCount === 0 && shape.optionalCount === 0) {
    return Model.productSample(children, values<A>)
  }
  const shrink = (items: ReadonlyArray<Model.Retained<A>>, start = 0): Model.ShrinkPull<Model.Attempt<Array<A>>> =>
    shrinkEdits(
      items,
      shape.minimum,
      (next, nextStart) => Model.makeSample(values(next), shrink(next, nextStart)),
      start,
      shape
    )
  return Model.makeSampleWithLazyShrinks(values(children), () => shrink(children.map(Model.retain)))
}
