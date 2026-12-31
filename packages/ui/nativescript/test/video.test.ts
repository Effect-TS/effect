import { describe, expect, it, vi } from "vitest"

vi.mock("@nativescript/core", () => ({
  CSSType: () => (cls: unknown) => cls,
  ImageSource: {},
  knownFolders: { currentApp: () => ({ path: "/app" }) },
  Placeholder: class {
    readonly stub = true
  }
}))

vi.mock("@triniwiz/nativescript-masonkit", () => ({
  Div: class {
    readonly style: Record<string, unknown> = {}
    readonly notified: Array<string> = []
    notify(data: { eventName: string }) {
      this.notified.push(data.eventName)
    }
    initNativeView() {}
    disposeNativeView() {}
    onLoaded() {}
    onUnloaded() {}
  }
}))

import {
  androidCanPlayType,
  createVideoElementClass,
  guessVideoType,
  isBooleanAttributeOn,
  selectVideoSource,
  setVideoSources
} from "@effect/ui-nativescript/internal/video"

const iosLike = (type: string) => !/webm|ogg|matroska/.test(type)

describe("selectVideoSource", () => {
  it("prefers a non-empty src attribute over <source> children", () => {
    expect(selectVideoSource(" a.mp4 ", [{ src: "b.mp4" }], iosLike)).toBe("a.mp4")
    expect(selectVideoSource("", [{ src: "b.mp4" }], iosLike)).toBe("b.mp4")
  })

  it("skips sources whose declared or implied type cannot play", () => {
    const sources = [
      { src: "clip.webm", type: "video/webm" },
      { src: "clip.ogv" },
      { src: "" },
      { src: "clip.mp4", type: "video/mp4; codecs=\"avc1.42E01E\"" }
    ]
    expect(selectVideoSource(undefined, sources, iosLike)).toBe("clip.mp4")
    expect(selectVideoSource(undefined, sources, androidCanPlayType)).toBe("clip.webm")
  })

  it("tries sources of unknown type and returns undefined when nothing fits", () => {
    expect(selectVideoSource(undefined, [{ src: "https://cdn/stream?id=1" }], () => false)).toBe(
      "https://cdn/stream?id=1"
    )
    expect(selectVideoSource(undefined, [{ src: "a.webm" }], iosLike)).toBeUndefined()
  })
})

describe("guessVideoType", () => {
  it("reads the extension, ignoring query and fragment", () => {
    expect(guessVideoType("https://x/media/flower.mp4?x=1#t=2")).toBe("video/mp4")
    expect(guessVideoType("/a/b.M3U8")).toBe("application/x-mpegurl")
    expect(guessVideoType("https://x.dir/file")).toBeUndefined()
  })
})

describe("isBooleanAttributeOn", () => {
  it("treats any present attribute string as on, like HTML", () => {
    expect(isBooleanAttributeOn("")).toBe(true)
    expect(isBooleanAttributeOn("false")).toBe(true)
    expect(isBooleanAttributeOn(true)).toBe(true)
    expect(isBooleanAttributeOn(false)).toBe(false)
    expect(isBooleanAttributeOn(undefined)).toBe(false)
    expect(isBooleanAttributeOn(null)).toBe(false)
  })
})

describe("createVideoElementClass", () => {
  type VideoView = Record<string, unknown> & { notified: Array<string> }
  const make = () => new (createVideoElementClass())() as unknown as VideoView

  it("stores attributes without a native view", () => {
    const view = make()
    view["controls"] = ""
    view["muted"] = ""
    view["loop"] = undefined
    view["src"] = "a.mp4"
    view["poster"] = " p.jpg "
    expect(view["controls"]).toBe(true)
    expect(view["muted"]).toBe(true)
    expect(view["loop"]).toBe(false)
    expect(view["src"]).toBe("a.mp4")
    expect(view["poster"]).toBe("p.jpg")
    view["src"] = undefined
    expect(view["src"]).toBe("")
  })

  it("accepts <source> children and reports paused state", () => {
    const view = make()
    setVideoSources(view as never, [{ src: "a.mp4", type: "video/mp4" }])
    expect(view["_videoSources"]).toEqual([{ src: "a.mp4", type: "video/mp4" }])
    expect(view["paused"]).toBe(true)
  })

  it("raises play, pause and ended once per transition", () => {
    const view = make() as VideoView & {
      _videoPlayState(playing: boolean): void
      _videoEnded(): void
    }
    view._videoPlayState(true)
    view._videoPlayState(true)
    view._videoEnded()
    expect(view.notified).toEqual(["play", "pause", "ended"])

    view["loop"] = ""
    view._videoEnded()
    expect(view.notified).toEqual(["play", "pause", "ended"])
  })
})
