---
"@effect/ui-opentui": patch
---

Fix OpenTUI apps failing with errors such as `EditBuffer is destroyed` or `Native scene is destroyed` when a message updates the view after `OpenTuiCommand.quit()`. Mounts no longer start on, or send new args to, a destroyed renderable.
