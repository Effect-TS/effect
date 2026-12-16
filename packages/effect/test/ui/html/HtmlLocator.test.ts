// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import type { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator, Scene, TestHost } from "effect/ui/testing"
import { Confirm } from "./fixtures/confirm.ts"
import { Menu } from "./fixtures/popover.ts"
import { TodoApp, TodoAppMessage, TodoItem } from "./fixtures/todos.ts"

const el = (
  tag: string,
  attrs: Record<string, string> = {},
  ...children: ReadonlyArray<Locator.Node>
): Locator.Node => ({ tag, attrs, children })
const text = (text: string): Locator.Node => ({ text })

describe("HtmlLocator", () => {
  describe("roles", () => {
    it("come from tags, types and attributes", () => {
      const tree = el(
        "div",
        {},
        el("a", { href: "/" }, text("Home")),
        el("a", {}, text("Not a link")),
        el("input", {}),
        el("input", { type: "checkbox" }),
        el("input", { type: "submit" }),
        el("input", { type: "hidden" }),
        el("input", { type: "search", list: "options" }),
        el("select", {}),
        el("select", { multiple: "" }),
        el("img", { alt: "" }),
        el("div", { role: "alert  status" }),
        el("ul", {}, el("li", {}))
      )
      const roles = Locator.elements(tree).map((node) => HtmlLocator.roleOf(tree, node))
      Assert.equals(roles, [
        undefined,
        "link",
        undefined,
        "textbox",
        "checkbox",
        "button",
        undefined,
        "combobox",
        "combobox",
        "listbox",
        "presentation",
        "alert",
        "list",
        "listitem"
      ])
    })

    it("inherited attributes don't count, as in Locator.attr", () => {
      const link: Locator.Node = {
        tag: "a",
        attrs: Object.create({ href: "/" }),
        children: [text("Home")]
      }
      Assert.equals(HtmlLocator.queryAllByRole(link, "link"), [])
    })

    it("header and footer are landmarks outside sectioning elements only", () => {
      const tree = el(
        "div",
        {},
        el("header", {}),
        el("article", {}, el("header", {}), el("footer", {})),
        el("footer")
      )
      Assert.strictEquals((HtmlLocator.queryAllByRole(tree, "banner")).length, 1)
      Assert.strictEquals((HtmlLocator.queryAllByRole(tree, "contentinfo")).length, 1)
    })

    it("hidden elements, by attribute or property, are left out unless asked for", () => {
      const tree = el(
        "div",
        {},
        el("button", { hidden: "" }, text("A")),
        el("div", { "aria-hidden": "true" }, el("button", {}, text("B"))),
        {
          tag: "button",
          props: { hidden: "until-found" },
          children: [text("Found")]
        },
        {
          tag: "button",
          attrs: { hidden: "" },
          props: { hidden: false },
          children: [text("Shown")]
        },
        {
          tag: "button",
          children: [{
            tag: "span",
            props: { hidden: true },
            children: [text("Remove ")]
          }, text("Save")]
        }
      )
      Assert.equals(HtmlLocator.queryAllByRole(tree, "button").map((node) => HtmlLocator.nameOf(tree, node)), [
        "Shown",
        "Save"
      ])
      Assert.strictEquals((HtmlLocator.queryAllByRole(tree, "button", { hidden: true })).length, 5)
    })

    it("excludes collapsed details content unless hidden is true, looking through slots", () => {
      const help = el("button", {}, text("Help"))
      const summary = el("summary", {}, text("More"), help)
      const slotBody = el("button", {}, text("Slot body"))
      const slot: Locator.Node = { children: [summary, slotBody] }
      const closed = el(
        "details",
        {},
        slot,
        el("summary", {}, el("button", {}, text("Extra"))),
        el("button", {}, text("Delete"))
      )
      const all = ["Help", "Slot body", "Extra", "Delete"]
      const names = (tree: Locator.Node, options?: HtmlLocator.RoleOptions) =>
        HtmlLocator.queryAllByRole(tree, "button", options).map((node) => HtmlLocator.nameOf(tree, node))
      Assert.equals(names(closed), ["Help"])
      Assert.equals(names(closed, { hidden: true }), all)
      Assert.equals(names({ ...closed, props: { open: true } }), all)
      Assert.equals(names({ ...closed, attrs: { open: "" }, props: { open: false } }), ["Help"])
      Assert.equals(names({ ...closed, attrs: { hidden: "" } }), [])
      Assert.isTrue(HtmlLocator.isRendered([help, summary, slot, closed]))
      Assert.isFalse(HtmlLocator.isRendered([slotBody, slot, closed]))
    })

    it("expanded filters by explicit aria-expanded state and reports it in diagnostics", () => {
      const open = el("button", { "aria-expanded": "true" }, text("Details"))
      const closed = el("button", { "aria-expanded": "false" }, text("Details"))
      const plain = el("button", {}, text("Details"))
      const other = el("button", { "aria-expanded": "yes" }, text("Details"))
      const tree = el("div", {}, open, closed, plain, other)
      Assert.strictEquals(
        Locator.get(
          tree,
          HtmlLocator.role("button", { name: "Details", expanded: true })
        ),
        open
      )
      Assert.strictEquals(
        Locator.get(
          tree,
          HtmlLocator.role("button", { name: "Details", expanded: false })
        ),
        closed
      )
      Assert.equals(HtmlLocator.queryAllByRole(tree, "button", { name: "Details" }), [open, closed, plain, other])
      Assert.includes(
        Assert.throws(() =>
          HtmlLocator.getByRole(el("div", {}, plain), "button", {
            name: "Details",
            expanded: false
          }), Error).message,
        "HtmlLocator: nothing has role \"button\", name \"Details\", expanded false. Roles here:\n  button \"Details\""
      )
    })

    it("inert elements and those outside the topmost modal are left out unless asked for", () => {
      const tree = el(
        "div",
        {},
        el("button", {}, text("Behind")),
        {
          tag: "dialog",
          props: { open: "modal" },
          children: [
            el("section", { inert: "" }, el("button", {}, text("Delete"))),
            {
              tag: "section",
              props: { inert: true },
              children: [el("button", {}, text("Archive"))]
            },
            el("button", {}, text("Inside"))
          ]
        }
      )
      Assert.equals(HtmlLocator.queryAllByRole(tree, "button").map((node) => Locator.textOf(node)), ["Inside"])
      Assert.strictEquals((HtmlLocator.queryAllByRole(tree, "button", { hidden: true })).length, 4)
    })

    it("on the DOM, form controls named like the properties and methods it reads don't hide or break the form", () => {
      const names = ["hidden", "inert", "hasAttribute", "getAttribute"]
      const form = document.createElement("form")
      form.innerHTML = names.map((name) => `<input name="${name}">`).join("") +
        "<button>Save</button>"
      // happy-dom doesn't shadow form properties with named controls; a browser does.
      for (const name of names) {
        Object.defineProperty(form, name, {
          value: form.elements.namedItem(name)
        })
      }
      Assert.equals(HtmlLocator.queryAllByRole(form, "button").map((node) => node.textContent), ["Save"])
    })

    it("DOM queries and actions follow the flat tree through shadow hosts and slots, and a modal in a shadow root blocks the rest", () => {
      const app = document.body.appendChild(document.createElement("div"))
      const clicked: Array<string> = []
      const button = (parent: ParentNode, name: string, tag = "button") => {
        const button = parent.appendChild(document.createElement(tag))
        button.addEventListener("click", () => clicked.push(name))
        return button
      }
      const host = (parent: ParentNode, html = "") => {
        const host = parent.appendChild(document.createElement("div"))
        host.attachShadow({ mode: "open" }).innerHTML = html
        return host
      }
      const inertHost = host(app)
      inertHost.inert = true
      button(host(app, "<section inert><slot></slot></section>"), "Slotted")
      Assert.equals(HtmlLocator.queryAllByRole(app, "button"), [])
      Assert.includes(
        Assert.throws(() => HtmlLocator.click(button(inertHost.shadowRoot!, "A")), Error).message,
        "HtmlLocator.click: the element is inert"
      )
      const link = app.appendChild(document.createElement("a"))
      link.href = "#here"
      HtmlLocator.click(button(link, "Link", "span"))
      const modalHost = host(app, "<dialog><slot></slot></dialog>")
      const dialog = modalHost.shadowRoot!.querySelector("dialog")!
      dialog.showModal()
      // happy-dom never matches `:modal`; a browser does here.
      const matches = dialog.matches.bind(dialog)
      dialog.matches = ((selector: string) => selector === ":modal" || matches(selector)) as typeof dialog.matches
      const behind = button(app, "Behind")
      const inModal = button(modalHost, "In modal")
      Assert.equals(HtmlLocator.queryAllByRole(document, "button"), [inModal])
      Assert.includes(Assert.throws(() => HtmlLocator.click(behind), Error).message, "is inert")
      HtmlLocator.click(inModal)
      Assert.equals(clicked, ["Link", "In modal"])
      app.remove()
    })

    it.effect("a closed dialog and what's in it are hidden, and dialogState tells closed, open and modal apart", () =>
      Effect.gen(function*() {
        const dialog = HtmlLocator.role("dialog", { name: "Delete note?" })
        const keep = HtmlLocator.role("button", { name: "Keep" })
        const scene = yield* Scene.make(Confirm, {
          state: "closed",
          acceptEscape: false
        })
        Assert.isUndefined(scene.query(dialog))
        Assert.isUndefined(scene.query(keep))
        Assert.strictEquals(
          HtmlLocator.dialogState(
            scene.get(HtmlLocator.role("dialog", { hidden: true }))
          ),
          "closed"
        )
        scene.click("Ask")
        Assert.strictEquals(HtmlLocator.dialogState(scene.get(dialog)), "modal")
        Assert.defined(scene.query(keep))
        // Escape is rejected by `update`, so the dialog stays modal.
        scene.fire(dialog, "cancel")
        Assert.strictEquals(HtmlLocator.dialogState(scene.get(dialog)), "modal")
        const open = yield* TestHost.mount(Confirm, {
          state: "open" as const,
          acceptEscape: false
        })
        Assert.strictEquals(HtmlLocator.dialogState(open.get(dialog)), "open")
        // A static `open` attribute counts too.
        Assert.strictEquals(HtmlLocator.dialogState(el("dialog", { open: "" })), "open")
        // Match the renderer's handling of non-boolean values.
        Assert.strictEquals(HtmlLocator.dialogState({ tag: "dialog", props: { open: "false" } }), "closed")
        Assert.strictEquals(HtmlLocator.dialogState(document.createElement("dialog")), "closed")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))

    it("a dialog shown as a popover is visible though its open is false; hidden attributes still hide", () => {
      const dialog = (
        attrs: Record<string, string>,
        props: Record<string, unknown>,
        label: string
      ) => ({
        tag: "dialog",
        attrs: { "aria-label": label, ...attrs },
        props,
        children: [{ tag: "button", children: [text(label)] }]
      })
      const tree = el(
        "div",
        {},
        dialog({ popover: "manual" }, { popoverOpen: true }, "As popover"),
        dialog({ popover: "manual" }, { popoverOpen: false }, "Popover closed"),
        dialog({}, { open: false }, "Closed"),
        dialog({}, { open: true }, "Open"),
        dialog(
          { popover: "manual", hidden: "" },
          { popoverOpen: true },
          "Hidden"
        )
      )
      const names = (role: Html.AriaRole) =>
        HtmlLocator.queryAllByRole(tree, role).map((node) => HtmlLocator.nameOf(tree, node))
      Assert.equals(names("dialog"), ["As popover", "Open"])
      Assert.equals(names("button"), ["As popover", "Open"])
      Assert.strictEquals((HtmlLocator.queryAllByRole(tree, "dialog", { hidden: true })).length, 5)
    })

    it.effect("a popover that isn't showing and what's in it are hidden, and popoverState tells", () =>
      Effect.gen(function*() {
        const menu = HtmlLocator.role("menu", { name: "Menu" })
        const rename = HtmlLocator.role("button", { name: "Rename" })
        const scene = yield* Scene.make(Menu, {
          mode: "auto",
          open: false,
          follow: true
        })
        Assert.isUndefined(scene.query(menu))
        Assert.isUndefined(scene.query(rename))
        Assert.strictEquals(
          HtmlLocator.popoverState(
            scene.get(HtmlLocator.role("menu", { hidden: true }))
          ),
          "closed"
        )
        // A parent opening it, as `Set` would: nothing in the view sends that.
        scene.given((model) => ({ ...model, open: true }))
        Assert.strictEquals(HtmlLocator.popoverState(scene.get(menu)), "open")
        // A light dismiss, as the browser host reports it; the Model follows.
        scene.fire(menu, "toggle", {
          open: false,
          newState: "closed",
          oldState: "open"
        })
        Assert.isUndefined(scene.query(menu))
        const root = yield* TestHost.mount(Menu, {
          mode: "manual" as const,
          open: true,
          follow: false
        })
        Assert.strictEquals(HtmlLocator.popoverState(root.get(menu)), "open")
        Assert.strictEquals(HtmlLocator.popoverState(document.createElement("div")), "closed")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
  })

  describe("names", () => {
    it("follow the accessible name order", () => {
      const tree = el(
        "form",
        {},
        el("span", { id: "first" }, text("First")),
        el("span", { id: "last" }, text("name")),
        el("input", {
          "aria-labelledby": "first last",
          "aria-label": "ignored"
        }),
        el("input", { "aria-label": "  Search   site " }),
        el("label", { for: "email" }, text("Email")),
        el("input", { id: "email", title: "ignored" }),
        el(
          "label",
          {},
          el("input", { type: "checkbox" }),
          text(" Remember me")
        ),
        el("input", { type: "submit" }),
        el("input", { type: "button", value: "Go" }),
        el("button", {}, el("img", { alt: "Close" })),
        el("button", { title: "Menu" }),
        el("input", { placeholder: "Notes" }),
        el("fieldset", {}, el("legend", {}, text("Address"))),
        el("h2", {}, text("Section "), el("em", {}, text("two")))
      )
      const names = HtmlLocator.queryAllByRole(tree, "textbox").map((node) => HtmlLocator.nameOf(tree, node))
      Assert.equals(names, ["First name", "Search site", "Email", "Notes"])
      Assert.strictEquals(HtmlLocator.nameOf(tree, HtmlLocator.getByRole(tree, "checkbox")), "Remember me")
      Assert.equals(HtmlLocator.queryAllByRole(tree, "button").map((node) => HtmlLocator.nameOf(tree, node)), [
        "Submit",
        "Go",
        "Close",
        "Menu"
      ])
      Assert.strictEquals(HtmlLocator.nameOf(tree, HtmlLocator.getByRole(tree, "group")), "Address")
      Assert.defined(HtmlLocator.getByRole(tree, "heading", {
        name: "Section two",
        level: 2
      }))
      Assert.defined(HtmlLocator.getByRole(tree, "heading", { name: /two$/ }))
    })

    it("a global RegExp name matches the same on every query", () => {
      const tree = el("div", {}, el("button", {}, text("Save")))
      const save = HtmlLocator.role("button", { name: /Save/g })
      Assert.strictEquals((Locator.all(tree, Locator.and(save, save))).length, 1)
    })

    it("a label that both wraps and names a control counts once", () => {
      const container = document.createElement("div")
      container.innerHTML = `<label for="agreed">Agree <input id="agreed" type="checkbox"></label>`
      Assert.defined(HtmlLocator.getByRole(container, "checkbox", { name: "Agree" }))
    })

    it("associated labels name buttons ahead of their content, behind ARIA names", () => {
      const container = document.createElement("div")
      container.innerHTML = `
        <label>Notifications <button role="switch" aria-checked="false"></button></label>
        <label for="theme">Theme</label><button id="theme">Dark</button>
        <label for="mute">Sound</label><button id="mute" aria-label="Mute">Off</button>
        <span id="help-name">Help</span><label for="help">Ignored</label><button id="help" aria-labelledby="help-name">?</button>
        <label for="volume">Sound <button>Reset</button></label><input id="volume">
        <label>Start <button id="go">Go</button></label><label for="go">later</label>`
      Assert.defined(HtmlLocator.getByRole(container, "switch", { name: "Notifications" }))
      Assert.equals(
        HtmlLocator.queryAllByRole(container, "button").map((node) => HtmlLocator.nameOf(container, node)),
        ["Theme", "Mute", "Help", "Reset", "Start later"]
      )
    })

    it("getByRole lists what's there when nothing matches", () => {
      const tree = el(
        "div",
        {},
        el("button", {}, text("Save")),
        el("a", { href: "/" }, text("Home"))
      )
      Assert.includes(
        Assert.throws(() => HtmlLocator.getByRole(tree, "button", { name: "Cancel" }), Error).message,
        "HtmlLocator: nothing has role \"button\", name \"Cancel\". Roles here:\n  button \"Save\"\n  link \"Home\""
      )
      Assert.includes(
        Assert.throws(() => HtmlLocator.getByRole(el("div", {}, el("p"), el("p")), "paragraph"), Error).message,
        "2 elements"
      )
    })
  })

  describe("trees", () => {
    it("a structural tree tens of thousands of levels deep", () => {
      const button = el("button", {}, text("OK"))
      let wrapped: Locator.Node = button
      for (let depth = 0; depth < 30_000; depth++) {
        wrapped = { children: [wrapped] }
      }
      Assert.strictEquals(Locator.get(el("div", {}, wrapped), Locator.text("OK")), button)
    })

    it.effect("a scene's view value, field values included", () =>
      Effect.gen(function*() {
        const scene = yield* HtmlScene.make(TodoApp, {})
        scene.type(HtmlLocator.role("textbox", { name: "New todo" }), "Read")
        // `.value(text)` sets a property, so the attributes don't hold it.
        const field = scene.get(
          HtmlLocator.role("textbox", { name: "New todo" })
        )
        Assert.isUndefined(field.attrs?.value)
        Assert.strictEquals(HtmlLocator.value(field), "Read")
        Assert.strictEquals(
          scene.get(
            HtmlLocator.label("New todo").pipe(
              Locator.inside(Locator.tag("form"))
            )
          ),
          field
        )
        const item = yield* Scene.make(TodoItem, {
          todo: { id: "1", title: "Read", done: true }
        })
        Assert.isTrue(HtmlLocator.checked(
          item.get(HtmlLocator.role("checkbox", { name: "Read" }))
        ))
        Assert.isUndefined(HtmlLocator.checked(item.get(HtmlLocator.role("button"))))
        Assert.defined(HtmlLocator.getByRole(scene.root, "button", { name: "Clear done" }))
        Assert.strictEquals(
          (scene.all(
            HtmlLocator.role("button").pipe(Locator.inside(Locator.tag("form")))
          )).length,
          1
        )
      }))

    it.effect("a TestHost tree, checked state included", () =>
      Effect.gen(function*() {
        const root = yield* TestHost.mount(TodoApp, {})
        root.send(TodoAppMessage.Draft({ value: "Read" }))
        root.send(TodoAppMessage.Add())
        yield* TestHost.settle
        const box = HtmlLocator.getByRole(root.container, "checkbox", {
          name: "Read",
          checked: false
        })
        Assert.isFalse(HtmlLocator.checked(box))
        Locator.fire(box as TestHost.TestElement, "input", {
          value: "on",
          checked: true
        })
        yield* TestHost.settle
        Assert.isTrue(HtmlLocator.checked(box))
        Assert.strictEquals(
          HtmlLocator.value(
            root.get(HtmlLocator.role("textbox", { name: "New todo" }))
          ),
          ""
        )
        Assert.equals(
          HtmlLocator.queryAllByRole(root.container, "checkbox", {
            checked: true
          }),
          [box]
        )
        Assert.strictEquals((root.all(HtmlLocator.role("listitem"))).length, 1)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))

    it("roots that aren't elements: a document, a fragment, a structural wrapper", () => {
      const doc = document.implementation.createHTMLDocument("")
      doc.body.innerHTML = "<button>One</button>"
      const fragment = document.createDocumentFragment()
      fragment.append(document.createElement("button"))
      const wrapper: Locator.Node = {
        children: [el("button", {}, text("Two"))]
      }
      Assert.equals(HtmlLocator.queryAllByRole(doc, "button").map((node) => node.textContent), ["One"])
      Assert.strictEquals((HtmlLocator.queryAllByRole(fragment, "button")).length, 1)
      Assert.strictEquals(HtmlLocator.getByRole(wrapper, "button", { name: "Two" }), wrapper.children![0])
    })

    it("the DOM", () => {
      const container = document.createElement("div")
      container.innerHTML = `
        <nav aria-label="Main"><a href="/a">A</a><a href="/b">B</a></nav>
        <label>Agree <input type="checkbox" checked></label>
        <table><caption>Totals</caption><tr><th>Item</th><td>3</td></tr></table>`
      Assert.equals(HtmlLocator.queryAllByRole(container, "link").map((node) => node.textContent), ["A", "B"])
      Assert.strictEquals(
        HtmlLocator.getByRole(container, "navigation", { name: "Main" })
          .localName,
        "nav"
      )
      const box = HtmlLocator.getByRole(container, "checkbox", {
        name: "Agree",
        checked: true
      }) as HTMLInputElement
      box.checked = false
      Assert.equals(HtmlLocator.queryAllByRole(container, "checkbox", { checked: true }), [])
      Assert.isFalse(HtmlLocator.checked(box))
      const field = document.createElement("input")
      field.setAttribute("value", "first")
      Assert.strictEquals(HtmlLocator.value(field), "first")
      // The property wins over the attribute, as the user typed it.
      field.value = "typed"
      Assert.strictEquals(HtmlLocator.value(field), "typed")
      Assert.strictEquals(HtmlLocator.nameOf(container, HtmlLocator.getByRole(container, "table")), "Totals")
      Assert.defined(HtmlLocator.getByRole(container, "columnheader", { name: "Item" }))
      Assert.defined(HtmlLocator.getByRole(container, "cell", { name: "3" }))
    })
  })
})
