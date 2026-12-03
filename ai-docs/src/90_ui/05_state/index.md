---
title: "Owning and sharing state in Effect UI"
description: "Props or the Model, state shared with descendants or the whole app, Atoms, and what Back and forward restore."
---

Each value has one owner: a caller's prop, a component's Model, a headless
owner of shared state, or an effect Atom.

State that many components read has an owner in one of two places:

- Rendered in the tree, around the components that read it: state for one
  subtree, which goes when the subtree does.
- Hosted on the root with `Component.withProviders`: app-wide state, such
  as the theme, the session or a collapsed sidebar.
