---
"effect": patch
---

Add `p.part(base, decorate)` to headless components, which decorates an existing part, such as a child's, with the component's own attributes and handlers while keeping its signature: `popup: p.part(dialog.popup, (b) => b.class("dialog-popup"))`.
