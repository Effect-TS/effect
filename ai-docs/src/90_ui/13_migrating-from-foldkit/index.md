---
title: "Migrating from Foldkit to Effect UI (preview)"
description: "Build and validate a fresh project from Foldkit 0.x Submodels or the Blocks and Layers preview."
---

**Keep the Foldkit 0.x application read-only.** Build a fresh Effect UI project
alongside it. Use the old source and a running build as the reference until
cutover. Never swap dependencies in place. This preview leaves
[Foldkit's support commitment](https://github.com/foldkit/foldkit/issues/1969)
unchanged. Effect UI is experimental. Use the guides shipped with the version
you install.

Port directly from the version you have. Stable apps skip Blocks. Blocks and
Layers apps skip both a return to stable and any intermediate canary upgrades.
For a partial conversion, label each feature separately. The
[API map](../14_foldkit-api-map/LLMS.md) uses these reference points.

| Source  | Reference                                                                                                               | Clues in application code                                            |
| ------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| stable  | [foldkit@0.171.1](https://github.com/foldkit/foldkit/tree/fc919b58e85de5603ca20d15ef7900eb43572d5e)                     | `Runtime.makeApplication`, `Submodel.defineView`, `Update.foldChild` |
| preview | [foldkit@0.170.0-canary.54f8bcd443b4](https://github.com/foldkit/foldkit/tree/54f8bcd443b4fd18952403a3d02e212abf872d58) | `Program.make`, `Block.make`, parent Bindings and handler Layers     |

## 1. Inventory the reference

**Actions**

- Record the source commit, resolved versions of `foldkit`, `@foldkit/ui` and
  `effect` from the lockfile, canary suffix if present, toolchain, deployment
  target and commands that produced the reference build. Both pins expect
  `effect ~4.1.0`. Choose the target version independently.
- From the reference root, search imports, including barrel exports, tests,
  tooling and workspace packages. Run both sets of searches. Follow aliases
  and re-exports to their call sites.

```sh
rg -n 'foldkit|@foldkit/' .
rg -n 'submodel|Got\w+Message|foldChild|reflect\w+|Runtime\.make|execute:' .
rg -n 'Block\.make|make\w*Binding|Composition|InMessage|makeReceive|Program\.make|EffectsLayer' .
```

- Trace each entry through routes, redirects, flags, providers and service
  Layers to pages and shared primitives. List effects, subscriptions, mounts,
  ports, persisted formats, server rendering and tests. For each user journey,
  capture the URL, inputs, visible result, screenshots and external writes
  using test data. Use an existing deployment or an isolated build for this.

**Outputs** — Start plain Markdown notes outside the reference. For each
feature record its source, files, dependencies, baseline and test. Track gaps
alongside it with the affected behavior, proposed decision, owner and evidence.

**Done when** — Every entry point, import and route has a destination or an
open gap. Another person can reproduce the baseline from the recorded inputs.

**Common failures** — A manifest range can hide a canary resolution. Searching
only `src` misses Vite configuration, tests and server entry points.

## 2. Split the Model and choose state owners

**Actions**

In Foldkit a parent often stores its children's Models. In Effect UI **each
mounted component instance owns its Model**. Start with the stable child folds
or the preview Composition's `bindings`. Trace every read and write, including
selectors, startup Commands and reset paths. Give each field and each
Submodel or Block one owner. Keep pure formatting as a view function.

| Foldkit state or interaction                                   | Owner and data flow in Effect UI                                                                                                                                        | Lifetime                                                           |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Rows containing Counter Models                                 | Parent owns IDs and order. Each `Counter(h, { key: String(id) })` owns its count.                                                                                       | Reorder preserves the count. Removing the child ends its lifetime. |
| Title draft seeded by `InitArgs`                               | Editor reads `initialTitle` in `init`. Emit a saved title to the parent.                                                                                                | Key by document ID. Change the key to discard the whole draft.     |
| Parent calls `reflectSelection` or sends `InformedOfSelection` | Parent owns selection. Pass it as a prop and handle a change request via `onEmit`.                                                                                      | A new prop takes effect without remounting.                        |
| Shared session or theme                                        | Render a provider around its readers, or host an app-wide provider with `Component.provide`.                                                                            | Scope it to the subtree or the app.                                |
| Search URL and results                                         | Initialize the root route from `Router.props`, follow `Router.subscription` in the root Model and pass search parameters to the page. Key a Query by the search inputs. | Back and reload reconstruct the search from the URL.               |

A parent cannot send private messages to a child. For a preview `Requested*`
operation, identify the intended result. Lift the value if the parent must
control it. If a parent previously called a child selector, lift the shared
input or have the child emit the fact the parent needs. Convert OutMessages
to child `events`, mapping them to parent messages with `onEmit`. Use a
remount only when **all** local state and scoped work should reset.

**Outputs** — Draw the component tree. Extend the table in your notes with
each field's owner, readers, props, events, key and reset condition. See
[children and keys](../02_composition/10_children.ts) and
[who owns the state](../05_state/10_who-owns-the-state.ts).

**Done when** — Every write has one owner. Walk through editing two rows,
removing the first and navigating away and back. Predict which drafts survive
and which work stops without inspecting another component's Model.

**Common failures** — One giant root preserves the old coupling. Copying
controlled props in `init` loses later changes. Index keys move drafts between
rows. Conditional children lose local state when removed.

## 3. Bootstrap the new project

**Actions**

1. Start in an empty directory outside the reference and any pnpm workspace.
   Use Git, Node.js 26 and pnpm. Check `pnpm view create-effect-ui@latest bin`.
   If it lists a `create-effect-ui` executable, run
   `pnpm create effect-ui new-app --yes`. Version `0.0.0` has no executable
   and fails with `ERR_PNPM_DLX_NO_BIN`. In that case build the
   [pinned starter](https://github.com/Effect-TS/effect/tree/38468f4939c7ef5fe46650b133e13c4e2aa5fe18/packages/ui/create)
   locally and run it from the parent directory.

   ```sh
   git init effect-preview
   git -C effect-preview fetch --depth=1 https://github.com/Effect-TS/effect.git 38468f4939c7ef5fe46650b133e13c4e2aa5fe18
   git -C effect-preview checkout --detach FETCH_HEAD
   pnpm --dir effect-preview install --frozen-lockfile
   pnpm --dir effect-preview --filter create-effect-ui build
   node effect-preview/packages/ui/create/dist/bin.js new-app --yes --package-manager pnpm
   ```

   Both paths install the app's dependencies. Enter `new-app`, record the
   resolved Effect version and move your notes here as `MIGRATION-NOTES.md`.
2. Keep the new manifest and lockfile. Verify `strict` and
   `exactOptionalPropertyTypes`. Set up domain Schemas, services, shared
   components, feature pages and routes using the
   [project layout](../02_composition/70_project-structure.ts). Configure
   environment variables, static assets and hosting rules explicitly.
3. In the [browser entry](../01_basics/10_entry-module.ts), mount the root
   with `BrowserHost.mount` and provide platform Layers such as
   `FetchHttpClient.layer` and, for routed apps, `BrowserRouter.layer`.
   Provide domain Layers near their consumers. Add test Layers and one smoke
   test. Run `pnpm dev` on a separate port.
4. Configure CI to run `pnpm install --frozen-lockfile`, `pnpm typecheck`,
   `pnpm lint`, `pnpm test` and `pnpm build` on the new project.

**Outputs** — An independently deployable shell with its own configuration,
providers, test and CI run.

**Done when** — A clean checkout passes CI and boots with the Foldkit
directory unavailable. The reference is unchanged.

**Common failures** — Copying the old lockfile carries over peer constraints.
Workspace aliases can silently import reference code. An unprovided service
may surface only when the first Command runs.

## 4. Port shared primitives, then features

**Actions**

- Bring over domain codecs and services first. Test them against captured
  payloads. Reuse compatible Effect Layers from the preview, replacing
  Block-specific handlers. Use the [API map](../14_foldkit-api-map/LLMS.md)
  to classify every dependency and log any missing contract.
- Build shared controls and styling once. Verify focus, labels and controlled
  values in isolation. Then port leaf components, pages, routes and the root.
  Move tests with each feature. Keep `init`, `update` and `view` pure.
- For each interaction follow the message through the update, Command,
  result or failure and any emitted event. Recheck cancellation on removal.
  Use the [paired examples](../14_foldkit-api-map/LLMS.md#compare-working-examples)
  to compare one complete journey before starting the next feature.

**Outputs** — Working features with tests, updated ownership decisions and
a disposition for each gap, including a fallback and owner for missing APIs.

**Done when** — Each feature runs with its new providers and matches the
recorded journey or has an explicit difference awaiting review.

**Common failures** — Moving only a Foldkit result's Model drops Commands
and events. Reusing a preview Block Layer unchanged can retain Foldkit at
runtime. Rebuilding a shared control per page duplicates accessibility bugs.

## 5. Validate against the reference

**Actions**

- Replay the inventory side by side with the same fixtures, browser, viewport
  and theme. Compare screenshots, keyboard order, accessible names, focus and
  announcements. Include slow, empty, error, retry and interrupted states.
- Test deep links, redirects, Back, refresh, persisted data and session
  changes. Where applicable compare server HTML and the hydrated first
  interaction. Use [Stories, Scenes and Plays](../10_testing/LLMS.md) to
  isolate differences, then confirm them in the browser.
- Repeat the CI checks on the release commit. Serve the production build
  with `pnpm preview`. Inspect chunks for Foldkit dependencies, compare
  transferred bytes and startup timings under the same conditions, and
  verify static assets and host rewrites in staging.

**Outputs** — Attach route-by-route results, screenshots, checks, build
measurements and the tested commit to the notes. Record accepted differences
with the decision maker and reason.

**Done when** — All required behavior passes, the build meets agreed budgets
and every remaining difference is explicitly accepted. A required unsupported
behavior without an accepted solution blocks cutover.

**Common failures** — Development mode hides production asset errors. Real
writes from both apps can duplicate operations. A green screenshot misses
keyboard and screen reader regressions.

## 6. Cut over and archive

**Actions**

1. Retain the last Foldkit artifact and deployment settings. Rehearse rollback
   in staging, including whether the old app can read data written by the new
   one. Agree on rollback triggers, an observation period and a release owner.
2. With release approval, switch traffic to the validated artifact. Check
   key journeys, errors and latency. If a trigger fires, restore the previous
   deployment, verify recovery and reopen the failed validation checks.
3. After the observation period, retire old deployment jobs and obsolete
   access. Archive the Foldkit project read-only with its commit, build
   instructions and link to the replacement. Keep the evidence in the new
   project.

**Outputs** — Deployment and rollback records, monitoring results and a
link to the archived reference.

**Done when** — Production serves the reviewed build, the owner confirms
the observation period passed and the old project can no longer deploy.

**Common failures** — Archiving early removes the rollback path. Incompatible
storage changes can make restoring the previous binary insufficient.
