// Descriptions of unknown values.
//
// A proof quantifies over every value a schema admits. The program may only
// observe an unknown value through its schema: a field the schema does not
// describe, a coercion or an enumeration fails the proof instead of being
// guessed. Choices between alternatives are explored one path each.

export type Schema =
  // An opaque value that the program may store and pass on, never inspect.
  | { readonly kind: "payload" }
  // A mathematical integer.
  | { readonly kind: "integer"; readonly min?: number | undefined; readonly max?: number | undefined }
  | { readonly kind: "boolean" }
  // One specific value, such as undefined or a module constant.
  | { readonly kind: "constant"; readonly value: unknown }
  | { readonly kind: "oneOf"; readonly options: ReadonlyArray<Schema> }
  // An object whose described fields are unknown values. "absent" marks a
  // field that may be missing; with oneOf it describes an optional field.
  | { readonly kind: "object"; readonly fields: Readonly<Record<string, Schema>> }
  // A function of unknown code, with the fields it may be asked for.
  | {
    readonly kind: "function"
    readonly call: Behaviour
    readonly fields?: Readonly<Record<string, Schema>> | undefined
  }
  // An array of unknown length whose elements follow the element schema.
  | { readonly kind: "array"; readonly element: Schema }
  | { readonly kind: "absent" }

// What a call of unknown code does.
//
// - "event": the call is recorded in the log with its arguments and outcome.
//   The function returns a value of the result schema or throws an unknown
//   value. It cannot reach the program's state unless an argument does, which
//   is checked when the call happens, or promised not to matter.
// - "rely": the call may change the program's state as the named relation
//   allows. The state is generalized, the outcome is fresh, and the relation
//   between the state before, the arguments, the state after and the outcome
//   becomes a fact of the path.
// - "split": the call is a step of its own. The piece ends at the call and
//   the next piece starts when it returns, with the outcome as its input.
//   What the callee does is decided by the machine the pieces run in.
export type Behaviour =
  | {
    readonly kind: "event"
    readonly result: Schema
    readonly throws?: boolean | undefined
    // The function may call an argument, once, before it returns.
    readonly calls?: { readonly argument: number; readonly with: Schema } | undefined
    // It may be given the program's state, and leaves it as it is.
    readonly harmless?: boolean | undefined
  }
  | { readonly kind: "rely"; readonly relation: string; readonly result: Schema; readonly throws?: boolean | undefined }
  | { readonly kind: "split"; readonly result: Schema; readonly throws?: boolean | undefined }

export const payload: Schema = { kind: "payload" }
export const integer = (min?: number, max?: number): Schema => ({ kind: "integer", min, max })
export const boolean: Schema = { kind: "boolean" }
export const constant = (value: unknown): Schema => ({ kind: "constant", value })
export const oneOf = (...options: ReadonlyArray<Schema>): Schema => ({ kind: "oneOf", options })
export const object = (fields: Readonly<Record<string, Schema>>): Schema => ({ kind: "object", fields })
export const fn = (call: Behaviour, fields?: Readonly<Record<string, Schema>>): Schema => ({
  kind: "function",
  call,
  fields
})
export const split = (result: Schema, throws = true): Behaviour => ({ kind: "split", result, throws })
export const event = (
  result: Schema,
  throws = true,
  calls?: { readonly argument: number; readonly with: Schema }
): Behaviour => ({ kind: "event", result, throws, calls })
export const harmless = (result: Schema, throws = true): Behaviour => ({
  kind: "event",
  result,
  throws,
  harmless: true
})
export const rely = (relation: string, result: Schema, throws = false): Behaviour => ({
  kind: "rely",
  relation,
  result,
  throws
})
export const array = (element: Schema): Schema => ({ kind: "array", element })
export const absent: Schema = { kind: "absent" }
export const callback = (result: Schema = payload): Schema => fn({ kind: "event", result, throws: true })
