// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Mount, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html"
import { TestGlobalEvents } from "effect/ui/html/testing"
import { Dialog, ToastProvider, ToastProviderProps } from "effect/ui/kit"
import { Locator, TestHost } from "effect/ui/testing"
import { holdExits, popovers, resizeObservers, retarget, tick } from "./utils/document.ts"

// The first post is a loading toast; Complete turns it into a timed success.
const PosterMessage = UiSchema.TaggedEnum({
  ClickedPost: { dismissible: Schema.optional(Schema.Boolean) },
  ClickedDrop: {},
  CompletedUpload: {}
})

const Poster = Html.component({
  name: "Poster",
  model: Schema.Number,
  message: PosterMessage
})
  .make({
    init: () => 0,
    update: {
      ClickedPost: ($, { dismissible }) =>
        $.set($.model + 1).send(ToastProvider, {
          _tag: "RequestedAdd",
          toast: {
            id: "t" + ($.model + 1),
            title: "Toast",
            dismissible,
            priority: $.model === 0 ? "high" : "low",
            type: $.model === 0 ? "loading" : "success"
          }
        }),
      CompletedUpload: ($) =>
        $.send(ToastProvider, {
          _tag: "RequestedUpdate",
          id: "t1",
          type: "success"
        }),
      ClickedDrop: ($) => $.send(ToastProvider, { _tag: "RequestedClose", id: "t" + $.model })
    },
    view: (h) =>
      h.div(
        h.button.attr("id", "post").on("click", PosterMessage.ClickedPost({}))
          .children("Post"),
        h.button.attr("id", "pin").on("click", PosterMessage.ClickedPost({ dismissible: false }))
          .children("Pin"),
        h.button.attr("id", "complete").on(
          "click",
          PosterMessage.CompletedUpload()
        )
          .children("Complete"),
        h.button.attr("id", "drop").on("click", PosterMessage.ClickedDrop())
          .children("Drop")
      )
  })

const UndoMessage = UiSchema.TaggedEnum({ Clicked: {} })

const Undo = Html.component({
  name: "Undo",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Null,
  message: UndoMessage
}).make({
  init: () => null,
  update: {
    Clicked: ($) => $.send(ToastProvider, { _tag: "RequestedClose", id: $.props.id })
  },
  view: (h) =>
    h.button.attr("type", "button").attr("id", "undo-" + h.props.id)
      .on("click", UndoMessage.Clicked()).children("Undo")
})

const PageMessage = UiSchema.TaggedEnum({ Dismissed: { id: Schema.String } })

const Page = Html.component({
  name: "Page",
  props: ToastProviderProps,
  model: Schema.String,
  message: PageMessage
}).make({
  init: () => "",
  update: {
    Dismissed: (_, { id }) => id
  },
  view: (h, dismissed) =>
    ToastProvider(h, {
      props: { limit: 2, ...h.props },
      onEmit: { Dismissed: ({ id }) => PageMessage.Dismissed({ id }) },
      view: (toastProvider) =>
        h.div(
          Poster(h, {}),
          h.output(dismissed),
          toastProvider.viewport(h.div).children(
            ...toastProvider.toasts.map((toast) =>
              toastProvider.root({ element: h.div.attr("id", toast.id), toast })
                .children(
                  toast.title,
                  Undo(h, { key: toast.id, props: { id: toast.id } }),
                  toastProvider.close({
                    element: h.button.attr("id", "close-" + toast.id),
                    toast
                  }).children("Close")
                )
            )
          )
        )
    })
})

const mountPage = Effect.fnUntraced(function*(
  timeout: number,
  { shadow, ...props }: ToastProviderProps & { readonly shadow?: boolean } = {}
) {
  yield* popovers
  const host = yield* Effect.acquireRelease(
    Effect.sync(() => document.body.appendChild(document.createElement("div"))),
    (element) => Effect.sync(() => element.remove())
  )
  const container = shadow
    ? host.attachShadow({ mode: "closed" }).appendChild(
      document.createElement("div")
    )
    : host
  const root = yield* BrowserHost.mountEffect(Page, { ...props, timeout }, container)
  yield* tick
  return {
    root,
    host,
    byId: (id: string) => container.querySelector<HTMLElement>("#" + id),
    region: container.querySelector<HTMLElement>("[role=region]")!
  }
})

const press = (target: EventTarget, key: string) => {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    composed: true
  })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

let time = 100
const pointer = (target: EventTarget, type: string, x: number, buttons = 1, y = 0, pointerType = "touch") => {
  time += 16
  const event = new PointerEvent(type, {
    clientX: x,
    clientY: y,
    pointerId: 1,
    button: 0,
    buttons,
    pointerType,
    isPrimary: true,
    bubbles: true,
    cancelable: true,
    composed: true
  })
  Object.defineProperty(event, "timeStamp", { value: time })
  retarget(event, target as Node)
  target.dispatchEvent(event)
}

// Drags along x in even steps, 16ms apart, and holds the pointer down.
const drag = (target: Element, to: number, steps: number) => {
  pointer(target, "pointerdown", 0)
  for (let i = 1; i <= steps; i++) {
    pointer(target, "pointermove", to * i / steps)
  }
}

const release = (target: Element, x: number) => pointer(target, "pointerup", x, 0)

// Match WebKit: identify touch through pointerdown, not click.
const tap = (target: HTMLElement, pointerType = "touch") => {
  pointer(target, "pointerdown", 0, 1, 0, pointerType)
  pointer(target, "pointerup", 0, 0, 0, pointerType)
  target.click()
}

// Stub happy-dom's document focus and visibility until the scope closes.
const pageState = Effect.acquireRelease(
  Effect.sync(() => {
    const page = { focused: true, visible: true }
    Object.defineProperties(document, {
      hasFocus: { value: () => page.focused, configurable: true },
      visibilityState: { get: () => (page.visible ? "visible" : "hidden"), configurable: true }
    })
    return page
  }),
  () =>
    Effect.sync(() => {
      delete (document as any).hasFocus
      delete (document as any).visibilityState
    })
)

describe("ToastProvider", { concurrent: false }, () => {
  it.effect("a loading toast stays until completed, and hovering restarts the full dismissal timeout", () =>
    Effect.gen(function*() {
      const root = yield* TestHost.mount(Page, { timeout: 1000 })
      const fire = (id: string) => Locator.fire(root.get(Locator.attr("id", id)), "click")
      const dismissed = () => Locator.textOf(root.get(Locator.tag("output")))
      const wait = (millis: number) =>
        TestHost.settle.pipe(
          Effect.andThen(TestClock.adjust(`${millis} millis`)),
          Effect.andThen(TestHost.settle)
        )

      // The urgent region is there before the toast whose text it announces.
      const urgent = Locator.attr("aria-live", "assertive")
      assert.strictEqual(Locator.textOf(root.get(urgent)), "")
      fire("post")
      yield* wait(2000)
      assert.strictEqual(Locator.textOf(root.get(urgent)), "Toast")
      assert.strictEqual(dismissed(), "")
      fire("complete")
      yield* wait(999)
      const viewport = Locator.attr("role", "region")
      Locator.fire(root.get(viewport), "pointerenter")
      yield* wait(2000)
      assert.strictEqual(dismissed(), "")
      Locator.fire(root.get(viewport), "pointerleave")
      yield* wait(999)
      assert.strictEqual(dismissed(), "")
      yield* wait(1)
      assert.strictEqual(dismissed(), "t1")
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("the timers pause while the window doesn't have focus or the page is hidden, and restart in full when it's back", () =>
    Effect.gen(function*() {
      const root = yield* TestHost.mount(Page, { timeout: 1000 })
      const fire = (id: string) => Locator.fire(root.get(Locator.attr("id", id)), "click")
      const dismissed = () => Locator.textOf(root.get(Locator.tag("output")))
      const wait = (millis: number) =>
        TestHost.settle.pipe(
          Effect.andThen(TestClock.adjust(`${millis} millis`)),
          Effect.andThen(TestHost.settle)
        )

      fire("post")
      fire("complete")
      yield* wait(500)
      yield* TestGlobalEvents.fire("window", "blur")
      yield* wait(2000)
      assert.strictEqual(dismissed(), "")
      yield* TestGlobalEvents.fire("window", "focus")
      yield* wait(999)
      assert.strictEqual(dismissed(), "")
      yield* wait(1)
      assert.strictEqual(dismissed(), "t1")

      // Hidden without a blur, as a tab sent to the background.
      fire("post")
      yield* wait(500)
      yield* TestHost.setVisible(false)
      yield* wait(2000)
      assert.strictEqual(dismissed(), "t1")
      yield* TestHost.setVisible(true)
      yield* wait(999)
      assert.strictEqual(dismissed(), "t1")
      yield* wait(1)
      assert.strictEqual(dismissed(), "t2")

      // A custom GlobalEvents host omitting `within` still compiles and pauses toasts.
      let blurLegacy = () => {}
      const legacyBlur: HtmlSubscription.WindowEvents["blur"] = {}
      const legacyRoot = yield* TestHost.mount(Page, { timeout: 1000 }).pipe(
        Effect.provideService(HtmlSubscription.GlobalEvents, {
          listen: (target, event, _, listener) => {
            if (target === "window" && event === "blur") {
              blurLegacy = () =>
                listener({ ...legacyBlur, defaultPrevented: false, timeStamp: 0, modal: false }, () => {})
            }
            return () => {}
          }
        })
      )
      Locator.fire(legacyRoot.get(Locator.attr("id", "post")), "click")
      Locator.fire(legacyRoot.get(Locator.attr("id", "complete")), "click")
      yield* wait(500)
      blurLegacy()
      yield* wait(2000)
      assert.strictEqual(Locator.textOf(legacyRoot.get(Locator.tag("output"))), "")
    }).pipe(
      Effect.provide(Layer.merge(TestHost.layer(), TestGlobalEvents.layer))
    ))

  it.effect("focus in an iframe on the page leaves the timers running, and a return straight to it after switching away resumes them", () =>
    Effect.gen(function*() {
      const { byId, host } = yield* mountPage(1000)
      const dismissed = () => host.querySelector("output")!.textContent
      const wait = (millis: number) => TestClock.adjust(`${millis} millis`).pipe(Effect.andThen(tick))
      const page = yield* pageState
      const iframe = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const frame = document.createElement("iframe")
          frame.srcdoc = ""
          return document.body.appendChild(frame)
        }),
        (iframe) => Effect.sync(() => iframe.remove())
      )

      byId("post")!.click()
      byId("complete")!.click()
      yield* wait(500)
      // Entering an iframe blurs the window while the document keeps focus.
      iframe.focus()
      window.dispatchEvent(new FocusEvent("blur"))
      yield* wait(500)
      assert.strictEqual(dismissed(), "t1")

      // Hiding from the frame sends no blur; returning visible while unfocused
      // keeps the timer paused.
      byId("post")!.click()
      yield* wait(500)
      page.focused = page.visible = false
      document.dispatchEvent(new Event("visibilitychange"))
      yield* wait(2000)
      assert.strictEqual(dismissed(), "t1")
      page.visible = true
      document.dispatchEvent(new Event("visibilitychange"))
      yield* wait(2000)
      assert.strictEqual(dismissed(), "t1")

      // After a genuine blur and hide, returning straight to the frame sends
      // only visibilitychange; Chromium updates hasFocus() on the next frame.
      window.dispatchEvent(new FocusEvent("blur"))
      page.visible = false
      document.dispatchEvent(new Event("visibilitychange"))
      yield* tick
      page.visible = true
      document.dispatchEvent(new Event("visibilitychange"))
      page.focused = true
      yield* tick
      yield* wait(999)
      assert.strictEqual(dismissed(), "t1")
      yield* wait(1)
      assert.strictEqual(dismissed(), "t2")
    }))

  it.effect("toasts and their Close stay exposed to screen readers, and only user dismissals are reported", () =>
    Effect.gen(function*() {
      const root = yield* TestHost.mount(Page, { timeout: 0 })
      const get = (id: string) => root.get(Locator.attr("id", id))
      const fire = (id: string, event: string) => Locator.fire(get(id), event)
      for (let i = 0; i < 3; i++) {
        fire("post", "click")
        yield* TestHost.settle
      }
      assert.strictEqual(get("t1").attrs?.inert, "")
      fire("drop", "click")
      yield* TestHost.settle
      assert.isUndefined(get("t1").attrs?.inert)
      assert.strictEqual(Locator.textOf(root.get(Locator.tag("output"))), "")
      // t1 is high priority: its alert copy is what announces it.
      assert.strictEqual(get("t1").attrs?.["aria-live"], "off")
      for (const id of ["t1", "close-t1", "t2", "close-t2"]) {
        assert.isUndefined(get(id).attrs?.["aria-hidden"])
      }
      fire("close-t2", "click")
      yield* TestHost.settle
      assert.strictEqual(Locator.textOf(root.get(Locator.tag("output"))), "t2")
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("F6 moves focus into the stack and back", () =>
    Effect.gen(function*() {
      const { byId, region } = yield* mountPage(0)
      const post = byId("post")!
      post.focus()

      // No toast: F6 is the page's.
      assert.isFalse(press(post, "F6"))
      post.click()
      post.click()
      yield* tick

      assert.isTrue(press(post, "F6"))
      assert.strictEqual(document.activeElement, region)
      assert.isTrue(press(region, "F6"))
      assert.strictEqual(document.activeElement, post)
    }))

  it.effect("focus that lands on a closing toast moves on in the direction it came from", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { byId } = yield* mountPage(0)
      const post = byId("post")!
      post.click()
      post.click()
      post.click()
      yield* tick

      // Newest first: t3, t2, t1. An exit transition never ends.
      const t2 = byId("t2")!
      t2.focus()
      press(t2, "Escape")
      yield* tick
      assert.strictEqual(document.activeElement, byId("t1"))

      // Shift+Tab from t1 skips back over t2, Tab from the page forward.
      t2.focus()
      assert.strictEqual(document.activeElement, byId("t3"))
      post.focus()
      t2.focus()
      assert.strictEqual(document.activeElement, byId("t1"))

      // t1 closes while focused: back to t3. Tab from t3 into the closing
      // t1, with no toast after it, leaves the stack.
      const t1 = byId("t1")!
      press(t1, "Escape")
      yield* tick
      assert.strictEqual(document.activeElement, byId("t3"))
      t1.focus()
      assert.strictEqual(document.activeElement, post)

      // An exit inside a toast that shows isn't the toast's, even on a dialog.
      const nested = byId("t3")!.appendChild(document.createElement("div"))
      nested.setAttribute("role", "dialog")
      const inner = nested.appendChild(document.createElement("button"))
      inner.focus()
      nested.setAttribute("data-ending-style", "")
      yield* tick
      assert.strictEqual(document.activeElement, inner)
      post.focus()
      inner.focus()
      assert.strictEqual(document.activeElement, inner)
    }))

  it.effect("F6 then Escape moves focus into the stack and back inside a closed shadow root", () =>
    Effect.gen(function*() {
      const { byId, region } = yield* mountPage(0, { shadow: true })
      const post = byId("post")!
      post.focus()
      post.click()
      yield* tick
      const shadow = region.getRootNode() as ShadowRoot

      assert.isTrue(press(post, "F6"))
      assert.strictEqual(shadow.activeElement, region)
      assert.isTrue(press(region, "Escape"))
      assert.strictEqual(shadow.activeElement, post)
    }))

  it.effect("a closing toast leaves despite an infinite animation on its root, or a cancelled one while its host is detached", () =>
    Effect.gen(function*() {
      const animation = (endTime: number, finished: Promise<void>) =>
        ({
          effect: { getComputedTiming: () => ({ endTime }) },
          finished
        }) as unknown as Animation
      let cancel = () => {}
      const spinning = animation(Infinity, new Promise(() => {}))
      let animations = [
        spinning,
        animation(
          200,
          new Promise((_, reject) => {
            cancel = () => reject(new DOMException("", "AbortError"))
          })
        )
      ]
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const original = Element.prototype.getAnimations
          Element.prototype.getAnimations = function(this: Element) {
            return this.hasAttribute("data-ending-style") ? animations : []
          }
          return original
        }),
        (original) => Effect.sync(() => (Element.prototype.getAnimations = original))
      )
      const { byId, host } = yield* mountPage(0)
      byId("post")!.click()
      yield* tick
      byId("drop")!.click()
      yield* tick
      host.remove()
      animations = [spinning]
      cancel()
      yield* tick
      document.body.appendChild(host)
      yield* tick
      assert.isNull(byId("t1"))
    }))

  // Measuring writes `height: auto`, which would cut a consumer's height
  // transition short on every frame of it.
  it.effect("a resize that keeps the width doesn't measure the toast again, and one that changes it does", () =>
    Effect.gen(function*() {
      const { resize } = yield* resizeObservers
      const { byId } = yield* mountPage(0)
      byId("post")!.click()
      yield* tick
      const t1 = byId("t1")!
      let offsetHeight = 40
      Object.defineProperty(t1, "offsetHeight", { get: () => offsetHeight })
      const height = () => t1.style.getPropertyValue("--toast-height")
      resize(100)
      yield* tick
      assert.strictEqual(height(), "40px")
      offsetHeight = 80
      resize(100)
      yield* tick
      assert.strictEqual(height(), "40px")
      resize(200)
      yield* tick
      assert.strictEqual(height(), "80px")
    }))

  it.effect("closing the last focused toast never leaves focus on the empty stack, so later toasts time out", () =>
    Effect.gen(function*() {
      const { byId, region } = yield* mountPage(200)
      const post = byId("post")!

      // Tab from the button into the only toast, then Escape: focus goes back.
      post.focus()
      post.click()
      yield* tick
      byId("t1")!.focus()
      press(byId("t1")!, "Escape")
      yield* tick
      assert.strictEqual(document.activeElement, post)

      // Focus that came from nowhere leaves the stack for the page.
      post.blur()
      post.click()
      yield* tick
      byId("t2")!.focus()
      press(byId("t2")!, "Escape")
      yield* tick
      assert.strictEqual(document.activeElement, document.body)

      // F6 focuses the viewport itself, then the app closes the only toast.
      post.focus()
      post.click()
      yield* tick
      press(post, "F6")
      assert.strictEqual(document.activeElement, region)
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNotNull(byId("t3"))
      byId("drop")!.click()
      yield* tick
      assert.strictEqual(document.activeElement, post)

      // A toast the app posts afterwards closes on its own.
      post.click()
      yield* tick
      assert.isNotNull(byId("t4"))
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNull(byId("t4"))
    }))

  it.effect("closing toasts in two providers does not recurse when restoring focus", () =>
    Effect.gen(function*() {
      yield* popovers
      const { finish } = yield* holdExits
      const TwoProviders = Html.component({
        name: "TwoProviders",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          h.div(
            ...(["left", "right"] as const).map((side) =>
              h.div.attr("data-side", side).children(
                Page(h, { key: side, props: { timeout: 0 } })
              )
            )
          )
      })
      const host = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement("div"))),
        (element) => Effect.sync(() => element.remove())
      )
      yield* BrowserHost.mountEffect(TwoProviders, {}, host)
      yield* tick

      const inSide = (side: "left" | "right", selector: string) =>
        host.querySelector<HTMLElement>(`[data-side="${side}"] ${selector}`)!

      // Closing right while left is focused returns focus to left, then closing
      // left before right finishes exiting must leave focus on the page.
      inSide("left", "#post").click()
      inSide("right", "#post").click()
      yield* tick
      const leftT1 = inSide("left", "#t1")
      const rightT1 = inSide("right", "#t1")
      leftT1.focus()
      const rightClose1 = inSide("right", "#close-t1")
      rightClose1.focus()
      rightClose1.click()
      yield* tick
      assert.isTrue(rightT1.hasAttribute("data-ending-style"))
      assert.strictEqual(document.activeElement, leftT1)

      const leftClose1 = inSide("left", "#close-t1")
      leftClose1.focus()
      leftClose1.click()
      yield* tick
      assert.isTrue(leftT1.hasAttribute("data-ending-style"))
      assert.strictEqual(document.activeElement, document.body)

      // When the remembered previous toast in the other provider begins closing
      // after focus moved away from it, closing the current toast must not
      // bounce focus back into that closing toast.
      inSide("left", "#post").click()
      inSide("right", "#post").click()
      yield* tick
      const leftT2 = inSide("left", "#t2")
      const rightT2 = inSide("right", "#t2")
      rightT2.focus()
      leftT2.focus()
      inSide("right", "#drop").click()
      yield* tick
      assert.isTrue(rightT2.hasAttribute("data-ending-style"))
      assert.strictEqual(document.activeElement, leftT2)
      press(leftT2, "Escape")
      yield* tick
      assert.isTrue(leftT2.hasAttribute("data-ending-style"))
      assert.strictEqual(document.activeElement, document.body)

      // A closing toast reached through a nested shadow root is also skipped.
      inSide("left", "#post").click()
      inSide("right", "#post").click()
      yield* tick
      const leftT3 = inSide("left", "#t3")
      const rightT3 = inSide("right", "#t3")
      const shadowButton = rightT3.appendChild(document.createElement("div"))
        .attachShadow({ mode: "open" })
        .appendChild(document.createElement("button"))
      leftT3.focus()
      shadowButton.focus()
      inSide("right", "#drop").click()
      yield* tick
      assert.isTrue(rightT3.hasAttribute("data-ending-style"))
      assert.strictEqual(document.activeElement, leftT3)
      press(leftT3, "Escape")
      yield* tick
      assert.isTrue(leftT3.hasAttribute("data-ending-style"))
      assert.strictEqual(document.activeElement, document.body)

      // A focus listener on the previous target that bounces focus back into a
      // closing toast cannot cause unbounded recursion either.
      const bounce = host.appendChild(document.createElement("button"))
      let bounced = 0
      inSide("left", "#post").click()
      yield* tick
      const leftT4 = inSide("left", "#t4")
      bounce.addEventListener("focus", () => {
        if (leftT4.hasAttribute("data-ending-style")) {
          bounced += 1
          leftT4.focus()
        }
      })
      bounce.focus()
      leftT4.focus()
      press(leftT4, "Escape")
      yield* tick
      assert.strictEqual(bounced, 1)
      assert.isTrue(leftT4.hasAttribute("data-ending-style"))
      assert.strictEqual(document.activeElement, document.body)

      finish()
      yield* tick
      assert.isNull(host.querySelector("#t1"))
      assert.isNull(host.querySelector("#t2"))
      assert.isNull(host.querySelector("#t3"))
      assert.isNull(host.querySelector("#t4"))
    }))

  it.effect("a tap neither pauses the timers nor resumes them under the mouse", () =>
    Effect.gen(function*() {
      const { byId, region } = yield* mountPage(200)
      byId("post")!.click()
      byId("complete")!.click()
      yield* tick
      // A tap's pointer events pair up, but its compatibility mouseenter has
      // no mouseleave until the next tap lands elsewhere.
      for (const type of ["pointerenter", "pointerleave"]) {
        region.dispatchEvent(new PointerEvent(type, { pointerType: "touch" }))
      }
      region.dispatchEvent(new MouseEvent("mouseenter"))
      yield* tick
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNull(byId("t1"))

      // A tap beside the stack doesn't end the mouse's hover; the mouse
      // moving over the page does, even with no pointerleave.
      byId("post")!.click()
      region.dispatchEvent(
        new PointerEvent("pointerenter", { pointerType: "mouse" })
      )
      yield* tick
      document.body.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" })
      )
      document.body.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true })
      )
      yield* tick
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNotNull(byId("t2"))
      document.body.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })
      )
      yield* tick
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNull(byId("t2"))
    }))

  it.effect("a tap pauses even a lone toast, but reducing a stack to one releases it", () =>
    Effect.gen(function*() {
      const { byId, region, root } = yield* mountPage(200, { limit: 3 })
      const expanded = () => region.hasAttribute("data-expanded")
      const wait = TestClock.adjust("200 millis").pipe(Effect.andThen(tick))
      const post = byId("post")!

      // A pen without hover can pause a lone toast; a mouse press outside releases it.
      post.click()
      byId("complete")!.click()
      yield* tick
      region.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "pen" }))
      tap(byId("t1")!, "pen")
      region.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "pen" }))
      yield* tick
      assert.isTrue(expanded())
      yield* wait
      assert.isNotNull(byId("t1"))
      pointer(document.body, "pointerdown", 0, 1, 0, "mouse")
      yield* tick
      assert.isFalse(expanded())
      yield* wait
      assert.isNull(byId("t1"))

      // Dismissing through an action keeps the stack open while two remain.
      post.click()
      post.click()
      post.click()
      yield* tick
      tap(byId("undo-t4")!)
      yield* tick
      assert.isNull(byId("t4"))
      assert.isTrue(expanded())
      yield* wait
      assert.isNotNull(byId("t3"))
      assert.isNotNull(byId("t2"))

      tap(byId("undo-t3")!)
      yield* tick
      assert.isNull(byId("t3"))
      assert.isFalse(expanded())
      assert.isNotNull(byId("t2"))
      yield* wait
      assert.isNull(byId("t2"))

      // Closing the last toast must not leave the next toast paused.
      post.click()
      yield* tick
      tap(byId("close-t5")!)
      yield* tick
      assert.isNull(byId("t5"))
      assert.isFalse(expanded())
      post.click()
      yield* tick
      assert.isFalse(expanded())
      byId("t6")!.click()
      yield* tick
      assert.isFalse(expanded())

      // A zero limit releases tap expansion.
      tap(byId("t6")!)
      yield* tick
      assert.isTrue(expanded())
      root.setProps({ timeout: 200, limit: 0 })
      yield* tick
      assert.isFalse(expanded())
      yield* wait
      assert.isNull(byId("t6"))
    }))

  it.effect("tapping Undo on a collapsed pair lets the other toast time out", () =>
    Effect.gen(function*() {
      const { byId, region } = yield* mountPage(200, { limit: 3 })
      byId("post")!.click()
      byId("complete")!.click()
      byId("post")!.click()
      yield* tick
      tap(byId("undo-t2")!)
      yield* tick
      assert.isNull(byId("t2"))
      assert.isFalse(region.hasAttribute("data-expanded"))
      assert.isNotNull(byId("t1"))
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNull(byId("t1"))
    }))

  it.effect("a limit change that leaves one visible toast releases a stack's tap hold, but not a lone toast's", () =>
    Effect.gen(function*() {
      const { byId, region, root } = yield* mountPage(200, { limit: 3 })
      const expanded = () => region.hasAttribute("data-expanded")
      const setLimit = (limit: number) => root.setProps({ timeout: 200, limit })
      byId("post")!.click()
      byId("complete")!.click()
      byId("post")!.click()
      yield* tick
      tap(byId("t2")!)
      yield* tick
      assert.isTrue(expanded())
      setLimit(1)
      yield* tick
      assert.isFalse(expanded())

      // Under the limit, t2 is alone, so a tap holds it.
      tap(byId("t2")!)
      yield* tick
      assert.isTrue(expanded())
      setLimit(0)
      yield* tick
      assert.isFalse(expanded())
      setLimit(1)
      yield* tick
      tap(byId("t2")!)
      yield* tick
      // Revealing t1 turns the hold into a stack's, which a lower limit releases.
      setLimit(3)
      yield* tick
      assert.isTrue(expanded())
      setLimit(1)
      yield* tick
      assert.isFalse(expanded())
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNull(byId("t2"))
    }))

  for (const action of ["undo", "close"] as const) {
    it.effect(`with a limit of 1, a revealed toast doesn't inherit the hold after ${action}`, () =>
      Effect.gen(function*() {
        const { byId, region } = yield* mountPage(200, { limit: 1 })
        byId("post")!.click()
        byId("complete")!.click()
        byId("post")!.click()
        yield* tick
        tap(byId(`${action}-t2`)!)
        yield* tick
        assert.isFalse(region.hasAttribute("data-expanded"))
        assert.isNotNull(byId("t1"))
        yield* TestClock.adjust("200 millis")
        yield* tick
        assert.isNull(byId("t1"))
      }))
  }

  it.effect("an outside scroll keeps the stack paused until an outside tap ends", () =>
    Effect.gen(function*() {
      const { byId, region } = yield* mountPage(200, { limit: 3 })
      byId("post")!.click()
      byId("complete")!.click()
      byId("post")!.click()
      yield* tick
      tap(byId("t2")!)
      yield* tick
      assert.isTrue(region.hasAttribute("data-expanded"))

      pointer(document.body, "pointerdown", 0)
      pointer(document.body, "pointermove", 0, 1, 40)
      pointer(document.body, "pointercancel", 0, 0, 40)
      pointer(document.body, "pointerdown", 0, 1, 0, "pen")
      pointer(document.body, "pointermove", 0, 1, 40, "pen")
      pointer(document.body, "pointerup", 0, 0, 0, "pen")
      // The release can be the first event to cross the swipe threshold.
      pointer(document.body, "pointerdown", 0)
      release(document.body, 6)
      yield* tick
      assert.isTrue(region.hasAttribute("data-expanded"))
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNotNull(byId("t2"))

      pointer(document.body, "pointerdown", 0)
      yield* tick
      assert.isTrue(region.hasAttribute("data-expanded"))
      release(document.body, 5)
      yield* tick
      assert.isFalse(region.hasAttribute("data-expanded"))
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isNull(byId("t2"))
    }))

  it.effect("a swipe that snaps back, a cancelled press or a release with no click isn't a tap, and a press in a closed shadow root's stack stays inside", () =>
    Effect.gen(function*() {
      const { byId, host, region } = yield* mountPage(200, {
        shadow: true,
        swipeDirections: ["right"]
      })
      const expanded = () => region.hasAttribute("data-expanded")
      byId("post")!.click()
      byId("complete")!.click()
      byId("post")!.click()
      yield* tick
      // Inject a click after a short swipe to verify it cannot expand the stack.
      const t2 = byId("t2")!
      drag(t2, 7, 1)
      release(t2, 7)
      t2.click()
      yield* tick
      assert.isFalse(expanded())

      // A cancelled press cannot turn a later click into a tap.
      pointer(t2, "pointerdown", 0)
      pointer(t2, "pointercancel", 0, 0)
      t2.click()
      yield* tick
      assert.isFalse(expanded())

      // Discard a released press if no click follows within 400 ms.
      pointer(t2, "pointerdown", 0)
      release(t2, 0)
      yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 450)))
      t2.click()
      yield* tick
      assert.isFalse(expanded())

      // Enter must clear the press before the delayed-click timeout expires.
      pointer(t2, "pointerdown", 0)
      release(t2, 0)
      const undo = byId("undo-t1")!
      press(undo, "Enter")
      undo.click()
      yield* tick
      assert.isNull(byId("t1"))
      assert.isFalse(expanded())

      tap(t2)
      yield* tick
      assert.isTrue(expanded())
      // Outside a closed shadow root, a browser shows the host as the target
      // and leaves the shadow tree out of the path. happy-dom doesn't.
      const down = new PointerEvent("pointerdown", {
        pointerType: "touch",
        bubbles: true,
        composed: true
      })
      const inside = () => (down.currentTarget as Node | null)?.getRootNode?.() instanceof ShadowRoot
      Object.defineProperties(down, {
        target: { get: () => inside() ? t2 : host },
        composedPath: {
          value: () => {
            const path = Event.prototype.composedPath.call(down)
            return inside() ? path : path.slice(path.indexOf(host))
          }
        }
      })
      t2.dispatchEvent(down)
      yield* tick
      assert.isTrue(expanded())
    }))

  it.effect("a toast with dismissible: false ignores Escape and swipes and leaves touch-action alone", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { byId } = yield* mountPage(0, { swipeDirections: ["right"] })
      byId("pin")!.click()
      yield* tick
      const toast = byId("t1")!
      assert.strictEqual(toast.style.getPropertyValue("touch-action"), "")
      press(toast, "Escape")
      drag(toast, 60, 5)
      release(toast, 60)
      yield* tick
      assert.isFalse(toast.hasAttribute("data-ending-style"))
    }))

  it.effect("a drag writes its movement and pauses the timers, and a release at 40px or 0.5px/ms in an allowed direction dismisses", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { byId } = yield* mountPage(200, { swipeDirections: ["right"] })
      const dismissed = () => document.querySelector("output")!.textContent
      const post = byId("post")!
      post.click()
      yield* tick
      const t1 = byId("t1")!
      assert.strictEqual(t1.style.getPropertyValue("touch-action"), "pan-y")

      // 30px, slowly: too short and too slow. The drag shows on the root.
      drag(t1, 30, 20)
      yield* tick
      assert.strictEqual(
        t1.style.getPropertyValue("--toast-swipe-movement-x"),
        "30px"
      )
      assert.strictEqual(t1.style.getPropertyValue("transition"), "none")
      assert.strictEqual(t1.getAttribute("data-swiping"), "")
      release(t1, 30)
      yield* tick
      assert.isNull(t1.getAttribute("data-swiping"))
      assert.strictEqual(t1.style.getPropertyValue("transition"), "")
      assert.strictEqual(dismissed(), "")

      // Far enough, but from a button, against the allowed direction, or
      // cancelled.
      const close = byId("close-t1")!
      drag(close, 60, 20)
      release(close, 60)
      const shadow = t1.appendChild(document.createElement("div"))
        .attachShadow({ mode: "open" })
      const shadowed = shadow.appendChild(document.createElement("button"))
      drag(shadowed, 60, 20)
      release(shadowed, 60)
      drag(t1, -60, 20)
      release(t1, -60)
      drag(t1, 60, 20)
      pointer(t1, "pointercancel", 60, 0)
      yield* tick
      assert.strictEqual(dismissed(), "")
      assert.isNull(t1.getAttribute("data-swiping"))
      assert.strictEqual(
        t1.style.getPropertyValue("--toast-swipe-movement-x"),
        ""
      )
      // An ignored ancestor outside the toast must not block its swipe.
      const text = shadow.appendChild(document.createElement("span"))
      t1.parentElement!.setAttribute("data-swipe-ignore", "")
      drag(text, 30, 20)
      yield* tick
      assert.strictEqual(t1.getAttribute("data-swiping"), "")
      release(text, 30)
      t1.parentElement!.removeAttribute("data-swipe-ignore")

      // A 30px flick after a pause: the speed is the release's.
      pointer(t1, "pointerdown", 0)
      time += 300
      pointer(t1, "pointermove", 15)
      pointer(t1, "pointermove", 30)
      release(t1, 30)
      yield* tick
      assert.strictEqual(dismissed(), "t1")
      assert.strictEqual(t1.getAttribute("data-swipe-direction"), "right")

      // 20px, held past the timeout, then a slow release at 55px.
      post.click()
      yield* tick
      const t2 = byId("t2")!
      drag(t2, 20, 20)
      yield* tick
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.strictEqual(dismissed(), "t1")
      time += 300
      release(t2, 55)
      yield* tick
      assert.strictEqual(dismissed(), "t2")
    }))

  it.effect("swipeDistance and swipeVelocity override the dismissal thresholds", () =>
    Effect.gen(function*() {
      const { byId } = yield* mountPage(0, {
        swipeDirections: ["right"],
        swipeDistance: 45,
        swipeVelocity: 0.11
      })
      const dismissed = () => document.querySelector("output")!.textContent
      const post = byId("post")!
      post.click()
      yield* tick
      const t1 = byId("t1")!

      // 0.0625px/ms: below both thresholds.
      drag(t1, 42, 42)
      release(t1, 42)
      yield* tick
      assert.strictEqual(dismissed(), "")

      // 0.15625px/ms: exceeds the speed threshold alone.
      drag(t1, 20, 8)
      release(t1, 20)
      yield* tick
      assert.strictEqual(dismissed(), "t1")

      // 0.0625px/ms: reaches the distance threshold alone.
      post.click()
      yield* tick
      const t2 = byId("t2")!
      drag(t2, 45, 45)
      release(t2, 45)
      yield* tick
      assert.strictEqual(dismissed(), "t2")
    }))

  it.effect("swipeLock, swipeVelocityType and swipeResistance configure lock, speed and resistance", () =>
    Effect.gen(function*() {
      const { byId, root } = yield* mountPage(0, {
        swipeDirections: ["right"],
        swipeDistance: 45,
        swipeVelocity: 0.11,
        swipeLock: 1,
        swipeVelocityType: "average",
        swipeResistance: { stiffness: 1.5, limit: 20 }
      })
      const dismissed = () => document.querySelector("output")!.textContent
      const post = byId("post")!
      post.click()
      yield* tick
      const t1 = byId("t1")!

      drag(t1, 2, 1)
      assert.strictEqual(t1.style.getPropertyValue("--toast-swipe-movement-x"), "2px")
      release(t1, 2)
      drag(t1, -40, 2)
      assert.closeTo(Number.parseFloat(t1.style.getPropertyValue("--toast-swipe-movement-x")), -11.43, 0.01)
      release(t1, -40)
      yield* tick
      assert.strictEqual(dismissed(), "")

      // Hold drops release speed to 0; average speed still dismisses.
      drag(t1, 35, 2)
      time += 100
      release(t1, 35)
      yield* tick
      assert.strictEqual(dismissed(), "t1")

      // Below the 10px release-speed minimum.
      post.click()
      yield* tick
      const t2 = byId("t2")!
      drag(t2, 8, 2)
      release(t2, 8)
      yield* tick
      assert.strictEqual(dismissed(), "t2")

      // Stationary move before a vertical drag with swipeLock: 0.
      root.setProps({ timeout: 0, swipeDirections: ["up"], swipeLock: 0 })
      post.click()
      yield* tick
      const t3 = byId("t3")!
      pointer(t3, "pointerdown", 0)
      pointer(t3, "pointermove", 0)
      pointer(t3, "pointermove", 0, 1, -45)
      pointer(t3, "pointerup", 0, 0, -45)
      yield* tick
      assert.strictEqual(dismissed(), "t3")
    }))
})

const AboveMessage = UiSchema.TaggedEnum({
  Opened: {},
  Replaced: {},
  Transitioned: {}
})
// Starts beside the replaced portal's TrackDialog and holds that flush's
// commit in a view transition.
const Transition = Mount.make(
  "Transition",
  { args: {}, beforeCommit: true },
  () => Effect.succeed(AboveMessage.Transitioned())
)
const Above = Html.component({
  name: "Above",
  model: Schema.Struct({
    state: Schema.Literals(["closed", "open", "replaced"]),
    transitioned: Schema.Boolean
  }),
  message: AboveMessage
}).make({
  init: () => ({ state: "closed" as const, transitioned: false }),
  update: {
    Opened: ($) => $.evolve({ state: "open" }),
    Replaced: ($) => $.evolve({ state: "replaced" }),
    Transitioned: ($) => $.evolve({ transitioned: true }).viewTransition(["replace"])
  },
  view: (h, { state, transitioned }) =>
    ToastProvider(h, {
      view: (toastProvider) =>
        h.div(
          h.button.attr("id", "open").on("click", AboveMessage.Opened())
            .children("Open"),
          h.button.attr("id", "replace").on("click", AboveMessage.Replaced())
            .children("Replace"),
          toastProvider.viewport(h.div.attr("id", "toasts")),
          state === "replaced" && !transitioned
            ? h.span.onMount(Transition())
            : null,
          Dialog(h, {
            props: { open: state !== "closed" },
            view: (dialog) => {
              const portal = dialog.portal(h.div)?.children(
                dialog.popup(h.div)
              )
              return state === "replaced" ? h.section(portal) : h.div(portal)
            }
          })
        )
    })
})

describe("ToastProvider above a dialog", { concurrent: false }, () => {
  it.effect("the viewport is a popover, shown again after a dialog opens", () =>
    Effect.gen(function*() {
      yield* popovers
      const transitions: Array<() => void> = []
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          ;(document as any).startViewTransition = (update: () => void) => {
            transitions.push(update)
            const done = Promise.resolve()
            return {
              ready: done,
              finished: done,
              updateCallbackDone: done,
              skipTransition: () => {}
            }
          }
        }),
        () => Effect.sync(() => delete (document as any).startViewTransition)
      )
      const shown: Array<string> = []
      const proto = window.HTMLElement.prototype as any
      const show = proto.showPopover
      proto.showPopover = function(this: HTMLElement) {
        shown.push(this.hasAttribute("data-dialog-portal") ? "portal" : this.id)
        return show.call(this)
      }
      const container = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement("div"))),
        (element) => Effect.sync(() => element.remove())
      )
      yield* BrowserHost.mountEffect(Above, {}, container)
      yield* tick
      const viewport = container.querySelector<HTMLElement>("#toasts")!
      assert.strictEqual(viewport.getAttribute("popover"), "manual")
      assert.isTrue(viewport.matches(":popover-open"))
      shown.length = 0
      container.querySelector<HTMLElement>("#open")!.click()
      yield* tick
      assert.deepStrictEqual(shown, ["portal", "toasts"])
      shown.length = 0
      // The new portal shows only once the held transition runs its update.
      container.querySelector<HTMLElement>("#replace")!.click()
      yield* tick
      assert.deepStrictEqual(shown, [])
      transitions.shift()!()
      yield* tick
      assert.deepStrictEqual(shown, ["portal", "toasts"])
    }))
})
