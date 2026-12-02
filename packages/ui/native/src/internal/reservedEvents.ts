/**
 * Event names owned by the host: synthesized from touches (`"synthesized"`)
 * or routed as pointer and click events (`"routed"`). Custom views should
 * avoid these names, and hosted views reject them at the type level.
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
