# Bundle size

Bundle sizes of small `effect/ui` clients, bundled with Vite against the packed `effect` package as an external consumer would. Run from the repository root, after `pnpm build`:

```sh
pnpm bundle-size-ui [--app <name>]... [--development] [--package <dir>] [--json <file>] [--base <file>] [--output <file>]
```

Fixtures: `effect-only.ts` (the Effect-only client baseline) and the UI apps `counter` (`counter.ts`), `features` (`features.ts`: a Layer, a slot, a failure fallback and the message log), and `menu` (`menu.ts`: one `effect/ui/kit` `Menu` with a trigger, positioner, popup and item). Every app is measured unless `--app` picks some. Each bundle runs in happy-dom before it counts. Added gzip bytes are an app's total minus the separately bundled Effect-only client.

| Option          | Effect                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `--development` | bundle without the `production` export condition, keeping development-only checks                                                              |
| `--package`     | path to the built `effect` package directory to pack (defaults to `packages/effect`)                                                           |
| `--json`        | write the result to a file                                                                                                                     |
| `--base`        | add deltas against an earlier `--json` file; an older single-app file compares the counter only, and a missing file is reported as unavailable |
| `--output`      | write the Markdown section body (without heading) to a file                                                                                    |

The table is also appended to `$GITHUB_STEP_SUMMARY` when that is set.
