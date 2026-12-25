---
"effect": patch
---

Fix presses on `Slider`, `Button`, `Checkbox`, `RadioGroup`, `CheckboxGroup` and `Switch`:

- A finger that scrolls the page past a `Slider` leaves it alone, `pointercancel` and Escape take a drag back, and a quick tap focuses the thumb.
- A press on a disabled `Button` does not reach the parts stacked on it.
- Enter on a `Checkbox` or a `RadioGroup` submits the form.
- A required `RadioGroup` asks to select one of the options.
- A `CheckboxGroup` parent mixed by a nested group ticks every member.
- A press focuses a `Checkbox` or a `Switch` in Safari.
