---
"effect": patch
---

Fix `Select`, `Combobox` and `Autocomplete` for touch, screen readers and composed text, and add `Highlighted` to the events of `Select`:

- `Select` reports `Highlighted`, as `Combobox` does. An `onEmit` that is a record of all events has to list it.
- A list filters while an Android keyboard composes, and typing finds `École` for `eco`.
- A screen reader's press opens a popup once, and a held Enter acts once.
- Alt+ArrowDown opens and Alt+ArrowUp closes a `Select` or `Combobox`.
- The input in a popup belongs to no form, and gets focus back after a press in its popup.
- The list keeps its place as the search is cleared, and its side while the user types.
- A pointer at rest no longer takes the highlight of a `Select` from the arrow keys.
- The separator has no role in a listbox, and a press on the label shows the focus ring. `HtmlCommand.Focus` takes `focusVisible`.
