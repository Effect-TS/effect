---
"effect": minor
---

CLI prompts now infer custom service requirements from validators, file filters and `Prompt.Custom` handlers, and `withFallbackPrompt` adds them to the command's parser requirements.

### Breaking changes

- `Prompt.Any` is now `Prompt<unknown, unknown>` and `Prompt.isPrompt` narrows to it, so running such a prompt requires `unknown` services. Use `Prompt.Prompt<unknown>` for prompts that need no custom services.
- `Parameters<typeof Prompt.String>[0]`, and the same for `Hidden`, `Password`, `List`, `Int`, `Number`, `Date` and `File`, now allows any services, so a prompt built from it has `unknown` requirements. Use the exported option types such as `Prompt.TextOptions` instead.
