import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Menu, type MenuProps } from "effect/ui/kit"
import { Story } from "effect/ui/testing"

const items = [
  { value: "undo", label: "Undo", disabled: true },
  { value: "copy", label: "Copy" },
  { value: "paste", label: "Paste" }
]

const parent = {
  open: true,
  active: "more",
  reason: null,
  rtl: false,
  orientation: "vertical" as const,
  disabled: false,
  topLayer: true,
  disabledItems: []
}

const hoverOpen = (story: Story.Steps<typeof Menu>) => {
  story.send({ _tag: "EnteredTrigger", key: "submenu", triggerId: null, delay: 100, closeDelay: 200 })
  story.resolve(story.pending[0].command, { _tag: "CompletedWaitBeforeHoverOpen" } as never)
    .emitted({ _tag: "RequestedOpen", reason: "trigger-hover", triggerId: null })
  story.resolve(story.pending[0].command, { _tag: "CompletedWaitBeforeStickExpires" } as never)
  story.props({ ...story.current.props, open: true })
    .send({ _tag: "ShowedPopup" })
  assert.isNull(story.model.active)
  assert.strictEqual(story.model.openMethod, "mouse")
  return story
}

describe("Menu update", () => {
  it.effect("the parent's opening arrow enters a hover-opened submenu without reopening it or closing on a pending hover timeout", () =>
    Effect.gen(function*() {
      for (
        const [orientation, rtl, key] of [
          ["vertical", false, "ArrowRight"],
          ["vertical", true, "ArrowLeft"],
          ["horizontal", false, "ArrowDown"],
          ["horizontal", true, "ArrowDown"]
        ] as const
      ) {
        const story = yield* Story.make(Menu, { open: false, items, parentItem: "more" })
        story.shared(Menu, { ...parent, orientation, rtl })
        hoverOpen(story).send({ _tag: "LeftHoverArea" })
        const close = story.pending[0].command
        story.send({ _tag: "PressedSubmenuTriggerKey", key })
          .emitted({ _tag: "Highlighted", value: "copy", reason: "keyboard" })
        assert.deepInclude(story.model, {
          active: "copy",
          activeByKey: true,
          openMethod: "keyboard",
          reason: "list-navigation"
        })
        story.resolve(close, { _tag: "CompletedWaitBeforeHoverClose" } as never)
          .send({ _tag: "LeftHoverArea" })
          .expectNone()
        assert.isEmpty(story.current.emitted)
      }
    }))

  it.effect("keeps Enter, Space, other keys and disabled hover-opened submenus unchanged", () =>
    Effect.gen(function*() {
      for (const key of ["Enter", " ", "ArrowLeft", "ArrowUp", "Home"]) {
        const story = yield* Story.make(Menu, { open: false, items, parentItem: "more" })
        story.shared(Menu, parent)
        hoverOpen(story)
        const before = story.model
        story.send({ _tag: "PressedSubmenuTriggerKey", key }).expectNone()
        assert.deepStrictEqual(story.model, before)
      }
      for (const off of ["menu", "parent", "trigger"] as const) {
        const props: MenuProps = { open: false, items, parentItem: "more" }
        const story = yield* Story.make(Menu, props)
        story.shared(Menu, parent)
        hoverOpen(story)
        story.props({ ...props, open: true, disabled: off === "menu" })
          .shared(Menu, {
            ...parent,
            disabled: off === "parent",
            disabledItems: off === "trigger" ? ["more"] : []
          })
        const before = story.model
        story.send({ _tag: "PressedSubmenuTriggerKey", key: "ArrowRight" }).expectNone()
        assert.deepStrictEqual(story.model, before)
      }
    }))

  it.effect("uses the same first enabled item and empty or all-disabled fallback as a closed submenu", () =>
    Effect.gen(function*() {
      for (const [entries, expected] of [[items, "copy"], [[], null], [[items[0]], "undo"]] as const) {
        for (const hovered of [false, true]) {
          const story = yield* Story.make(Menu, { open: false, items: entries, parentItem: "more" })
          story.shared(Menu, parent)
          if (hovered) hoverOpen(story)
          story.send({ _tag: "PressedSubmenuTriggerKey", key: "ArrowRight" })
          if (expected !== null) {
            story.emitted({ _tag: "Highlighted", value: expected, reason: hovered ? "keyboard" : "none" })
          }
          if (!hovered) story.emitted({ _tag: "RequestedOpen", reason: "list-navigation", triggerId: null })
          assert.strictEqual(story.model.active, expected)
          assert.isTrue(story.model.activeByKey)
          story.expectNone()
        }
      }
    }))
})
