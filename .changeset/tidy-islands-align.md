---
"effect": patch
---

Keep an empty slot in `Markdown.viewBlocks` for top-level islands that render nothing, so returned nodes stay aligned with `document.blocks`.
