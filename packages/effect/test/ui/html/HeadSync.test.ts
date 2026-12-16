// @vitest-environment happy-dom
import { Assert } from "effect/testing"
import type * as HtmlHeadModule from "effect/ui/html/HtmlHead"
import { afterEach, describe, it, vi } from "vitest"

const hosts: Array<{ readonly dispose: () => void }> = []

afterEach(() => {
  for (const host of hosts.splice(0)) host.dispose()
  document.head.innerHTML = ""
  document.title = ""
  for (const element of [document.documentElement, document.body]) {
    for (const name of element.getAttributeNames()) {
      element.removeAttribute(name)
    }
  }
})

const freshHost = async (options?: { readonly htmlHead?: boolean }) => {
  vi.resetModules()
  if (options?.htmlHead === true) await import("effect/ui/html/HtmlHead")
  const BrowserHost = await import("effect/ui/html/BrowserHost")
  const warnings: Array<string> = []
  const host = BrowserHost.makeHost(document, {
    warn: (message) => warnings.push(message)
  })
  hosts.push(host)
  return { apply: host.head!, warnings }
}

const meta = (name: string, content: string): HtmlHeadModule.Meta => ({
  _tag: "Meta",
  key: undefined,
  name,
  property: undefined,
  content
})

const literal = (
  entries: ReadonlyArray<HtmlHeadModule.Meta>
): HtmlHeadModule.HtmlHead => ({
  title: "App",
  meta: entries,
  links: [],
  styles: [],
  jsonLd: [],
  html: { lang: "en", dir: undefined, class: [], data: {} },
  body: { class: ["dark"], data: {} }
})

// Every test syncs the one global document.
describe("BrowserHost head", {
  concurrent: false
}, () => {
  it("syncs only the title in an app that imports nothing from HtmlHead, the only head it can write", async () => {
    document.head.innerHTML = `<title>Shell</title><meta name="robots" content="noindex">`
    const { apply, warnings } = await freshHost()
    apply({ title: "Ada" })
    Assert.strictEquals(document.title, "Ada")
    apply({ title: undefined })
    Assert.strictEquals(document.title, "Shell")
    apply({ title: "Grace" })
    Assert.strictEquals(document.title, "Grace")
    Assert.notNull(document.head.querySelector("meta[name=robots]"))
    Assert.equals(warnings, [])
    hosts.splice(0).forEach((host) => host.dispose())
    Assert.strictEquals(document.title, "Shell")
  })

  it("warns once when an unmarked title shadows the marked one, without HtmlHead", async () => {
    document.head.innerHTML = `<title>Shell</title><title data-eui>Server</title>`
    const { apply, warnings } = await freshHost()
    apply({ title: "Ada" })
    apply({ title: "Grace" })
    Assert.equals(warnings, [
      "Head: an unmarked <title> comes before the marked one, so the browser shows the shell's"
    ])
  })

  it("syncs a literal head, adopts wanted server tags, and removes unwanted ones, with HtmlHead", async () => {
    document.head.innerHTML = `<title data-eui>Old</title><meta name="description" content="About" data-eui>` +
      `<meta name="robots" content="noindex" data-eui>`
    const kept = document.head.querySelector("meta[name=description]")
    const { apply, warnings } = await freshHost({ htmlHead: true })
    apply(literal([meta("description", "About"), meta("author", "Ada")]))
    Assert.strictEquals(document.title, "App")
    Assert.strictEquals(document.head.querySelector("meta[name=description]"), kept)
    Assert.strictEquals(
      document.head.querySelector("meta[name=author][data-eui]")?.getAttribute(
        "content"
      ),
      "Ada"
    )
    Assert.isNull(document.head.querySelector("meta[name=robots]"))
    Assert.strictEquals(document.documentElement.getAttribute("lang"), "en")
    Assert.strictEquals(document.body.className, "dark")
    Assert.equals(warnings, [])
  })

  it("returns the empty HtmlHead shape for an Html component without importing HtmlHead", async () => {
    vi.resetModules()
    const [
      { Component, Head, Renderer },
      Html,
      { TestHost },
      { Effect, Schema }
    ] = await Promise.all([
      import("effect/ui"),
      import("effect/ui/html/Html"),
      import("effect/ui/testing"),
      import("effect")
    ])
    const page = (name: string, title?: string) =>
      Html.component({
        name,
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        head: title === undefined ? undefined : () => [Head.title(title)],
        view: (h) => h.div(name)
      })
    const empty = {
      title: undefined,
      meta: [],
      links: [],
      styles: [],
      jsonLd: [],
      html: { lang: undefined, dir: undefined, class: [], data: {} },
      body: { class: [], data: {} }
    }
    const prerendered = await Effect.runPromise(
      Renderer.prerender(page("Plain"), {})
    )
    Assert.equals(prerendered.head, empty)
    const mounted = await Effect.runPromise(
      Effect.gen(function*() {
        const root = yield* TestHost.mount(page("Titled", "Ada"), {})
        yield* TestHost.settle
        return root.head<HtmlHeadModule.HtmlHead>()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
    Assert.equals(mounted, { ...empty, title: "Ada" })
    const custom = Component.define({
      name: "Custom",
      model: Schema.Null,
      message: Schema.Never,
      elements: {
        ...Html.vocabulary,
        head: { merge: () => 42, title: () => undefined }
      }
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.div("custom")
    })
    Assert.strictEquals<unknown>((await Effect.runPromise(Renderer.prerender(custom, {}))).head, 42)
    const ChildWithFold = Component.define({
      name: "ChildWithFold",
      model: Schema.Null,
      message: Schema.Never,
      elements: {
        ...Html.vocabulary,
        head: {
          merge: () => ({ title: "custom" }),
          title: (head: any) => head.title
        }
      }
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.div("child")
    })
    const RootWithTitledHtml = Html.component({
      name: "RootWithTitledHtml",
      model: Schema.Null,
      message: Schema.Never
    }).make({
      init: () => null,
      update: ($) => $.model,
      head: () => [Head.title("root")],
      view: (h) => h.div(ChildWithFold(h, { key: "child", props: {} }))
    })
    Assert.equals((await Effect.runPromise(Renderer.prerender(RootWithTitledHtml, {}))).head, {
      ...empty,
      title: "custom"
    })
  })
})
