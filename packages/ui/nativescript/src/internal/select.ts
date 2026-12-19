/**
 * `<select>` for `MasonHost`: the element shows its selected option's label
 * and opens the platform's action picker on tap. `<option>` and `<optgroup>`
 * children stay in the logical tree only.
 */
import { Dialogs, type View as NSView } from "@nativescript/core"
import type { Extension, MasonNode, MasonTextNode } from "../MasonHost.ts"

/** @internal */
export interface SelectOption {
  readonly value: string
  readonly label: string
  readonly disabled: boolean
  readonly selected: boolean
}

/** @internal */
export interface SelectTree<N> {
  readonly childrenOf: (node: N) => ReadonlyArray<N>
  readonly tagOf: (node: N) => string | undefined
  readonly textOf: (node: N) => string
  readonly attrOf: (node: N, name: string) => unknown
}

const normalizeLabel = (text: string): string => text.replace(/\s+/g, " ").trim()

/**
 * The options of a select in document order, flattening `<optgroup>`.
 *
 * @internal
 */
export function collectSelectOptions<N>(select: N, tree: SelectTree<N>): Array<SelectOption> {
  const out: Array<SelectOption> = []
  const visit = (node: N, groupDisabled: boolean): void => {
    for (const child of tree.childrenOf(node)) {
      const tag = tree.tagOf(child)
      if (tag === "optgroup") {
        visit(child, groupDisabled || tree.attrOf(child, "disabled") !== undefined)
      } else if (tag === "option") {
        const labelAttr = tree.attrOf(child, "label")
        const label = normalizeLabel(typeof labelAttr === "string" ? labelAttr : tree.textOf(child))
        const rawValue = tree.attrOf(child, "value")
        const selected = tree.attrOf(child, "selected")
        out.push({
          value: typeof rawValue === "string" ? rawValue : label,
          label,
          disabled: groupDisabled || tree.attrOf(child, "disabled") !== undefined,
          selected: selected !== undefined && selected !== false
        })
      }
    }
  }
  visit(select, false)
  return out
}

/**
 * The option a select shows, as a browser picks it: the one whose value
 * matches, else the last `selected` option, else the first enabled one.
 *
 * @internal
 */
export function selectedIndex(options: ReadonlyArray<SelectOption>, value: unknown): number {
  if (typeof value === "string") {
    const byValue = options.findIndex((o) => o.value === value)
    if (byValue >= 0) return byValue
  }
  for (let i = options.length - 1; i >= 0; i--) {
    if (options[i]!.selected) return i
  }
  const firstEnabled = options.findIndex((o) => !o.disabled)
  return firstEnabled >= 0 ? firstEnabled : options.length > 0 ? 0 : -1
}

/**
 * Shows the platform action picker for `options`; resolves to the index the
 * user chose, or `undefined` when cancelled.
 *
 * @internal
 */
export async function presentSelectPicker(
  options: ReadonlyArray<SelectOption>,
  title: string | undefined
): Promise<number | undefined> {
  const choices = options.map((o, i) => ({ o, i })).filter(({ o }) => !o.disabled)
  if (choices.length === 0) return undefined
  // The picker reports the chosen label, so a repeated label gets a
  // zero-width suffix to stay distinguishable.
  const seen = new Map<string, number>()
  const labels = choices.map(({ o }) => {
    const count = seen.get(o.label) ?? 0
    seen.set(o.label, count + 1)
    return o.label + "​".repeat(count)
  })
  const picked = await Dialogs.action({
    ...(title ? { title } : {}),
    actions: labels,
    cancelButtonText: "Cancel"
  })
  const n = labels.indexOf(picked)
  return n >= 0 ? choices[n]!.i : undefined
}

type SelectView = NSView & Record<string, unknown>

type InsertableView = NSView & { insertBefore?: (child: unknown, ref: unknown) => void }

/**
 * `<select>`, `<optgroup>` and `<datalist>` for `MasonHost`.
 *
 * @internal
 */
export function selectExtension(): Extension {
  return {
    make: (host) => {
      const labels = new Map<NSView, MasonTextNode>()
      const dirty = new Set<NSView>()
      const tree: SelectTree<MasonNode> = {
        childrenOf: host.childrenOf,
        tagOf: host.tagOf,
        textOf: host.textOf,
        attrOf: (node, name) => (host.isElement(node) ? (node as SelectView)[name] : undefined)
      }

      const markEnclosingSelect = (start: MasonNode | undefined): void => {
        let cur: MasonNode | undefined = start
        while (cur !== undefined) {
          if (host.isElement(cur) && labels.has(cur)) {
            dirty.add(cur)
            return
          }
          cur = host.parentOf(cur)
        }
      }

      const refresh = (select: NSView): void => {
        const label = labels.get(select)
        if (!label) return
        const opts = collectSelectOptions<MasonNode>(select, tree)
        const index = selectedIndex(opts, (select as SelectView)["value"])
        const text = index >= 0 ? opts[index]!.label : ""
        if (label.data !== `${text} ▾`) label.data = `${text} ▾`
        const anyView = select as SelectView
        if (anyView["aria-label"] == null && anyView["accessibilityLabel"] !== text) {
          anyView["accessibilityLabel"] = text
        }
      }

      const open = (select: NSView): void => {
        const anySelect = select as SelectView
        if (anySelect["disabled"] !== undefined && anySelect["disabled"] !== false) return
        const opts = collectSelectOptions<MasonNode>(select, tree)
        const title = anySelect["aria-label"]
        void presentSelectPicker(opts, typeof title === "string" ? title : undefined).then((index) => {
          if (index === undefined) return
          if (anySelect["value"] === opts[index]!.value) return
          host.events.setSuppressing(true)
          try {
            anySelect["value"] = opts[index]!.value
          } finally {
            host.events.setSuppressing(false)
          }
          refresh(select)
          host.events.emitControlEdit(select)
        })
      }

      return {
        created: (select, tag) => {
          if (tag !== "select") return
          const label = host.createText("")
          const labelView = host.createElement("span") as InsertableView
          labelView.insertBefore?.(label, null)
          ;(select as InsertableView).insertBefore?.(labelView, null)
          labels.set(select, label)
          dirty.add(select)
          if (typeof select.on === "function") select.on("click", () => open(select))
          const anySelect = select as SelectView
          anySelect["accessible"] = true
          anySelect["accessibilityRole"] = "button"
        },
        ownsChildren: (tag) => tag === "select" || tag === "optgroup" || tag === "datalist",
        setAttr: (view, tag) => {
          if (tag === "select" || tag === "option" || tag === "optgroup") {
            markEnclosingSelect(view)
          }
          return false
        },
        inserted: (node) => {
          markEnclosingSelect(node)
        },
        setText: (node) => {
          markEnclosingSelect(host.parentOf(node))
        },
        childrenChanged: (parent) => {
          markEnclosingSelect(parent)
        },
        controlledWritten: (view, _tag, name) => {
          if (name === "value" && labels.has(view)) {
            refresh(view)
            dirty.delete(view)
          }
        },
        removed: (view) => {
          labels.delete(view)
          dirty.delete(view)
        },
        commit: () => {
          if (dirty.size === 0) return
          for (const select of dirty) {
            if (labels.has(select)) refresh(select)
          }
          dirty.clear()
        },
        dispose: () => {
          labels.clear()
          dirty.clear()
        }
      }
    }
  }
}
