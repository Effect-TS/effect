import {
  ListNavigation,
  Positioning,
  Typeahead,
  VirtualKeyboard
} from "effect/ui/kit"

// These modules have no views; the tiles draw their pure functions' results.

/** The box the Positioning tile places in, in pixels. */
export const stage = { width: 72, height: 44 }

const anchorSize = { width: 18, height: 10 }
const floatingSize = { width: 36, height: 10 }

const options = Positioning.resolveOptions(
  { sideOffset: 3, collisionPadding: 0 },
  { side: "bottom" }
)

const boundary = { x: 0, y: 0, ...stage }

/**
 * Anchor and popup positions. Playing moves the anchor toward the
 * bottom edge, so `place` flips the popup above it.
 */
export const floating = (on: boolean) => {
  const anchor = {
    x: (stage.width - anchorSize.width) / 2,
    y: on ? 30 : 6,
    ...anchorSize
  }
  const placed = Positioning.place({
    anchor,
    popup: floatingSize,
    arrow: null,
    boundary,
    anchorClip: boundary,
    rtl: false,
    options
  })
  return {
    anchor,
    box: { x: placed.x, y: placed.y, ...floatingSize },
    side: placed.side
  }
}

// A phone-sized viewport with a text field focused.
const phone: VirtualKeyboard.Sample = {
  layoutWidth: 390,
  layoutHeight: 760,
  visualHeight: 760,
  visualTop: 0,
  scale: 1,
  smallViewportHeight: 760,
  android: false,
  focused: true
}

/**
 * The fraction of the screen covered by the software keyboard.
 * Playing shrinks the visual viewport to simulate an open keyboard.
 */
export const keyboardCover = (on: boolean): number => {
  const sample = on ? { ...phone, visualHeight: 470 } : phone
  const { band } = VirtualKeyboard.step(
    VirtualKeyboard.initialState(phone),
    sample
  )
  return band === null ? 0 : band.inset / phone.layoutHeight
}

export const listItems = [
  { id: "a", width: 42, disabled: false },
  { id: "b", width: 32, disabled: true },
  { id: "c", width: 48, disabled: false }
] as const

/** Playing simulates ArrowDown, skipping the disabled middle item. */
export const listActive = (on: boolean): string => {
  const enabled = listItems.filter(ListNavigation.available)
  const index = (on
    ? ListNavigation.target("ArrowDown", {
      at: 0,
      last: enabled.length - 1,
      orientation: "vertical",
      loop: "wrap"
    })
    : 0) ?? 0
  return enabled[index]!.id
}

export const typeaheadItems = [
  { label: "Alpha" },
  { label: "Beta" },
  { label: "Gamma" }
] as const

export const typeaheadKey = "g"

export const typeaheadMatch = (on: boolean): number =>
  on
    ? Typeahead.step(Typeahead.initial, typeaheadKey, typeaheadItems)
      .index
    : -1
