/**
 * Names reserved for host touch gestures or routed native input.
 * Only synthesized events trigger collision warnings; routed events also
 * arrive as ordinary input on custom views.
 *
 * @internal
 */
export const reservedEvents = {
  press: "synthesized",
  pressIn: "synthesized",
  pan: "synthesized",
  click: "routed",
  pointerDown: "routed",
  pointerUp: "routed",
  pointerMove: "routed",
  pointerCancel: "routed",
  pointerEnter: "routed",
  pointerLeave: "routed"
} as const
