# create-effect-ui

Starts an [Effect UI](https://github.com/Effect-TS/effect/tree/main/packages/effect/src/ui) app from one of its [examples](https://github.com/Effect-TS/effect/tree/main/examples/ui).

```sh
pnpm create effect-ui
npm create effect-ui
yarn create effect-ui
bun create effect-ui
```

It asks for a directory, an example and a package manager, writes the project and installs it. Pass them as arguments to skip the questions:

```sh
pnpm create effect-ui my-app --example routing --package-manager pnpm
```

- `--example`, `-e`: the example to start from. Defaults to `counter`. `--help` lists them all.
- `--package-manager`, `-p`: `pnpm`, `npm`, `yarn` or `bun`. Defaults to the one running the command, or pnpm.
- `--yes`, `-y`: use the defaults instead of asking.
- `--force`: write into a directory that is not empty.
- `--no-install`: write the files without installing.

## The project

Each project is the example's code with:

- `typecheck`, `test`, `lint` and `format` scripts, next to the example's own `dev` or `start`.
- `.oxlintrc.json`: the rules Effect itself is linted with, and the Effect rules of [`@effect/tsgo`](https://github.com/Effect-TS/tsgo).
- `dprint.json`: Effect's formatting, which puts each step of a long `pipe` or method chain on its own line.
- `AGENTS.md`: points coding agents at the Effect UI documentation that `effect` installs.

The examples are bundled into the command when it is published, so each version creates projects from the examples of the same Effect release.
