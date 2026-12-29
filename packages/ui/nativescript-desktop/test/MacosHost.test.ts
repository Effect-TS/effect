import * as MacosHost from "@effect/ui-nativescript-desktop/MacosHost"
import * as MacosPlatform from "@effect/ui-nativescript-desktop/MacosPlatform"
import * as Platform from "@effect/ui-nativescript/Platform"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("@nativescript/macos-node-api", () => ({}))
import { DesktopDemo, flushMicrotasks } from "./utils/desktopDemo.ts"

interface Rect {
  readonly origin: { readonly x: number; readonly y: number }
  readonly size: { readonly width: number; readonly height: number }
}

const zero: Rect = { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } }

// A wrapper's `identity` stands for the Objective-C object it wraps.
class FakeObject {
  identity: object = this
  static new() {
    return new this()
  }
  isEqual(other: unknown) {
    return (other as FakeObject | null)?.identity === this.identity
  }
}

class FakeLayer {
  backgroundColor: unknown = null
  borderWidth = 0
  borderColor: unknown = null
  cornerRadius = 0
  masksToBounds = false
  opacity = 1
}

class FakeView extends FakeObject {
  frame: Rect = zero
  wantsLayer = false
  layer = new FakeLayer()
  superview: FakeView | null = null
  nextKeyView: FakeView | null = null
  owner: FakeWindow | null = null
  readonly kids: Array<FakeView> = []
  get subviews() {
    const kids = [...this.kids]
    return { count: kids.length, objectAtIndex: (i: number) => kids[i]! }
  }
  get bounds(): Rect {
    return { origin: { x: 0, y: 0 }, size: this.frame.size }
  }
  get window(): FakeWindow | null {
    return this.superview ? this.superview.window : this.owner
  }
  addSubview(view: FakeView) {
    view.removeFromSuperview()
    this.kids.push(view)
    view.superview = this
  }
  removeFromSuperview() {
    const parent = this.superview
    if (!parent) return
    parent.kids.splice(parent.kids.indexOf(this), 1)
    this.superview = null
  }
  scrollRectToVisible() {
    return true
  }
  keyDown() {}
  addCursorRectCursor() {}
}

class FakeTextField extends FakeView {
  editable = false
  selectable = false
  bordered = true
  bezeled = true
  drawsBackground = true
  focusRingType = 0
  delegate: any = null
  stringValue = ""
  font: unknown = null
  textColor: unknown = null
  placeholderString: string | null = null
  usesSingleLineMode = false
  lineBreakMode = 0
  attributedStringValue: { readonly text: string } | null = null
  static alloc() {
    return { initWithFrame: () => new FakeTextField() }
  }
  static labelWithString() {
    return new FakeTextField()
  }
}

class FakeWindow extends FakeObject {
  title = ""
  minSize: unknown = null
  appearance: { readonly name: string } | null = null
  titlebarAppearsTransparent = false
  get effectiveAppearance() {
    return this.appearance ?? { name: "NSAppearanceNameAqua" }
  }
  backgroundColor: unknown = null
  delegate: any = null
  autorecalculatesKeyViewLoop = true
  initialFirstResponder: unknown = null
  firstResponder: any = null
  readonly sheets: Array<FakeWindow> = []
  ended = 0
  private view: FakeView | null = null
  get contentView() {
    return this.view
  }
  set contentView(view: FakeView | null) {
    this.view = view
    if (view) view.owner = this
  }
  makeFirstResponder(responder: any) {
    if (this.firstResponder !== responder) {
      this.firstResponder?.resignFirstResponder?.()
      this.firstResponder = responder
      responder?.becomeFirstResponder?.()
    }
    return true
  }
  beginSheetCompletionHandler(sheet: FakeWindow) {
    this.sheets.push(sheet)
  }
  endSheet() {
    this.ended += 1
  }
  makeKeyAndOrderFront() {}
  orderOut() {}
  center() {}
  displayIfNeeded() {}
  static alloc() {
    return { initWithContentRectStyleMaskBackingDefer: () => new FakeWindow() }
  }
}

class FakeScrollView extends FakeView {
  hasVerticalScroller = false
  autohidesScrollers = false
  drawsBackground = false
  backgroundColor: unknown = null
  autoresizingMask = 0
  readonly written: Array<string> = []
  private document: FakeView | null = null
  get documentView() {
    return this.document
  }
  set documentView(view: FakeView | null) {
    this.document = view
    if (view) this.addSubview(view)
  }
  bitmapImageRepForCachingDisplayInRect() {
    return {
      representationUsingTypeProperties: () => ({
        writeToFileAtomically: (path: string) => this.written.push(path)
      })
    }
  }
  cacheDisplayInRectToBitmapImageRep() {}
  static alloc() {
    return { initWithFrame: () => new FakeScrollView() }
  }
}

class FakeMenuItem {
  submenu: unknown = null
  target: unknown = null
  constructor(readonly title = "") {}
  static new() {
    return new FakeMenuItem()
  }
  static alloc() {
    return { initWithTitleActionKeyEquivalent: (title: string) => new FakeMenuItem(title) }
  }
}

const fakeApp = {
  delegate: null as any,
  mainMenu: null as { items: Array<FakeMenuItem> } | null,
  keyWindow: null,
  setActivationPolicy() {},
  finishLaunching() {},
  activateIgnoringOtherApps() {},
  nextEventMatchingMaskUntilDateInModeDequeue: () => null,
  sendEvent() {},
  updateWindows() {}
}

const appKitGlobals: Record<string, unknown> = {
  NSView: FakeView,
  NSObject: FakeObject,
  NativeClass: () => {},
  interop: { types: { void: "v", id: "@" } },
  NSTextFieldDelegate: "NSTextFieldDelegate",
  NSWindowDelegate: "NSWindowDelegate",
  NSApplicationDelegate: "NSApplicationDelegate",
  NSColor: {
    colorWithSRGBRedGreenBlueAlpha: (r: number, g: number, b: number, a: number) => ({
      CGColor: `rgba(${r},${g},${b},${a})`
    }),
    controlAccentColor: { CGColor: "accent" }
  },
  NSFont: { systemFontOfSizeWeight: (size: number, weight: number) => ({ size, weight }) },
  NSMutableParagraphStyle: { new: () => ({ alignment: 0 }) },
  NSAttributedString: {
    alloc: () => ({
      initWithStringAttributes: (text: string) => ({
        text,
        boundingRectWithSizeOptionsContext: (size: { width: number }) => ({
          origin: { x: 0, y: 0 },
          size: { width: Math.min(size.width, text.length * 7), height: 18 }
        })
      })
    })
  },
  NSTextField: FakeTextField,
  NSCursor: { pointingHandCursor: {} },
  NSWindow: FakeWindow,
  NSScrollView: FakeScrollView,
  NSApplication: { sharedApplication: fakeApp },
  NSMenu: {
    new: () => {
      const items: Array<FakeMenuItem> = []
      return { items, addItem: (item: FakeMenuItem) => items.push(item) }
    }
  },
  NSMenuItem: FakeMenuItem,
  NSAppearance: { appearanceNamed: (name: string) => ({ name }) },
  objc: { import: () => {} }
}

const walk = (view: FakeView, out: Array<FakeView> = []): Array<FakeView> => {
  out.push(view)
  for (const kid of view.kids) walk(kid, out)
  return out
}

const labels = (view: FakeView) =>
  walk(view).flatMap((v) => v instanceof FakeTextField && v.attributedStringValue ? [v.attributedStringValue.text] : [])

const inputs = (view: FakeView) =>
  walk(view).filter((v): v is FakeTextField => v instanceof FakeTextField && v.editable)

const clickables = (view: FakeView) => walk(view).filter((v: any) => typeof v._onClick === "function") as Array<any>

const ringed = (view: FakeView) => walk(view).filter((v) => v.layer.borderColor === "accent")

const key = (keyCode: number, shift = false) => ({ type: 10, keyCode, modifierFlags: shift ? 1 << 17 : 0 })

const setup = () => {
  const window = new FakeWindow()
  const content = new FakeView()
  window.contentView = content
  const host = MacosHost.makeHost({
    getViewportWidth: () => 400,
    getDarkMode: () => false,
    getHostWindow: () => window,
    attachRootView: (view) => {
      if ((view as FakeView).superview !== content) content.addSubview(view as FakeView)
    },
    onTitle: (title) => {
      window.title = title
    }
  })
  return { window, content, host }
}

describe("MacosHost", { concurrent: false }, () => {
  beforeAll(() => {
    for (const [name, value] of Object.entries(appKitGlobals)) vi.stubGlobal(name, value)
  })
  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it("draws the tree with AppKit views and follows clicks, input and the title", async () => {
    const { window, content, host } = setup()
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* MacosHost.mountEffect(DesktopDemo, {}, host)
      yield* Effect.promise(flushMicrotasks)

      expect(window.title).toBe("Desktop demo")
      expect(labels(content)).toEqual(["Count: 0", "Increment", "Open Dialog"])
      const [field] = inputs(content)
      expect(field?.stringValue).toBe("hello")
      expect(field?.placeholderString).toBe("Type here")
      expect(field?.bezeled).toBe(false)

      const [increment] = clickables(content)
      increment.mouseDown()
      increment.mouseUp()
      yield* Effect.promise(flushMicrotasks)
      expect(labels(content)[0]).toBe("Count: 1")
      // A clicked control gets no focus ring.
      expect(ringed(content)).toEqual([])

      field!.delegate._onChange("typed")
      yield* Effect.promise(flushMicrotasks)
      expect(field!.stringValue).toBe("typed")
    })))
    host.dispose()
  })

  it("shows one focus ring, for keyboard focus, and compares windows by identity", async () => {
    const { window, content, host } = setup()
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* MacosHost.mountEffect(DesktopDemo, {}, host)
      yield* Effect.promise(flushMicrotasks)
      expect(host.focusOrder().map((node) => node.tag)).toEqual(["input", "button", "button"])
      const alias = { identity: window }
      expect(host.focusOrder(alias)).toEqual(host.focusOrder())

      expect(host.handleKeyEvent(key(48), window)).toBe(true)
      expect(ringed(content)).toEqual([inputs(content)[0]!.superview])
      expect(host.handleKeyEvent(key(48), window)).toBe(true)
      const [increment] = clickables(content)
      expect(ringed(content)).toEqual([increment])

      // Space activates the focused button.
      expect(host.handleKeyEvent(key(49), window)).toBe(true)
      yield* Effect.promise(flushMicrotasks)
      expect(labels(content)[0]).toBe("Count: 1")
      expect(ringed(content)).toEqual([increment])

      expect(host.handleKeyEvent(key(48, true), window)).toBe(true)
      expect(ringed(content)).toEqual([inputs(content)[0]!.superview])
      expect(host.handleKeyEvent({ type: 11, keyCode: 48, modifierFlags: 0 }, window)).toBe(false)
    })))
    host.dispose()
  })

  it("opens a modal dialog as a sheet and sends Escape as cancel", async () => {
    const { window, content, host } = setup()
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* MacosHost.mountEffect(DesktopDemo, {}, host)
      yield* Effect.promise(flushMicrotasks)
      clickables(content)[1].mouseUp()
      yield* Effect.promise(flushMicrotasks)

      expect(window.sheets).toHaveLength(1)
      const sheet = window.sheets[0]!
      expect(sheet.title).toBe("Draft")
      expect(labels(sheet.contentView!)).toEqual(["Modal draft: hello"])
      expect(host.openDialogs().size).toBe(1)

      expect(host.handleKeyEvent(key(53), window)).toBe(true)
      yield* Effect.promise(flushMicrotasks)
      expect(host.openDialogs().size).toBe(0)
      expect(window.ended).toBe(1)
    })))
    host.dispose()
  })

  it("skips hidden inputs and submits a form on Return", async () => {
    const submitted: Array<Html.SubmitPayload> = []
    const Msg = UiSchema.TaggedEnum({ Submitted: {} })
    const Form = Html.component({ name: "Form", model: Schema.Struct({}), message: Msg }).make({
      init: () => ({}),
      update: { Submitted: ($) => $.model },
      view: (h) =>
        h.form.on("submit", (payload) => {
          submitted.push(payload)
          return Msg.Submitted()
        }).children(
          h.input.attr("type", "hidden").attr("name", "haptics").attr("value", "on"),
          h.input.attr("name", "title").attr("value", "Ship it")
        )
    })
    const { window, content, host } = setup()
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* MacosHost.mountEffect(Form, {}, host)
      yield* Effect.promise(flushMicrotasks)
      expect(inputs(content).map((field) => field.stringValue)).toEqual(["Ship it"])

      host.handleKeyEvent(key(48), window)
      expect(host.handleKeyEvent(key(36), window)).toBe(true)
      expect(submitted).toEqual([{
        fields: { haptics: "on", title: "Ship it" },
        entries: [["haptics", "on"], ["title", "Ship it"]]
      }])
    })))
    host.dispose()
  })
})

describe("MacosHost.run", { concurrent: false }, () => {
  beforeAll(() => {
    for (const [name, value] of Object.entries(appKitGlobals)) vi.stubGlobal(name, value)
  })
  afterAll(() => {
    fakeApp.delegate?._onTerminate()
    vi.unstubAllGlobals()
  })

  it("calls onReady with the window, the mounted host and capture", async () => {
    let ready: MacosHost.ReadyContext | undefined
    await MacosHost.run(DesktopDemo, {}, {
      title: "Demo",
      appearance: "dark",
      onReady: (context) => {
        ready = context
      }
    })
    expect(ready).toBeDefined()
    const window = ready!.window as FakeWindow
    expect(window.appearance?.name).toBe("NSAppearanceNameDarkAqua")
    expect(fakeApp.mainMenu?.items[0]?.submenu).toMatchObject({ items: [{ title: "Quit Demo" }] })

    await flushMicrotasks()
    expect(window.title).toBe("Desktop demo")
    expect(ready!.host.focusOrder().map((node) => node.tag)).toEqual(["input", "button", "button"])

    ready!.capture("/tmp/window.png")
    expect((window.contentView as FakeScrollView).written).toEqual(["/tmp/window.png"])
  })
})

describe("MacosPlatform", { concurrent: false }, () => {
  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it("reads NSProcessInfo, NSApp and the general pasteboard", async () => {
    const played: Array<number> = []
    let pasteboard = ""
    vi.stubGlobal("NSHapticFeedbackManager", {
      defaultPerformer: { performFeedbackPatternPerformanceTime: (pattern: number) => played.push(pattern) }
    })
    vi.stubGlobal("NSProcessInfo", { processInfo: { operatingSystemVersionString: "Version 26.1 (Build 25B78)" } })
    vi.stubGlobal("NSApp", { effectiveAppearance: { name: "NSAppearanceNameDarkAqua" }, isActive: false })
    vi.stubGlobal("NSPasteboard", {
      generalPasteboard: {
        clearContents: () => 0,
        setStringForType: (text: string) => {
          pasteboard = text
          return true
        },
        stringForType: () => pasteboard
      }
    })

    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const haptics = yield* Platform.Haptics
        const clipboard = yield* Platform.Clipboard
        const lifecycle = yield* Platform.AppLifecycle
        yield* haptics.tick
        yield* haptics.thud
        yield* clipboard.copy("mac")
        return {
          info: (yield* Platform.DeviceInfo).info,
          read: yield* clipboard.read,
          appearance: yield* lifecycle.appearance,
          state: yield* lifecycle.state
        }
      }).pipe(Effect.provide(MacosPlatform.layer))
    )
    expect(played).toEqual([1, 2])
    expect(result.info).toMatchObject({ platform: "macos", host: "macos", osVersion: "macOS 26.1", isNative: true })
    expect(result.read).toBe("mac")
    expect(result.appearance).toBe("dark")
    expect(result.state).toBe("background")
  })
})
