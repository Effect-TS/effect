---
"effect": patch
---

Leave a click on a `Tooltip` trigger to the page when `closeOnClick` is false. The trigger always took the click, even when it then did nothing, and since the host sends an event only to the innermost element with a handler for it, a click on a trigger inside a clickable row never reached the row. Without `closeOnClick` the trigger now registers no click handler.
