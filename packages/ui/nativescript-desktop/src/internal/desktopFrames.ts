/**
 * The host core `WindowsHost` and `LinuxHost` share: after each flush it lays
 * the tree out and hands a backend a flat list of absolutely positioned
 * items, one per element drawn, and opens a dialog window per open modal.
 */
import type * as Renderer from "effect/ui/Renderer"
import { estimateTextSize, type LayoutNode, layoutTree, measureNode, type Rect } from "./desktopLayout.ts"
import { type ComputedBoxStyle, paletteOf, resolveDesktopStyle, type RgbaColor } from "./desktopStyles.ts"
import {
  activate,
  collectDialogs,
  currentValue,
  type DesktopNode,
  dialogWantsOpen,
  elementChildren,
  fire,
  layoutOf,
  makeNodeFields,
  makeTreeHost,
  setLayout,
  userEdit
} from "./desktopTree.ts"

/** @internal */
export interface FrameItem<N> {
  readonly node: N
  /** Relative to the window's or dialog's content. */
  readonly frame: Rect
  readonly style: ComputedBoxStyle
  readonly text: string | undefined
  readonly isInteractive: boolean
  readonly isInput: boolean
  readonly inputValue: string
  readonly placeholder: string
}

/** @internal */
export interface FrameHost<N, Item> {
  readonly host: Renderer.Host<N>
  readonly root: N
  readonly relayout: () => void
  readonly items: () => ReadonlyArray<Item>
  readonly dialogItems: (dialog: N) => ReadonlyArray<Item>
  readonly click: (node: N, x?: number, y?: number) => void
  readonly input: (node: N, value: string) => void
  readonly dispose: () => void
}

const DIALOG_WIDTH = 420
const DIALOG_MIN_HEIGHT = 240

const inlineText = <N extends DesktopNode<N>>(node: N): string => {
  if (node.kind === "text") return node.text
  let out = ""
  for (const child of node.children) {
    if (child.kind === "text") out += child.text
    else if (child.tag === "span") out += inlineText(child)
  }
  return out
}

const hasBlockChildren = <N extends DesktopNode<N>>(node: N): boolean =>
  elementChildren(node).some((child) => child.tag !== "span")

const isInteractive = <N extends DesktopNode<N>>(node: N): boolean =>
  node.tag === "button" || node.tag === "a" || node.handlers["click"] !== undefined

/**
 * The topmost interactive or input item at `(x, y)`.
 *
 * @internal
 */
export const hitTest = <Item extends FrameItem<unknown>>(
  items: ReadonlyArray<Item>,
  x: number,
  y: number
): Item | undefined => {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (!item.isInteractive && !item.isInput) continue
    const f = item.frame
    if (x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height) return item
  }
  return undefined
}

/** @internal */
export const makeFrameHost = <N extends DesktopNode<N>, Item>(config: {
  readonly getViewportWidth: () => number
  readonly getDarkMode: () => boolean
  readonly runsMounts: boolean
  readonly onTitle?: ((title: string) => void) | undefined
  readonly toItem: (item: FrameItem<N>, index: number) => Item
  readonly render: (items: ReadonlyArray<Item>, contentHeight: number, viewportWidth: number, dark: boolean) => void
  readonly openDialog?:
    | ((
      dialog: N,
      items: ReadonlyArray<Item>,
      width: number,
      height: number,
      dark: boolean,
      onClose: () => void
    ) => unknown)
    | undefined
  readonly updateDialog?:
    | ((handle: unknown, items: ReadonlyArray<Item>, width: number, height: number, dark: boolean) => void)
    | undefined
  readonly closeDialog?: ((handle: unknown) => void) | undefined
  readonly dispose?: (() => void) | undefined
}): FrameHost<N, Item> => {
  const make = (kind: DesktopNode<N>["kind"], tag: string, text: string) => makeNodeFields<N>(kind, tag, text) as N
  const root = make("root", "#root", "")
  const openDialogs = new Map<N, { readonly handle: unknown; items: ReadonlyArray<Item> }>()
  let latestItems: ReadonlyArray<Item> = []

  const buildLayoutNode = (node: N, inheritedColor: RgbaColor, dark: boolean, isDialogRoot: boolean): LayoutNode => {
    const style = resolveDesktopStyle(node.tag, node.className, node.attrs, inheritedColor, dark)
    if (isDialogRoot) {
      style.display = "flex"
      style.flexDirection = "column"
      style.padTop =
        style.padRight =
        style.padBottom =
        style.padLeft =
          20
      style.gap = 12
      style.fullWidth = true
    }
    const isPortal = !isDialogRoot && node.tag === "dialog"
    const blocks = hasBlockChildren(node)
    const text = !blocks && node.tag !== "input" ? inlineText(node).trim() : ""
    const ln: LayoutNode = {
      tag: node.tag,
      isPortal,
      style,
      text: text.length > 0 ? text : undefined,
      children: blocks && !isPortal
        ? elementChildren(node).map((child) => buildLayoutNode(child, style.color, dark, false))
        : [],
      frame: { x: 0, y: 0, width: 0, height: 0 }
    }
    setLayout(node, ln)
    return ln
  }

  const flatten = (node: N, offsetX: number, offsetY: number, out: Array<Item>, isDialogRoot: boolean): void => {
    const ln = layoutOf(node)
    if (!ln || ln.style.display === "none" || (ln.isPortal && !isDialogRoot)) return
    const frame: Rect = {
      x: offsetX + ln.frame.x,
      y: offsetY + ln.frame.y,
      width: ln.frame.width,
      height: ln.frame.height
    }
    out.push(config.toItem({
      node,
      frame,
      style: ln.style,
      text: ln.text,
      isInteractive: isInteractive(node),
      isInput: node.tag === "input",
      inputValue: currentValue(node),
      placeholder: node.attrs["placeholder"] ?? ""
    }, out.length))
    if (hasBlockChildren(node)) {
      for (const child of elementChildren(node)) flatten(child, frame.x, frame.y, out, false)
    }
  }

  const close = (dialog: N): void => {
    const entry = openDialogs.get(dialog)
    if (entry === undefined) return
    openDialogs.delete(dialog)
    config.closeDialog?.(entry.handle)
  }

  const syncDialogs = (dark: boolean): void => {
    const found = collectDialogs(root)
    for (const dialog of Array.from(openDialogs.keys())) {
      if (!found.includes(dialog)) close(dialog)
    }
    for (const dialog of found) {
      const entry = openDialogs.get(dialog)
      if (!dialogWantsOpen(dialog)) {
        close(dialog)
        continue
      }
      const ln = buildLayoutNode(dialog, paletteOf(dark).foreground, dark, true)
      const height = Math.max(DIALOG_MIN_HEIGHT, measureNode(ln, DIALOG_WIDTH, estimateTextSize).height + 16)
      layoutTree(ln, 0, 0, DIALOG_WIDTH, height, estimateTextSize)
      const items: Array<Item> = []
      flatten(dialog, 0, 0, items, true)
      if (entry === undefined) {
        const handle = config.openDialog?.(dialog, items, DIALOG_WIDTH, height, dark, () => {
          if (!openDialogs.delete(dialog)) return
          fire(dialog, "cancel", { cancelable: true })
        })
        openDialogs.set(dialog, { handle, items })
      } else {
        entry.items = items
        config.updateDialog?.(entry.handle, items, DIALOG_WIDTH, height, dark)
      }
    }
  }

  const relayout = (): void => {
    const dark = config.getDarkMode()
    const viewportW = Math.max(320, config.getViewportWidth())
    const primary = elementChildren(root)[0]
    if (primary) {
      const ln = buildLayoutNode(primary, paletteOf(dark).foreground, dark, false)
      const totalH = Math.max(measureNode(ln, viewportW, estimateTextSize).height, 100)
      layoutTree(ln, 0, 0, viewportW, totalH, estimateTextSize)
      const items: Array<Item> = []
      flatten(primary, 0, 0, items, false)
      latestItems = items
      config.render(items, totalH, viewportW, dark)
    }
    syncDialogs(dark)
  }

  const host = makeTreeHost<N>({
    make,
    commit: relayout,
    runsMounts: config.runsMounts,
    onTitle: config.onTitle
  })

  return {
    host,
    root,
    relayout,
    items: () => latestItems,
    dialogItems: (dialog) => openDialogs.get(dialog)?.items ?? [],
    click: (node, x, y) => activate(node, x, y),
    input: (node, value) => userEdit(node, value, ["input", "change"], relayout),
    dispose: () => {
      for (const entry of openDialogs.values()) config.closeDialog?.(entry.handle)
      openDialogs.clear()
      config.dispose?.()
    }
  }
}
