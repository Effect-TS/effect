# create-effect-ui

Starts an [Effect UI](https://github.com/Effect-TS/effect/tree/main/packages/effect/src/ui) web app from a minimal starter or lets you explore one of its [examples](https://github.com/Effect-TS/effect/tree/main/examples/ui).

```sh
pnpm create effect-ui
npm create effect-ui
yarn create effect-ui
bun create effect-ui
```

Choose a directory, then **Starter app** or **Example** and a package manager. The CLI writes the project and installs its dependencies.

The starter has one component in `src/App.ts`, plain CSS, Story, Scene and Play tests, and a DevTools workbench at `/__workbench/` during development. The examples cover browser, terminal and native apps. Terminal scripts use Node.js 26.4+ or Bun. Android needs the Android SDK and a JDK. iOS and macOS need a Mac with Xcode and CocoaPods.

To skip the prompts, pass the choices as arguments or use `--yes`. Non-interactive runs use the same defaults.

```sh
pnpm create effect-ui my-app --yes
```

To start from an example instead, specify its name.

```sh
pnpm create effect-ui my-app --example routing --package-manager pnpm
```

- `--example`, `-e`: defaults to `starter`. Use `--example counter` for the counter. `--help` lists them all.
- `--package-manager`, `-p`: `pnpm`, `npm`, `yarn` or `bun`. Defaults to the one running the command, or pnpm.
- `--yes`, `-y`: use the defaults instead of asking.
- `--force`: write into a directory that is not empty.
- `--no-install`: write the files without installing.

## The project

Each project includes the following files and scripts.

- `typecheck`, `lint` and `format` scripts, plus `test` when the project includes tests. `check` runs them all except `format`.
- A README with launch commands, files to edit and checks for your project.
- `.oxlintrc.json`: the rules Effect itself is linted with, and the Effect rules of [`@effect/tsgo`](https://github.com/Effect-TS/tsgo).
- `dprint.json`: Effect's formatting, which puts each step of a long `pipe` or method chain on its own line.
- `AGENTS.md`: points coding agents at the Effect UI documentation that `effect` installs.

The examples are bundled into the command when it is published, so each version creates projects from the examples of the same Effect release.
