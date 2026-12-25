import type * as Html from "../Html.ts"

export const pointerTypeOf = (event: Event): Html.PointerType | undefined => {
  const type = (event as { readonly pointerType?: unknown }).pointerType
  return type === "mouse" || type === "touch" || type === "pen" || type === ""
    ? type
    : undefined
}

/**
 * Whether a `pointerdown` is a screen reader's press, which no finger or mouse
 * makes: it has no size, or no pressure and the size of a mouse with no button
 * held, or on iOS a touch under a pixel. On Android a finger can have no size,
 * and TalkBack's mouse holds a button.
 */
export const isVirtualPress = (event: Event): boolean => {
  const { buttons, detail, height, pointerType, pressure, view, width } = event as PointerEvent
  const android = /android/i.test(view?.navigator.userAgent ?? "")
  return (width === 0 && height === 0 && !android) ||
    (pressure === 0 && detail === 0 &&
      (pointerType === "touch"
        ? width < 1 && height < 1 && (width > 0 || height > 0)
        : pointerType === "mouse" && width === 1 && height === 1 && (buttons === 0 || android)))
}

export const modifiers = (event: Event) => {
  const e = event as KeyboardEvent
  return {
    shift: e.shiftKey === true,
    ctrl: e.ctrlKey === true,
    alt: e.altKey === true,
    meta: e.metaKey === true
  }
}
