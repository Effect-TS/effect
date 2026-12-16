import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { Locator } from "effect/ui/testing"

const el = (
  tag: string,
  attrs: Record<string, string> = {},
  ...children: ReadonlyArray<Locator.Node>
): Locator.Node => ({ tag, attrs, children })

const ids = (root: Locator.Node, locator: Locator.Locator) => Locator.all(root, locator).map((node) => node.attrs?.id)

describe("Locator", () => {
  it("className matches one token of class, attr matches the whole value", () => {
    const tree = el(
      "ul",
      {},
      el("li", { id: "a", class: "row" }),
      el("li", { id: "b", class: " selected\trow" }),
      el("li", { id: "c", class: "rows" }),
      el("li", { id: "d", class: "row\u00a0selected" })
    )
    Assert.equals(ids(tree, Locator.className("row")), ["a", "b"])
    Assert.equals(ids(tree, Locator.className("")), [])
    Assert.equals(ids(tree, Locator.attr("class", "row")), ["a"])
    Assert.strictEquals(Locator.className("row").description, ".row")
  })

  it("attr matches a RegExp value and only own attributes", () => {
    const tree = el(
      "ul",
      {},
      el("li", { id: "row-1" }),
      el("li", { id: "item-row-2" })
    )
    const locator = Locator.attr("id", /^row-/)
    Assert.equals(ids(tree, locator), ["row-1"])
    Assert.strictEquals(locator.description, "[id=/^row-/]")
    Assert.equals(Locator.all(tree, Locator.attr("constructor")), [])
  })

  it("and with not translates li.row:not(.selected) button", () => {
    const row = (id: string, className: string) => el("li", { class: className }, el("span", {}, el("button", { id })))
    const tree = el(
      "ul",
      {},
      row("a", "row selected"),
      row("b", "row"),
      el("div", { class: "row" }, el("button", { id: "c" }))
    )
    const unselectedRow = Locator.and(
      Locator.tag("li"),
      Locator.className("row"),
      Locator.not(Locator.className("selected"))
    )
    Assert.equals(ids(tree, Locator.inside(unselectedRow, Locator.tag("button"))), ["b"])
    Assert.strictEquals(unselectedRow.description, "<li> and .row and not .selected")
  })

  it("locators pipe through and, not and inside, made ones included", () => {
    const tree = el(
      "form",
      { id: "form" },
      el("button", { id: "a", class: "primary" }),
      el("button", { id: "b", class: "primary selected" })
    )
    const mine = Locator.make(
      "mine",
      (root) => Locator.elements(root).filter((node) => node.attrs?.id === "form")
    )
    const button = Locator.tag("button").pipe(
      Locator.and(Locator.className("primary")),
      Locator.and(Locator.not(Locator.className("selected"))),
      Locator.inside(mine)
    )
    Assert.equals(ids(tree, button), ["a"])
    Assert.equals(ids(tree, mine.pipe(Locator.not)), ["a", "b"])
  })
})
