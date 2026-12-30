import type { EventOptions, Handler } from "../View.ts"

const disabledHandler = Symbol("disabledButtonHandler")

interface ActivationOptions extends EventOptions {
  readonly [disabledHandler]: false | { readonly handler: unknown }
}

export const buttonActivation: ActivationOptions = { [disabledHandler]: false }

export const withDisabledButtonHandler = <Msg, Payload>(
  handler: Handler<Msg, Payload>,
  options?: EventOptions
): ActivationOptions => ({ ...options, [disabledHandler]: { handler } })

export const disabledButtonHandler = (
  options: EventOptions | undefined
): ActivationOptions[typeof disabledHandler] | undefined =>
  (options as ActivationOptions | undefined)?.[disabledHandler]
