import { Effect } from "effect"
import { Test } from "effect/testing"

export const declare = (name: string) => Test.test(name)(Effect.void)
