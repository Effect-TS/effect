---
"effect": minor
---

CLI flags, arguments, and validation can now use custom services that are inferred when running a command.

Explicitly annotating a config as `Command.Command.Config` or `Command.Command.FlagConfig` now widens its parser requirements to `unknown`. Use `satisfies` to check the config while preserving its inferred services.

```ts
const flags = { name: Flag.String("name") } satisfies Command.Command.FlagConfig
```
