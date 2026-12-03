## Lazy UI hill-climb tools

Base: `07c9262e73e9e594838d60426f441da52d0b3d93`. Run every script from the root of the measured effect checkout.

- `base-bundle-size.json`: `pnpm bundle-size-ui` measured once at the base. Compare a round with `pnpm bundle-size-ui --base <path>/base-bundle-size.json` after `pnpm build` in `packages/effect`.
- `profile.mjs <variant:op> [steps] [top]`: bundles the rows benchmark unminified, runs one operation many times in Chromium (`CHROMIUM` or Playwright's) and prints self and inclusive ms per step.
- `prof.mjs <file.cpuprofile> [top]`: the same table from a saved profile, such as one from Chromium DevTools.
- `clear-breakdown.mjs [root] [steps]`: splits lazy clear1k into time inside the native `tbody.textContent = ""` and everything else, and times hand-written removals of 1000 rows, laid out or not. Give a base archive as `root` to compare.
- `sizes.mjs [root]`: quick esbuild gzip sizes of counter, features, menu and rows from `packages/effect/src`. Use it for direction only; `bundle-size-ui` is the measure.
- `modsize.mjs <files...>`: minified and gzip bytes of single modules, to compare one file with its base copy.
- `modules.mjs <entry> [n]`: minified bytes per input module of a bundle.

The measure is two runs of `pnpm bench-ui --base 07c9262e --rounds 5`, scored by the lowest of the nine median improvements, taking the worse run.
