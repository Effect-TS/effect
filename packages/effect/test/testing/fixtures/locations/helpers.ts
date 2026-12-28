// A module of helpers that declare tests for the files that call them
import { Effect } from "effect"
import { Test } from "effect/testing"

export const testOf = (label: string) => Test.test(label)(Effect.void)
