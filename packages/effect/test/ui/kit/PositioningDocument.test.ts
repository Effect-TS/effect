// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Scope, Stream } from "effect"
import { Positioning } from "effect/ui/kit"
import { notWebKit, tick, visualViewport } from "./utils/document.ts"

type Rect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const rects = new Map<string, Rect>()
const lines = new Map<string, ReadonlyArray<Rect>>()
const resized = new Map<Element, () => void>()
const observed = new Set<Element>()
let delivering = false

const edgesOf = ({ height, width, x, y }: Rect) => ({
  x,
  y,
  width,
  height,
  left: x,
  top: y,
  right: x + width,
  bottom: y + height
})

const geometry = Effect.acquireRelease(
  Effect.sync(() => {
    const element = window.Element.prototype as any
    const root = document.documentElement as any
    const saved = {
      rect: element.getBoundingClientRect,
      rects: element.getClientRects,
      ResizeObserver: (window as any).ResizeObserver
    }
    ;(window as any).ResizeObserver = class {
      constructor(readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observed.add(target)
        resized.set(target, () => {
          const previous = delivering
          delivering = true
          try {
            this.callback([{ target } as any], this as any)
          } finally {
            delivering = previous
          }
        })
      }
      unobserve(target: Element) {
        observed.delete(target)
      }
      disconnect() {
        observed.clear()
      }
    }
    element.getBoundingClientRect = function(this: Element) {
      return edgesOf(rects.get(this.id) ?? { x: 0, y: 0, width: 0, height: 0 })
    }
    element.getClientRects = function(this: Element) {
      return (lines.get(this.id) ??
        [rects.get(this.id) ?? { x: 0, y: 0, width: 0, height: 0 }]).map(
          edgesOf
        )
    }
    Object.defineProperty(root, "clientWidth", {
      configurable: true,
      value: 1000
    })
    Object.defineProperty(root, "clientHeight", {
      configurable: true,
      value: 800
    })
    return () => {
      element.getBoundingClientRect = saved.rect
      element.getClientRects = saved.rects
      ;(window as any).ResizeObserver = saved.ResizeObserver
      delete root.clientWidth
      delete root.clientHeight
      rects.clear()
      lines.clear()
      resized.clear()
      observed.clear()
    }
  }),
  (restore) => Effect.sync(restore)
)

const track = Effect.fnUntraced(
  function*(
    leaveCoordinates: boolean,
    props: Positioning.PositionerOptions = {}
  ) {
    yield* geometry
    document.body.innerHTML = `<button id="anchor"></button><div id="positioner"><div id="list"></div></div>`
    rects.set("anchor", { x: 100, y: 100, width: 80, height: 20 })
    rects.set("positioner", { x: 0, y: 0, width: 120, height: 60 })
    const node = document.getElementById("positioner")!
    Object.defineProperty(node, "offsetHeight", {
      configurable: true,
      value: 60
    })
    node.style.left = "7px"
    node.style.top = "9px"
    const args = Positioning.trackArgs(props, {
      side: "bottom",
      anchorSelector: "#anchor",
      leaveCoordinates
    })
    const placements: Array<Positioning.Placement> = []
    yield* Positioning.trackPosition(node, args, Stream.never).pipe(
      Stream.runForEach((placement) => Effect.sync(() => placements.push(placement))),
      Effect.forkScoped
    )
    yield* tick
    return { node, placements }
  }
)

const sized = (element: Element, width: number, height: number) => {
  for (const name of ["offsetWidth", "clientWidth"]) {
    Object.defineProperty(element, name, { configurable: true, value: width })
  }
  for (const name of ["offsetHeight", "clientHeight"]) {
    Object.defineProperty(element, name, { configurable: true, value: height })
  }
}

describe("trackPosition in a document", { concurrent: false }, () => {
  it.effect("in place, it places in the scaled card's own coordinates and re-places when the card resizes", () =>
    Effect.gen(function*() {
      yield* geometry
      document.body.innerHTML =
        `<div id="card" style="position:relative;overflow:hidden"><button id="anchor"></button><div id="positioner" style="position:absolute"></div></div>`
      // The card at (50.5, 20) is scaled by 2, so it is 300 by `height` inside.
      const card = document.getElementById("card")!
      const resize = (height: number) => {
        rects.set("card", { x: 50.5, y: 20, width: 600, height: height * 2 })
        sized(card, 300, height)
      }
      resize(200)
      rects.set("anchor", { x: 150, y: 200.6, width: 160, height: 40 })
      rects.set("positioner", { x: 0, y: 0, width: 240, height: 120 })
      const node = document.getElementById("positioner")!
      sized(node, 120, 60)
      const args = Positioning.trackArgs({ topLayer: false }, {
        side: "bottom",
        anchorSelector: "#anchor"
      })
      const placements: Array<Positioning.Placement> = []
      yield* Positioning.trackPosition(node, args, Stream.never).pipe(
        Stream.runForEach((placement) => Effect.sync(() => placements.push(placement))),
        Effect.forkScoped
      )
      yield* tick
      assert.strictEqual(placements.at(-1)?.side, "bottom")
      // Viewport edges snap to whole pixels: 50.5 + 29.75 * 2 = 110, 20 + 110.5 * 2 = 241.
      assert.strictEqual(node.style.left, "29.75px")
      assert.strictEqual(node.style.top, "110.5px")
      assert.strictEqual(node.style.getPropertyValue("--anchor-width"), "80px")
      // Shrunk, the card leaves no room below, so the popup flips above.
      resize(130)
      resized.get(card)!()
      yield* tick
      assert.strictEqual(placements.at(-1)?.side, "top")
      assert.strictEqual(node.style.top, "30.5px")
    }).pipe(Effect.scoped))

  it.effect("with leaveCoordinates, it leaves left and top to the caller and still writes the variables", () =>
    Effect.gen(function*() {
      const { node, placements } = yield* track(true)
      assert.strictEqual(node.style.left, "7px")
      assert.strictEqual(node.style.top, "9px")
      assert.strictEqual(node.style.getPropertyValue("--anchor-width"), "80px")
      assert.notStrictEqual(
        node.style.getPropertyValue("--available-height"),
        ""
      )
      assert.strictEqual(placements[0]?.side, "bottom")
    }).pipe(Effect.scoped))

  it.effect("without it, it writes left and top", () =>
    Effect.gen(function*() {
      const { node } = yield* track(false)
      assert.strictEqual(node.style.left, "140px")
      assert.strictEqual(node.style.top, "120px")
    }).pipe(Effect.scoped))

  it.effect("flips a height-capped popup on its own resize without a ResizeObserver loop", () =>
    Effect.gen(function*() {
      const { node, placements } = yield* track(false)
      const anchor = document.getElementById("anchor")!
      Object.defineProperty(document.documentElement, "clientHeight", {
        configurable: true,
        value: 370
      })
      rects.set("anchor", { x: 100, y: 200, width: 80, height: 20 })
      sized(node, 120, 40)
      resized.get(anchor)!()
      yield* tick
      assert.strictEqual(placements.at(-1)?.side, "bottom")
      assert.strictEqual(node.style.top, "220px")

      // Simulate CSS capping the height and text wrapping during the second positioning pass.
      const setProperty = node.style.setProperty.bind(node.style)
      let desiredHeight = 180
      let wrapBack = true
      const resizeTo = (height: number) => {
        if (height === node.offsetHeight) return
        sized(node, 120, height)
        if (delivering && observed.has(node)) {
          throw new Error("ResizeObserver loop completed with undelivered notifications.")
        }
      }
      node.style.setProperty = (name: string, value: string, priority?: string) => {
        setProperty(name, value, priority)
        if (name === "--available-height") resizeTo(Math.min(desiredHeight, parseFloat(value)))
        else if (name === "top" && value === "20px" && wrapBack) {
          wrapBack = false
          desiredHeight = 155
          resizeTo(155)
        }
      }

      const { cancelAnimationFrame, requestAnimationFrame } = window
      let frame: FrameRequestCallback | null = null
      window.requestAnimationFrame = (callback) => ((frame = callback), 1)
      window.cancelAnimationFrame = () => {
        frame = null
      }
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          window.requestAnimationFrame = requestAnimationFrame
          window.cancelAnimationFrame = cancelAnimationFrame
        })
      )
      const flush = () => {
        assert.isNotNull(frame)
        const callback = frame!
        frame = null
        callback(0)
      }

      // Flipping raises the height from 155px to 180px; wrapping then reduces it to 155px.
      sized(node, 120, 155)
      resized.get(node)!()
      assert.strictEqual(node.style.top, "20px")
      yield* tick
      assert.strictEqual(placements.at(-1)?.side, "top")

      // The next resize notification must account for wrapping during the previous update.
      flush()
      resized.get(node)!()
      assert.strictEqual(node.style.top, "45px")
      flush()
      resized.get(node)!()
      assert.isNull(frame)

      rects.set("anchor", { x: 100, y: 210, width: 80, height: 20 })
      resized.get(anchor)!()
      assert.strictEqual(node.style.top, "55px")
    }).pipe(Effect.scoped))

  it.effect("with keepSide, a popup capped by the space it's given settles on the side it fits, and stays there as it shrinks", () =>
    Effect.gen(function*() {
      yield* geometry
      document.body.innerHTML = `<button id="anchor"></button><div id="positioner"></div>`
      const node = document.getElementById("positioner")!
      let rows = 40
      let cap = 80
      // Uncapped until the first pass writes the space, as `min(80px, var(--available-height))` is.
      Object.defineProperty(node, "offsetHeight", {
        get: () => Math.min(rows * 30, node.style.getPropertyValue("--available-height") === "" ? Infinity : cap)
      })
      rects.set("anchor", { x: 100, y: 650, width: 80, height: 20 })
      const args = Positioning.trackArgs({}, { side: "bottom", anchorSelector: "#anchor", keepSide: true })
      const placements: Array<Positioning.Placement> = []
      yield* Positioning.trackPosition(node, args, Stream.never).pipe(
        Stream.runForEach((placement) => Effect.sync(() => placements.push(placement))),
        Effect.forkScoped
      )
      yield* tick
      assert.strictEqual(placements.at(-1)?.side, "bottom")
      const resize = (height: number, count: number) => {
        cap = height
        rows = count
        window.dispatchEvent(new Event("resize"))
        return Effect.map(tick, () => placements.at(-1)?.side)
      }
      assert.strictEqual(yield* resize(300, 40), "top")
      assert.strictEqual(yield* resize(300, 1), "top")
    }).pipe(Effect.scoped))

  it.effect("a popup above or left of its anchor is placed by the edge that faces it while it can transition", () =>
    Effect.gen(function*() {
      // A size or a place that transitions then moves the far edge, and the near one stays at the anchor.
      const cases = [
        { side: "top", y: 400, near: ["bottom", "calc(100% - 395px)"], other: "top" },
        { side: "left", y: 400, near: ["right", "calc(100% - 295px)"], other: "left" },
        { side: "bottom", y: 400, near: ["top", "425px"], other: "bottom" },
        { side: "right", y: 400, near: ["left", "385px"], other: "right" }
      ] as const
      for (const { near: [edge, value], other, side, y } of cases) {
        yield* Effect.gen(function*() {
          const { node } = yield* track(false, { side, sideOffset: 5 })
          sized(node, 120, 60)
          rects.set("anchor", { x: 300, y, width: 80, height: 20 })
          node.style.transitionDuration = "0s, 200ms"
          window.dispatchEvent(new Event("resize"))
          assert.strictEqual(node.style.getPropertyValue(edge), value, side)
          assert.strictEqual(node.style.getPropertyValue(other), "", side)
          node.style.transitionDuration = "0s"
          window.dispatchEvent(new Event("resize"))
          assert.match(node.style.left + node.style.top, /^[\d.]+px[\d.]+px$/, side)
          assert.strictEqual(node.style.right + node.style.bottom, "", side)
        }).pipe(Effect.scoped)
      }
    }))

  it.effect("a popup stays where it was once its anchor has left the page, and reports it hidden", () =>
    Effect.gen(function*() {
      const { node, placements } = yield* track(false, { sideOffset: 5 })
      const before = [node.style.left, node.style.top, node.style.getPropertyValue("--anchor-width")]
      document.getElementById("anchor")!.remove()
      window.dispatchEvent(new Event("resize"))
      yield* tick
      assert.deepStrictEqual([node.style.left, node.style.top, node.style.getPropertyValue("--anchor-width")], before)
      assert.deepStrictEqual(placements.map(({ anchorHidden, side }) => [side, anchorHidden]), [
        ["bottom", false],
        ["bottom", true]
      ])
    }).pipe(Effect.scoped))

  it.effect("a rectangle given as the anchor takes the element's place", () =>
    Effect.gen(function*() {
      const { node, placements } = yield* track(false, {
        anchor: { x: 300, y: 200, width: 0, height: 0 }
      })
      assert.strictEqual(node.style.left, "300px")
      assert.strictEqual(node.style.top, "200px")
      assert.strictEqual(node.style.getPropertyValue("--anchor-width"), "0px")
      assert.isFalse(placements[0]?.anchorHidden)
    }).pipe(Effect.scoped))

  it.effect("snaps left and top to whole device pixels", () =>
    Effect.gen(function*() {
      const view = window as { devicePixelRatio: number }
      const original = view.devicePixelRatio
      yield* Effect.addFinalizer(() => Effect.sync(() => (view.devicePixelRatio = original)))
      const at = { anchor: { x: 300.3, y: 200.6, width: 0, height: 0 } }
      for (const [dpr, left, top] of [[1, "300px", "201px"], [2, "300.5px", "200.5px"]] as const) {
        view.devicePixelRatio = dpr
        const { node } = yield* Effect.scoped(track(false, at))
        assert.strictEqual(node.style.left, left)
        assert.strictEqual(node.style.top, top)
      }
    }).pipe(Effect.scoped))

  it.effect("a scroll inside the positioner doesn't place it again, and one outside does", () =>
    Effect.gen(function*() {
      const { node } = yield* track(false)
      rects.set("anchor", { x: 300, y: 100, width: 80, height: 20 })
      node.firstElementChild!.dispatchEvent(new Event("scroll"))
      yield* tick
      assert.strictEqual(node.style.left, "140px")
      document.dispatchEvent(new Event("scroll"))
      yield* tick
      assert.notStrictEqual(node.style.left, "140px")
    }).pipe(Effect.scoped))

  it.effect("keeps the popup inside the visual viewport as it resizes and scrolls", () =>
    Effect.gen(function*() {
      const { visual } = yield* visualViewport
      yield* notWebKit
      const { node } = yield* track(false)
      assert.strictEqual(node.style.top, "120px")
      visual.move({ height: 150 }, "resize")
      yield* tick
      assert.strictEqual(node.style.top, "40px")
      visual.move({ offsetTop: 90 }, "scroll")
      yield* tick
      assert.strictEqual(node.style.top, "120px")
    }).pipe(Effect.scoped))

  it.effect("defers and coalesces scroll placement to animation frames without delaying resize or running after cleanup", () =>
    Effect.gen(function*() {
      const { visual } = yield* visualViewport
      yield* notWebKit
      const { cancelAnimationFrame, requestAnimationFrame } = window
      const queued = new Map<number, FrameRequestCallback>()
      let nextFrame = 0
      window.requestAnimationFrame = (callback) => {
        const id = ++nextFrame
        queued.set(id, callback)
        return id
      }
      window.cancelAnimationFrame = (id) => {
        queued.delete(id)
      }
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          window.requestAnimationFrame = requestAnimationFrame
          window.cancelAnimationFrame = cancelAnimationFrame
        })
      )
      const flush = () => {
        const callbacks = Array.from(queued.values())
        queued.clear()
        for (const callback of callbacks) callback(0)
      }

      const scope = yield* Scope.fork(yield* Effect.scope)
      const { node } = yield* track(false).pipe(Scope.provide(scope))
      assert.strictEqual(node.style.left, "140px")
      assert.strictEqual(node.style.top, "120px")

      // Document scrolls defer placement and coalesce into one animation frame.
      rects.set("anchor", { x: 200, y: 100, width: 80, height: 20 })
      document.dispatchEvent(new Event("scroll"))
      assert.strictEqual(node.style.left, "140px")
      const pending = Array.from(queued.keys())
      assert.strictEqual(pending.length, 1)
      rects.set("anchor", { x: 300, y: 100, width: 80, height: 20 })
      document.dispatchEvent(new Event("scroll"))
      assert.strictEqual(node.style.left, "140px")
      // A later scroll keeps the queued frame instead of replacing it.
      assert.deepStrictEqual(Array.from(queued.keys()), pending)
      flush()
      assert.strictEqual(node.style.left, "340px")

      // Window and visualViewport resize still update immediately.
      rects.set("anchor", { x: 100, y: 100, width: 80, height: 20 })
      window.dispatchEvent(new Event("resize"))
      assert.strictEqual(node.style.left, "140px")
      assert.strictEqual(queued.size, 0)
      visual.move({ height: 150 }, "resize")
      assert.strictEqual(node.style.top, "40px")
      assert.strictEqual(queued.size, 0)

      // visualViewport scrolls also defer and coalesce until the next animation frame.
      visual.move({ offsetTop: 40 }, "scroll")
      assert.strictEqual(node.style.top, "40px")
      visual.move({ offsetTop: 90 }, "scroll")
      assert.strictEqual(node.style.top, "40px")
      assert.strictEqual(queued.size, 1)
      flush()
      assert.strictEqual(node.style.top, "120px")

      // Closing the mount cancels any pending scroll frame.
      rects.set("anchor", { x: 400, y: 100, width: 80, height: 20 })
      document.dispatchEvent(new Event("scroll"))
      assert.strictEqual(queued.size, 1)
      yield* Scope.close(scope, Exit.void)
      assert.strictEqual(queued.size, 0)
      flush()
      assert.strictEqual(node.style.left, "140px")
    }))
})

const wrapped = [{ x: 300, y: 200, width: 200, height: 20 }, {
  x: 0,
  y: 220,
  width: 100,
  height: 20
}]

const trackInline = Effect.fnUntraced(function*(options: {
  readonly side: Positioning.Side
  readonly anchor: ReadonlyArray<Rect>
  readonly hit?: {
    readonly x: number
    readonly y: number
    readonly line?: number
  }
  readonly popupHeight?: number
  readonly placedAgainst?: string
}) {
  yield* geometry
  document.body.innerHTML = `<a id="link"></a><div id="positioner"></div>`
  const [first] = options.anchor
  const last = options.anchor[options.anchor.length - 1]!
  rects.set("link", {
    x: Math.min(...options.anchor.map((line) => line.x)),
    y: first!.y,
    width: Math.max(...options.anchor.map((line) => line.x + line.width)) -
      Math.min(...options.anchor.map((line) => line.x)),
    height: last.y + last.height - first!.y
  })
  lines.set("link", options.anchor)
  const node = document.getElementById("positioner")!
  Object.defineProperty(node, "offsetHeight", {
    configurable: true,
    value: options.popupHeight ?? 0
  })
  const args = Positioning.trackArgs({
    side: options.side,
    anchor: options.placedAgainst
  }, {
    side: "bottom",
    anchorSelector: "#link",
    inline: true,
    inlineHit: options.hit === undefined ? null : { line: null, ...options.hit }
  })
  const placements: Array<Positioning.Placement> = []
  yield* Positioning.trackPosition(node, args, Stream.never).pipe(
    Stream.runForEach((placement) => Effect.sync(() => placements.push(placement))),
    Effect.forkScoped
  )
  yield* tick
  return { node, placements }
})

describe(
  "trackPosition against an inline anchor",
  { concurrent: false },
  () => {
    it.effect("places against the hovered line, prefers its recorded index, and falls back on a miss, custom anchor, or single line", () =>
      Effect.gen(function*() {
        const cases = [
          {
            options: {
              side: "bottom" as const,
              anchor: wrapped,
              hit: { x: 350, y: 210 }
            },
            left: "400px",
            top: "220px",
            width: "200px"
          },
          {
            options: {
              side: "bottom" as const,
              anchor: wrapped,
              hit: { x: 350, y: 210, line: 1 }
            },
            left: "50px",
            top: "240px",
            width: "100px"
          },
          {
            options: {
              side: "bottom" as const,
              anchor: wrapped,
              hit: { x: 350, y: 210, line: 0 },
              placedAgainst: "link"
            },
            left: "50px",
            top: "240px"
          },
          {
            options: {
              side: "bottom" as const,
              anchor: wrapped,
              hit: { x: 200, y: 210 }
            },
            left: "250px",
            top: "240px"
          },
          {
            options: {
              side: "bottom" as const,
              anchor: [{ x: 100, y: 200, width: 60, height: 20 }],
              hit: { x: 110, y: 210 }
            },
            left: "130px",
            top: "220px"
          }
        ]
        for (const c of cases) {
          const { node } = yield* Effect.scoped(trackInline(c.options))
          assert.strictEqual(node.style.left, c.left)
          assert.strictEqual(node.style.top, c.top)
          if (c.width !== undefined) {
            assert.strictEqual(
              node.style.getPropertyValue("--anchor-width"),
              c.width
            )
          }
        }
      }))

    it.effect("without a hit, picks the line facing the side and re-picks after a flip", () =>
      Effect.gen(function*() {
        const nearTop = [{ x: 300, y: 10, width: 200, height: 20 }, {
          x: 0,
          y: 30,
          width: 100,
          height: 20
        }]
        const cases = [
          {
            options: { side: "bottom" as const, anchor: wrapped },
            side: "bottom",
            left: "50px",
            top: "240px"
          },
          {
            options: { side: "top" as const, anchor: wrapped },
            side: "top",
            left: "400px",
            top: "200px"
          },
          {
            options: { side: "right" as const, anchor: wrapped },
            side: "right",
            left: "500px",
            top: "210px"
          },
          {
            options: { side: "top" as const, anchor: nearTop, popupHeight: 60 },
            side: "bottom",
            left: "50px",
            top: "50px"
          }
        ]
        for (const c of cases) {
          const { node, placements } = yield* Effect.scoped(
            trackInline(c.options)
          )
          assert.strictEqual(placements[0]?.side, c.side)
          assert.strictEqual(node.style.left, c.left)
          assert.strictEqual(node.style.top, c.top)
        }
      }))
  }
)
