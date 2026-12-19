import { describe, expect, it, vi } from "vitest"

vi.mock("@nativescript/core", () => ({
  CSSType: () => (cls: unknown) => cls,
  Color: { isValid: () => true },
  colorProperty: { setNative: Symbol("color:setNative") },
  Utils: { layout: { getDisplayDensity: () => 1 } }
}))

vi.mock("@triniwiz/nativescript-masonkit", () => {
  // Mirrors NativeScript's cascade closely enough for the width/height hint:
  // `css:x` writes lose to a local `x` write.
  const makeStyle = () => {
    const local = new Set<string>()
    const values: Record<string, unknown> = {}
    return new Proxy(values, {
      set(target, key: string, value) {
        if (key.startsWith("css:")) {
          const name = key.slice(4)
          if (local.has(name)) return true
          if (value === "unset") delete target[name]
          else target[name] = value
          target[key] = value
          return true
        }
        local.add(key)
        target[key] = value
        return true
      }
    })
  }
  class Div {
    readonly style: Record<string, unknown> = makeStyle()
    get width(): unknown {
      return this.style["width"]
    }
    set width(value: unknown) {
      this.style["width"] = value
    }
    get height(): unknown {
      return this.style["height"]
    }
    set height(value: unknown) {
      this.style["height"] = value
    }
    initNativeView() {}
    disposeNativeView() {}
  }
  return { Div }
})

import {
  buildSvgScene,
  collectSvgTree,
  createSvgElementClass,
  PATH_CLOSE,
  PATH_CUBIC,
  PATH_LINE,
  PATH_MOVE,
  setSvgTree,
  type SvgNode
} from "@effect/ui-nativescript/internal/svg"

const el = (tag: string, attrs: Record<string, string> = {}, ...children: Array<SvgNode>): SvgNode => ({
  tag,
  attrs,
  children
})

const round = (values: ReadonlyArray<number>) => values.map((v) => Math.round(v * 1000) / 1000 + 0)

const ARITY: Readonly<Record<number, number>> = { [PATH_MOVE]: 2, [PATH_LINE]: 2, [PATH_CUBIC]: 6, [PATH_CLOSE]: 0 }

const opcodes = (commands: ReadonlyArray<number>): Array<number> => {
  const ops: Array<number> = []
  for (let i = 0; i < commands.length; i += 1 + (ARITY[commands[i]!] ?? 4)) ops.push(commands[i]!)
  return ops
}

describe("buildSvgScene", () => {
  it("maps the viewBox into the box and strokes with currentColor", () => {
    const tree = el(
      "svg",
      { viewBox: "0 0 24 24", width: "20", height: "20", fill: "none" },
      el("path", { d: "M12 5v14M5 12h14", stroke: "currentColor", "stroke-width": "2" })
    )
    const scene = buildSvgScene(tree, { width: 20, height: 20 }, "#0a0c0a")
    expect(scene.shapes).toHaveLength(1)
    const [shape] = scene.shapes
    expect(shape!.fill).toBeUndefined()
    expect(shape!.stroke).toBe("#0a0c0a")
    expect(shape!.strokeWidth).toBeCloseTo(2 * (20 / 24))
    const s = 20 / 24
    expect(round(shape!.commands)).toEqual(
      round([PATH_MOVE, 12 * s, 5 * s, PATH_LINE, 12 * s, 19 * s, PATH_MOVE, 5 * s, 12 * s, PATH_LINE, 19 * s, 12 * s])
    )
  })

  it("uses black for currentColor without an inherited color, and honours a color attribute", () => {
    const tree = el("svg", {}, el("rect", { width: "4", height: "4", fill: "currentColor" }))
    expect(buildSvgScene(tree, { width: 10, height: 10 }, undefined).shapes[0]!.fill).toBe("black")

    const colored = el(
      "svg",
      {},
      el("g", { color: "red" }, el("rect", { width: "4", height: "4", fill: "currentColor" }))
    )
    expect(buildSvgScene(colored, { width: 10, height: 10 }, "blue").shapes[0]!.fill).toBe("red")
  })

  it("defaults to a black fill and no stroke", () => {
    const scene = buildSvgScene(
      el("svg", {}, el("path", { d: "M0 0L10 0L10 10Z" })),
      { width: 10, height: 10 },
      undefined
    )
    expect(scene.shapes[0]).toMatchObject({
      fill: "black",
      stroke: undefined,
      strokeWidth: 0,
      fillRule: "nonzero",
      lineCap: "butt",
      lineJoin: "miter",
      opacity: 1
    })
  })

  it("drops shapes with neither fill nor stroke", () => {
    const scene = buildSvgScene(
      el("svg", {}, el("path", { d: "M0 0L10 0", fill: "none" }), el("circle", { r: "2", fill: "transparent" })),
      { width: 10, height: 10 },
      undefined
    )
    expect(scene.shapes).toEqual([])
  })

  it("inherits presentation attributes through <g> and lets children override them", () => {
    const tree = el(
      "svg",
      {},
      el(
        "g",
        {
          fill: "red",
          stroke: "blue",
          "stroke-width": "3",
          "stroke-linecap": "round",
          "stroke-linejoin": "bevel",
          "fill-rule": "evenodd",
          "fill-opacity": "0.5",
          "stroke-opacity": "0.25",
          opacity: "0.5"
        },
        el("circle", { r: "2" }),
        el("g", { opacity: "0.5" }, el("rect", { width: "2", height: "2", fill: "green", style: "stroke: none" }))
      )
    )
    const [circle, rect] = buildSvgScene(tree, { width: 10, height: 10 }, undefined).shapes
    expect(circle).toMatchObject({
      fill: "red",
      stroke: "blue",
      strokeWidth: 3,
      lineCap: "round",
      lineJoin: "bevel",
      fillRule: "evenodd",
      fillOpacity: 0.5,
      strokeOpacity: 0.25,
      opacity: 0.5
    })
    expect(rect).toMatchObject({ fill: "green", stroke: undefined, opacity: 0.25 })
  })

  it("ignores the outer <svg> element opacity and transform (the view owns them)", () => {
    const tree = el("svg", { opacity: "0.5", transform: "scale(2)" }, el("rect", { width: "2", height: "2" }))
    const [shape] = buildSvgScene(tree, { width: 10, height: 10 }, undefined).shapes
    expect(shape!.opacity).toBe(1)
    expect(shape!.commands.slice(0, 3)).toEqual([PATH_MOVE, 0, 0])
  })

  it("applies translate, scale, rotate and matrix transforms and scales stroke widths", () => {
    const point = (transform: string) => {
      const tree = el(
        "svg",
        {},
        el("g", { transform }, el("line", { x1: "1", y1: "0", x2: "1", y2: "0", stroke: "red" }))
      )
      const shape = buildSvgScene(tree, { width: 10, height: 10 }, undefined).shapes[0]!
      return { at: round(shape.commands.slice(1, 3)), strokeWidth: shape.strokeWidth }
    }
    expect(point("translate(10, 5)").at).toEqual([11, 5])
    expect(point("translate(10)").at).toEqual([11, 0])
    expect(point("scale(2)")).toEqual({ at: [2, 0], strokeWidth: 2 })
    expect(point("scale(2 3)").at).toEqual([2, 0])
    expect(point("rotate(90)").at).toEqual([0, 1])
    expect(point("rotate(180 2 0)").at).toEqual([3, 0])
    expect(point("matrix(1 0 0 1 4 6)").at).toEqual([5, 6])
    expect(point("translate(10,0) scale(2)").at).toEqual([12, 0])
  })

  it("composes nested <g> transforms parent-first", () => {
    const tree = el(
      "svg",
      {},
      el(
        "g",
        { transform: "translate(5 0)" },
        el("g", { transform: "scale(2)" }, el("rect", { width: "1", height: "1" }))
      )
    )
    const shape = buildSvgScene(tree, { width: 10, height: 10 }, undefined).shapes[0]!
    expect(shape.commands).toEqual([PATH_MOVE, 5, 0, PATH_LINE, 7, 0, PATH_LINE, 7, 2, PATH_LINE, 5, 2, PATH_CLOSE])
  })

  it("honours preserveAspectRatio alignment, none and slice", () => {
    const rect = el("rect", { width: "10", height: "10" })
    const corner = (par: string | undefined, box: { width: number; height: number }) => {
      const attrs: Record<string, string> = { viewBox: "0 0 10 10" }
      if (par) attrs["preserveAspectRatio"] = par
      const shape = buildSvgScene(el("svg", attrs, rect), box, undefined).shapes[0]!
      // Second LINE command lands on the (10, 10) corner.
      return round([shape.commands[1]!, shape.commands[2]!, shape.commands[7]!, shape.commands[8]!])
    }
    expect(corner(undefined, { width: 40, height: 20 })).toEqual([10, 0, 30, 20])
    expect(corner("xMinYMin meet", { width: 40, height: 20 })).toEqual([0, 0, 20, 20])
    expect(corner("xMaxYMax meet", { width: 40, height: 20 })).toEqual([20, 0, 40, 20])
    expect(corner("none", { width: 40, height: 20 })).toEqual([0, 0, 40, 20])
    expect(corner("xMidYMid slice", { width: 40, height: 20 })).toEqual([0, -10, 40, 30])
  })

  it("renders nothing for an empty viewBox or an unsized box", () => {
    const rect = el("rect", { width: "1", height: "1" })
    expect(buildSvgScene(el("svg", { viewBox: "0 0 0 10" }, rect), { width: 10, height: 10 }, undefined).shapes)
      .toEqual([])
    expect(buildSvgScene(el("svg", {}, rect), { width: 0, height: 10 }, undefined).shapes).toEqual([])
  })

  it("converts circle, ellipse, rect, line, polyline and polygon to commands", () => {
    const shapes = buildSvgScene(
      el(
        "svg",
        { stroke: "black" },
        el("circle", { cx: "5", cy: "5", r: "2" }),
        el("ellipse", { cx: "5", cy: "5", rx: "3", ry: "1" }),
        el("rect", { x: "1", y: "1", width: "6", height: "4", rx: "1" }),
        el("line", { x1: "0", y1: "0", x2: "3", y2: "4" }),
        el("polyline", { points: "0,0 2,2 4,0" }),
        el("polygon", { points: "0 0 2 2 4 0" })
      ),
      { width: 10, height: 10 },
      undefined
    ).shapes
    const [circle, ellipse, rect, line, polyline, polygon] = shapes

    expect(circle!.commands.slice(0, 3)).toEqual([PATH_MOVE, 7, 5])
    expect(opcodes(circle!.commands)).toEqual([PATH_MOVE, PATH_CUBIC, PATH_CUBIC, PATH_CUBIC, PATH_CUBIC, PATH_CLOSE])
    expect(round(circle!.commands.slice(-3, -1))).toEqual([7, 5])

    expect(ellipse!.commands.slice(0, 3)).toEqual([PATH_MOVE, 8, 5])
    expect(round(ellipse!.commands.slice(8, 10))).toEqual([5, 6])

    // rx alone sets ry; the path starts after the top-left corner radius.
    expect(rect!.commands.slice(0, 6)).toEqual([PATH_MOVE, 2, 1, PATH_LINE, 6, 1])
    expect(opcodes(rect!.commands)).toEqual([
      PATH_MOVE,
      PATH_LINE,
      PATH_CUBIC,
      PATH_LINE,
      PATH_CUBIC,
      PATH_LINE,
      PATH_CUBIC,
      PATH_LINE,
      PATH_CUBIC,
      PATH_CLOSE
    ])

    expect(line).toMatchObject({ commands: [PATH_MOVE, 0, 0, PATH_LINE, 3, 4], fill: undefined, stroke: "black" })
    expect(polyline!.commands).toEqual([PATH_MOVE, 0, 0, PATH_LINE, 2, 2, PATH_LINE, 4, 0])
    expect(polygon!.commands).toEqual([PATH_MOVE, 0, 0, PATH_LINE, 2, 2, PATH_LINE, 4, 0, PATH_CLOSE])
  })

  it("skips display=\"none\", hidden, non-rendered and zero-sized elements", () => {
    const shapes = buildSvgScene(
      el(
        "svg",
        {},
        el("defs", {}, el("rect", { width: "1", height: "1" })),
        el("title", {}),
        el("g", { display: "none" }, el("rect", { width: "1", height: "1" })),
        el("rect", { width: "1", height: "1", visibility: "hidden" }),
        el("rect", { width: "0", height: "1" }),
        el("circle", { r: "0" }),
        el("rect", { width: "1", height: "1", fill: "url(#grad) orange" }),
        el("rect", { width: "1", height: "1", fill: "url(#grad)" })
      ),
      { width: 10, height: 10 },
      undefined
    ).shapes
    expect(shapes.map((s) => s.fill)).toEqual(["orange"])
  })

  it("scales stroke dash arrays and repeats odd-length ones", () => {
    const tree = el(
      "svg",
      { viewBox: "0 0 5 5" },
      el("line", { x2: "5", stroke: "red", "stroke-dasharray": "1 2 3", "stroke-dashoffset": "1" })
    )
    const shape = buildSvgScene(tree, { width: 10, height: 10 }, undefined).shapes[0]!
    expect(shape.dashArray).toEqual([2, 4, 6, 2, 4, 6])
    expect(shape.dashOffset).toBe(2)
  })

  it("maps a nested <svg> viewport through its own viewBox", () => {
    const tree = el(
      "svg",
      {},
      el(
        "svg",
        { x: "2", y: "2", width: "4", height: "4", viewBox: "0 0 2 2" },
        el("rect", { width: "1", height: "1" })
      )
    )
    const shape = buildSvgScene(tree, { width: 10, height: 10 }, undefined).shapes[0]!
    expect(shape.commands.slice(0, 3)).toEqual([PATH_MOVE, 2, 2])
    expect(shape.commands.slice(6, 9)).toEqual([PATH_LINE, 4, 4])
  })
})

describe("collectSvgTree", () => {
  it("snapshots element children and skips text and container nodes", () => {
    interface FakeNode {
      tag: string
      attrs?: Record<string, string>
      children?: Array<FakeNode>
    }
    const root: FakeNode = {
      tag: "svg",
      attrs: { viewBox: "0 0 1 1" },
      children: [{ tag: "#text" }, { tag: "g", children: [{ tag: "path", attrs: { d: "M0 0" } }] }, {
        tag: "#container"
      }]
    }
    expect(
      collectSvgTree(root, {
        tagOf: (n) => n.tag,
        attrsOf: (n) => n.attrs ?? {},
        childrenOf: (n) => n.children ?? []
      })
    ).toEqual(el("svg", { viewBox: "0 0 1 1" }, el("g", {}, el("path", { d: "M0 0" }))))
  })
})

describe("createSvgElementClass", () => {
  type SvgView = {
    style: Record<string, unknown>
    width: unknown
    height: unknown
    _svgTree?: SvgNode
  }
  const make = () => new (createSvgElementClass())() as unknown as SvgView

  it("sizes from width/height attributes at stylesheet precedence", () => {
    const view = make()
    view.width = "20"
    view.height = "50%"
    expect(view.style["css:width"]).toBe(20)
    expect(view.style["css:height"]).toBe("50%")
    expect(view.style["css:flex-shrink"]).toBe(0)
    expect(view.width).toBe(20)

    view.width = undefined
    expect(view.style["width"]).toBeUndefined()
    expect(view.style["css:flex-shrink"]).toBe("unset")
  })

  it("leaves an axis alone once a stylesheet or code sized it", () => {
    const view = make()
    view.style["css:width"] = 16
    view.width = "24"
    expect(view.style["width"]).toBe(16)

    const coded = make()
    coded.height = 30
    coded.height = "10"
    expect(coded.style["height"]).toBe(30)
  })

  it("accepts a logical tree through setSvgTree", () => {
    const view = make()
    const tree = el("svg", {}, el("rect", { width: "1", height: "1" }))
    setSvgTree(view as never, tree)
    expect(view._svgTree).toBe(tree)
  })
})
