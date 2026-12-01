# Composing Effect UI components

A parent declares children in its view, passes them props and maps their
events to its own messages. Each component provides its own Layers with
`Component.provide`.

- **[Children, keys and events](./10_children.ts)**:
  Keyed children, mapping their events and failures, and restarting a child by
  changing its key.
- **[Providing Layers to components](./20_providing-layers.ts)**:
  Commands provided per component, stateful services at the root, and `{
  local: true }`.
- **[Swappable children with Feature.Service](./30_feature-services.ts)**:
  Render a swappable child with `Feature.Service`, implemented differently by
  the app and a story.
- **[Filling a component's slots](./40_slots.ts)**:
  Pass markup and children into a component's named slots, and when to use
  slots over headless.
- **[Keeping children alive with h.keepAlive](./50_keep-alive.ts)**:
  Preserve each tab's draft while hidden, and unmount its editor when the
  tab closes.
- **[Splitting a page into its own chunk with Component.lazy](./60_code-splitting.ts)**:
  Load a page from its own chunk with `Component.lazy`, with a fallback and
  preloading.
- **[Organizing an Effect UI app](./70_project-structure.ts)**:
  Folder layout, `#domain` and `#queries` imports, and where Commands and
  Layers live.
