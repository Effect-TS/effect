import { describe, expect, it, vi } from "vitest"

vi.mock("@nativescript/core", () => ({
  CSSType: () => (cls: unknown) => cls,
  Application: {
    getRootView: () => undefined,
    systemAppearance: () => "light"
  },
  Frame: { topmost: () => undefined }
}))

vi.mock("@triniwiz/nativescript-masonkit", () => ({
  Div: class {
    readonly style: Record<string, unknown> = {}
    readonly nativeChildren: Array<unknown> = []
    readonly listeners = new Map<string, Array<() => void>>()
    className = ""
    addChild(child: unknown) {
      this.nativeChildren.push(child)
    }
    removeChild(child: unknown) {
      const i = this.nativeChildren.indexOf(child)
      if (i >= 0) this.nativeChildren.splice(i, 1)
    }
    on(event: string, fn: () => void) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn])
    }
    emit(event: string) {
      for (const fn of this.listeners.get(event) ?? []) fn()
    }
  },
  View: class {
    readonly stub = true
  },
  A: class {
    readonly stub = true
  }
}))

import * as MasonDialog from "@effect/ui-nativescript/MasonDialog"
import { TestMasonView } from "@effect/ui-nativescript/testing"

type TestView = TestMasonView.TestMasonView

const recordingFallback = () => {
  const calls: Array<[TestView, unknown]> = []
  const presenter: MasonDialog.DialogPresenter = {
    sync: (dialog, desired) => calls.push([dialog as unknown as TestView, desired]),
    dispose: () => {},
    disposeAll: () => {}
  }
  return { presenter, calls }
}

describe("makeTopLayerPresenter", () => {
  it("shows a modal dialog inside a scrim wrapper in the layer and cancels on scrim tap", () => {
    const layer = TestMasonView.make("scroll")
    layer.visibility = "collapse"
    const presenter = MasonDialog.makeTopLayerPresenter(layer, recordingFallback().presenter)
    const dialog = TestMasonView.make("dialog")
    const onCancel = vi.fn()

    presenter.sync(dialog, "modal", { onCancel, onClose: vi.fn() })

    expect(layer.visibility).toBe("visible")
    const wrapper = layer.nativeChildren[0] as TestView
    expect(wrapper.nativeChildren).toEqual([dialog])
    expect(wrapper.style["backgroundColor"]).toBe("rgba(0, 0, 0, 0.52)")
    expect(wrapper.style["paddingTop"]).toBe(20)

    wrapper.emit("click")
    expect(onCancel).toHaveBeenCalledTimes(1)

    presenter.sync(dialog, false, { onCancel, onClose: vi.fn() })
    expect(layer.nativeChildren).toEqual([])
    expect(layer.visibility).toBe("collapse")
  })

  it("shows a popover dialog without a scrim, fills a collapsed portal box, and restores it on close", () => {
    const layer = TestMasonView.make("scroll")
    const presenter = MasonDialog.makeTopLayerPresenter(layer, recordingFallback().presenter, {
      safeAreaInsets: () => ({ top: 62, right: 0, bottom: 34, left: 0 })
    })
    const dialog = TestMasonView.make("dialog")
    dialog.style["width"] = 0
    dialog.style["height"] = 0
    dialog.style["position"] = "absolute"

    presenter.sync(dialog, "popover", { onCancel: vi.fn(), onClose: vi.fn() })
    const wrapper = layer.nativeChildren[0] as TestView
    expect(wrapper.style["backgroundColor"]).toBe("transparent")
    expect(dialog.style).toMatchObject({ top: 62, bottom: 34, left: 0, right: 0, width: "auto", height: "auto" })

    wrapper.emit("click")
    presenter.dispose(dialog)
    expect(dialog.style["width"]).toBe("unset")
    expect(dialog.style["height"]).toBe("unset")
  })

  it("hands sheets to the fallback presenter", () => {
    const layer = TestMasonView.make("scroll")
    const fallback = recordingFallback()
    const presenter = MasonDialog.makeTopLayerPresenter(layer, fallback.presenter)
    const dialog = TestMasonView.make("dialog")
    dialog["data-presentation"] = "sheet"

    presenter.sync(dialog, "modal", { onCancel: vi.fn(), onClose: vi.fn() })
    presenter.sync(dialog, false, { onCancel: vi.fn(), onClose: vi.fn() })

    expect(layer.nativeChildren).toEqual([])
    expect(fallback.calls).toEqual([
      [dialog, "modal"],
      [dialog, false]
    ])
  })
})
