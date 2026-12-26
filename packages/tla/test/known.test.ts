import { expect, it } from "vitest"
import { proveAll } from "../src/checker/known.ts"

const base = (value: number) => "---- MODULE KnownBase ----\nEXTENDS Integers\nValue == " + value + "\n===="
const theorem = "---- MODULE KnownTheorem ----\nEXTENDS KnownBase\nTHEOREM Value > 1 BY DEF Value\n===="
const run = async (value: number, again = false) => {
  const modules = new Map([["KnownTheorem", theorem], ["KnownBase", base(value)]])
  const [{ known, proved }] = await proveAll(new Map([["KnownTheorem", modules]]), again) as [any]
  return { known, proved }
}

it("proves a module again when anything it builds on changes, and remembers only proofs", async () => {
  expect(await run(2, true)).toEqual({ known: false, proved: true })
  expect(await run(2)).toEqual({ known: true, proved: true })
  expect(await run(1)).toEqual({ known: false, proved: false })
  expect(await run(1)).toEqual({ known: false, proved: false })
  expect(await run(3)).toEqual({ known: false, proved: true })
  expect(await run(3, true)).toEqual({ known: false, proved: true })
}, 60_000)
