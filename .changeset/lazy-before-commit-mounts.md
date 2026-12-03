---
"effect": patch
---

Start a lazy child's `beforeCommit` mounts once its nodes are in the document, so a modal `Dialog` that first renders open inside `Component.lazy` no longer leaves the page, itself included, inert.
