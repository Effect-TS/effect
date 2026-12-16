---
"effect": minor
---

CLI flags, arguments, and validation can now use custom services that are inferred when running a command.

`Command.Environment` now matches `Prompt.Environment`. If you annotate the result of `Command.run`, include `Stdio.Stdio` for reading arguments. Include `ChildProcessSpawner` only when your code uses it.

Explicitly annotating a config as `Command.Command.Config` or `Command.Command.FlagConfig` now widens its parser requirements to `unknown`. Use `satisfies` to check the config while preserving its inferred services.

```ts
const flags = { name: Flag.String("name") } satisfies Command.Command.FlagConfig
```
