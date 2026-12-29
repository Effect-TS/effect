import { describe, expect, it, vi } from "vitest"

vi.mock("@nativescript/core", () => ({ Dialogs: { action: vi.fn() } }))

import { collectSelectOptions, selectedIndex, type SelectTree } from "@effect/ui-nativescript/internal/select"

interface N {
  readonly tag: string
  readonly attrs?: Record<string, unknown>
  readonly text?: string
  readonly children?: ReadonlyArray<N>
}

const tree: SelectTree<N> = {
  childrenOf: (n) => n.children ?? [],
  tagOf: (n) => n.tag,
  textOf: (n) => n.text ?? "",
  attrOf: (n, name) => n.attrs?.[name]
}

describe("select options", () => {
  const select: N = {
    tag: "select",
    children: [
      { tag: "option", attrs: { value: "a" }, text: "  Apple " },
      {
        tag: "optgroup",
        attrs: { disabled: "" },
        children: [{ tag: "option", attrs: { value: "b" }, text: "Banana" }]
      },
      { tag: "option", text: "Cherry", attrs: { selected: "" } }
    ]
  }

  it("flattens optgroups, inherits disabled, and defaults value to the label", () => {
    expect(collectSelectOptions(select, tree)).toEqual([
      { value: "a", label: "Apple", disabled: false, selected: false },
      { value: "b", label: "Banana", disabled: true, selected: false },
      { value: "Cherry", label: "Cherry", disabled: false, selected: true }
    ])
  })

  it("picks the matching value, else the last selected option, else the first enabled one", () => {
    const opts = collectSelectOptions(select, tree)
    expect(selectedIndex(opts, "b")).toBe(1)
    expect(selectedIndex(opts, "zzz")).toBe(2)
    expect(selectedIndex(opts.map((o) => ({ ...o, selected: false })), undefined)).toBe(0)
    expect(selectedIndex([], undefined)).toBe(-1)
  })
})
