import { type LayoutNode, layoutTree } from "@effect/ui-nativescript-desktop/internal/desktopLayout"
import { lightPalette, resolveDesktopStyle } from "@effect/ui-nativescript-desktop/internal/desktopStyles"
import { describe, expect, it } from "vitest"

describe("resolveDesktopStyle", () => {
  it("never lays out or paints <input type=\"hidden\">, whatever its classes", () => {
    const hidden = resolveDesktopStyle(
      "input",
      "w-full border",
      { type: "hidden", name: "haptics", value: "on" },
      lightPalette.foreground,
      false
    )
    expect(hidden).toMatchObject({ display: "none", width: 0, height: 0, borderWidth: 0, backgroundColor: undefined })
    expect(resolveDesktopStyle("input", "", { type: "HIDDEN" }, lightPalette.foreground, true).display).toBe("none")
    expect(resolveDesktopStyle("div", "flex", { hidden: "" }, lightPalette.foreground, false).display).toBe("none")

    const text = resolveDesktopStyle("input", "", { type: "text" }, lightPalette.foreground, false)
    expect(text.display).not.toBe("none")
    expect(text.height).toBe(38)
  })

  it("applies inline style declarations after the classes", () => {
    const style = resolveDesktopStyle(
      "div",
      "p-4 bg-card text-sm",
      {
        style:
          "padding:8px 12px;background-color:#ff000080;color:rgb(0, 128, 255);font-size:1.25rem;font-weight:600;text-decoration:line-through;width:100%;filter:blur(2px)"
      },
      lightPalette.foreground,
      false
    )
    expect(style).toMatchObject({
      padTop: 8,
      padRight: 12,
      padBottom: 8,
      padLeft: 12,
      fontSize: 20,
      fontWeight: "semibold",
      strikethrough: true,
      fullWidth: true
    })
    expect(style.backgroundColor).toEqual({ r: 1, g: 0, b: 0, a: 128 / 255 })
    expect(style.color).toEqual({ r: 0, g: 128 / 255, b: 1, a: 1 })
    expect(resolveDesktopStyle("div", "flex", { style: "display:none" }, lightPalette.foreground, false).display)
      .toBe("none")
  })

  it("ignores unknown classes", () => {
    const style = resolveDesktopStyle("p", "ep-task-title text-muted-foreground", {}, lightPalette.foreground, false)
    expect(style.color).toEqual(lightPalette.mutedForeground)
    expect(style.strikethrough).toBe(false)
  })
})

describe("layoutTree", () => {
  it("lays out a 3-column grid", () => {
    const gridStyle = resolveDesktopStyle("section", "grid grid-cols-3 gap-3", {}, lightPalette.foreground, false)
    const cellStyle = resolveDesktopStyle(
      "div",
      "flex flex-col gap-1 p-3 rounded-xl bg-card border border-border",
      {},
      lightPalette.foreground,
      false
    )
    const cell = (text: string): LayoutNode => ({
      tag: "div",
      isPortal: false,
      style: cellStyle,
      text,
      children: [],
      frame: { x: 0, y: 0, width: 0, height: 0 }
    })
    const root: LayoutNode = {
      tag: "section",
      isPortal: false,
      style: gridStyle,
      text: undefined,
      children: [cell("Tasks"), cell("Done"), cell("Progress")],
      frame: { x: 0, y: 0, width: 0, height: 0 }
    }
    layoutTree(root, 0, 0, 384, 80, (text, style) => ({ width: text.length * 8, height: style.fontSize * 1.4 }))
    // (384 - 2 * 12) / 3 = 120 per column.
    expect(root.children.map((child) => [child.frame.x, child.frame.width])).toEqual([[0, 120], [132, 120], [
      264,
      120
    ]])
  })
})
