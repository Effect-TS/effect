import * as Arbitrary from "../../Arbitrary.ts"
import * as Cause from "../../Cause.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Formatter from "../../Formatter.ts"
import { chooseAvailable, registerFailureKey } from "../../internal/arbitrary/runner.ts"
import * as Option from "../../Option.ts"
import { hasProperty } from "../../Predicate.ts"
import * as Schema from "../../Schema.ts"
import type {
  Command,
  CommandCall,
  Commands,
  commands as makeCommandsArbitrary,
  CommandsFailure,
  CommandsRun,
  CommandStep,
  Reference,
  Resolve
} from "../TestModel.ts"
import { canonical } from "./regression.ts"

const ReferenceTypeId = "~effect/testing/TestModel/Reference"

class ReferenceImpl {
  readonly [ReferenceTypeId] = ReferenceTypeId
  readonly id: number
  constructor(id: number) {
    this.id = id
  }
  toString() {
    return `$${this.id}`
  }
}

const isReference = (u: unknown): u is ReferenceImpl => hasProperty(u, ReferenceTypeId)

// `seen` guards against cycles and shared substructures.
function usesReferenceOutside(scope: ReadonlySet<ReferenceImpl>, value: unknown): boolean {
  const seen = new Set<object>()
  const visit = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null || seen.has(value)) return false
    seen.add(value)
    if (isReference(value)) return !scope.has(value)
    if (value instanceof Map) {
      for (const [key, item] of value) {
        if (visit(key) || visit(item)) return true
      }
    }
    if (value instanceof Set) {
      for (const item of value) {
        if (visit(item)) return true
      }
    }
    for (const key of Reflect.ownKeys(value)) {
      if (
        Object.prototype.propertyIsEnumerable.call(value, key) && visit((value as Record<PropertyKey, unknown>)[key])
      ) return true
    }
    return false
  }
  return visit(value)
}

type AnyCommand<M> = Command<M, any, any, any, any>

interface Definition<M> {
  readonly initial: M
  readonly commands: ReadonlyArray<AnyCommand<M>>
  readonly invariant: ((model: M, resolve: Resolve) => boolean | Effect.Effect<boolean, unknown, any>) | undefined
}

interface Planned {
  readonly command: number
  readonly args: unknown
  readonly reference: ReferenceImpl
}

interface Program<M> {
  readonly definition: Definition<M>
  readonly steps: ReadonlyArray<Planned>
  // The model before each step, followed by the final model.
  readonly models: ReadonlyArray<M>
}

const programs = new WeakMap<object, Program<any>>()

class CommandsImpl {
  readonly steps: ReadonlyArray<CommandCall>
  constructor(steps: ReadonlyArray<CommandCall>) {
    this.steps = steps
  }
  toString() {
    if (this.steps.length === 0) return "Commands()"
    const lines = this.steps.map((step) =>
      `  ${step.reference} = ${step.command}(${step.args === undefined ? "" : Formatter.format(step.args)})`
    )
    return `Commands(\n${lines.join("\n")}\n)`
  }
}

function makeCommands<M>(program: Program<M>): Commands<M, never> {
  const commands = new CommandsImpl(program.steps.map((step) => ({
    command: program.definition.commands[step.command].name,
    args: step.args,
    reference: step.reference as unknown as Reference<unknown>
  })))
  programs.set(commands, program)
  return commands as unknown as Commands<M, never>
}

interface State<M> {
  readonly model: M
  readonly scope: Set<ReferenceImpl>
}

/** @internal */
export function commands<M, R>(
  options: Parameters<typeof makeCommandsArbitrary<M, R>>[0]
): Arbitrary.Arbitrary<Commands<M, R>> {
  const names = new Set<string>()
  for (const command of options.commands) {
    if (names.has(command.name)) {
      throw new Error(`TestModel.commands: duplicate command name ${JSON.stringify(command.name)}`)
    }
    names.add(command.name)
  }
  const definition: Definition<M> = {
    initial: options.initial,
    commands: options.commands.slice(),
    invariant: options.invariant
  }
  const advance = (model: M, planned: Planned) => {
    const command = definition.commands[planned.command]
    return command.next === undefined
      ? model
      : command.next(model, planned.args, planned.reference as unknown as Reference<unknown>)
  }
  const valid = (model: M, scope: Set<ReferenceImpl>, planned: Planned) => {
    const command = definition.commands[planned.command]
    return !usesReferenceOutside(scope, planned.args) &&
      (command.args === undefined || command.args(model) !== undefined) &&
      (command.precondition === undefined || command.precondition(model, planned.args))
  }
  const sequences = Arbitrary.unfold<State<M>, Arbitrary.Arbitrary<Planned>, Planned>({
    initial: () => ({ model: definition.initial, scope: new Set() }),
    minLength: options.minCommands ?? 1,
    maxLength: options.maxCommands,
    choose: ({ model }, position) => {
      const reference = new ReferenceImpl(position)
      const choices: Array<Arbitrary.Arbitrary<Planned>> = []
      for (const [index, command] of definition.commands.entries()) {
        const args = command.args === undefined ? Arbitrary.Constant(undefined) : command.args(model)
        if (args !== undefined) {
          choices.push(Arbitrary.map(args, (args) => ({ command: index, args, reference })))
        }
      }
      return chooseAvailable(choices)
    },
    step: ({ model, scope }, planned) => {
      if (!valid(model, scope, planned)) return Option.none()
      // Each fold starts with a fresh set. Only accepted decisions bind references.
      scope.add(planned.reference)
      return Option.some([planned, { model: advance(model, planned), scope }] as const)
    }
  })
  const arbitrary = Arbitrary.map(sequences, (steps) => {
    const models = [definition.initial]
    for (const planned of steps) models.push(advance(models[models.length - 1], planned))
    return makeCommands({ definition, steps, models })
  })
  decoders.set(arbitrary, (value) => {
    const steps: Array<Planned> = []
    const models = [definition.initial]
    const scope = new Set<ReferenceImpl>()
    const calls = Schema.decodeUnknownSync(Example, { onExcessProperty: "error" })(value)
    if (calls.length < (options.minCommands ?? 1) || calls.length > (options.maxCommands ?? Infinity)) {
      throw new Error("Invalid sequence length")
    }
    let previous = -1
    for (const call of calls) {
      const index = definition.commands.findIndex((command) => command.name === call.command)
      const command = definition.commands[index]
      if (!command || call.id <= previous || Boolean(command.args) !== ("args" in call)) {
        throw new Error("Incompatible saved command")
      }
      previous = call.id
      const model = models[steps.length]
      const args = "args" in call
        ? Schema.decodeUnknownSync(codec(command, model), { onExcessProperty: "error" })(call.args)
        : undefined
      const planned = { command: index, args, reference: new ReferenceImpl(call.id) }
      if (!valid(model, scope, planned)) throw new Error("Invalid saved command")
      steps.push(planned)
      scope.add(planned.reference)
      models.push(advance(model, planned))
    }
    return makeCommands({ definition, steps, models })
  })
  return arbitrary
}

const decoders = new WeakMap<object, (value: Schema.Json) => unknown>()
const Example = Schema.Array(Schema.Struct({
  command: Schema.String,
  id: Schema.Int,
  args: Schema.optionalKey(Schema.Json)
})).check(Schema.isMaxLength(4096))

const codec = <M>(command: AnyCommand<M>, model: M) => {
  if (!command.argsCodec) throw new Error("Missing argument codec for " + command.name)
  return command.argsCodec(model)
}

export const decodeExample = (sequences: object, value: Schema.Json): unknown => {
  const decode = decoders.get(sequences)
  if (!decode) throw new Error("Expected TestModel.commands")
  return decode(value)
}

export const encodeExample = (sequence: object): Schema.Json => {
  const program = programs.get(sequence)
  if (!program) throw new Error("Expected a generated sequence")
  const value = program.steps.map((step, i) => {
    const command = program.definition.commands[step.command]
    const call = { command: command.name, id: step.reference.id }
    return command.args ? { ...call, args: Schema.encodeSync(codec(command, program.models[i]))(step.args) } : call
  })
  return Schema.decodeUnknownSync(Example)(JSON.parse(canonical(value)))
}

/** @internal */
export const run = <M, R>(
  commands: Commands<M, R>
): Effect.Effect<CommandsRun<M>, CommandsFailure<M>, R> =>
  Effect.suspend(() => {
    const program = programs.get(commands) as Program<M> | undefined
    if (program === undefined) {
      return Effect.die(new Error("TestModel.run: expected commands generated by TestModel.commands"))
    }
    const { definition, models, steps } = program
    const results = new Map<ReferenceImpl, Exit.Exit<unknown, unknown>>()
    const trace: Array<CommandStep<M>> = []
    const fail = (
      reason: CommandsFailure<M>["reason"],
      model: M,
      cause?: Cause.Cause<unknown>
    ): Effect.Effect<never, CommandsFailure<M>> => {
      const failure: CommandsFailure<M> = {
        _tag: "CommandsFailure",
        reason,
        steps: trace,
        model,
        ...(cause === undefined ? undefined : { cause })
      }
      const last = trace[trace.length - 1]
      const kind = (cause: Cause.Cause<unknown>) => Cause.hasDies(cause) ? "defect" : "failure"
      registerFailureKey(
        failure,
        JSON.stringify([
          reason,
          last?.command,
          last && Exit.isFailure(last.exit) ? kind(last.exit.cause) : "success",
          cause === undefined ? "false" : kind(cause)
        ])
      )
      return Effect.fail(failure)
    }
    const resolve: Resolve = <A>(input: Reference<A>): A => {
      const reference = input as unknown as ReferenceImpl
      if (!isReference(reference)) throw new Error("TestModel.run: expected a reference")
      const exit = results.get(reference)
      if (exit === undefined || Exit.isFailure(exit)) {
        throw new Error(
          `TestModel.run: reference ${reference} is unavailable because the command that defines it ${
            exit === undefined ? "did not run" : "failed"
          }`
        )
      }
      return exit.value as A
    }
    // A throw, a failed Effect, or anything but `true` fails with `reason`; interruption propagates.
    const check = Effect.fnUntraced(function*(
      reason: CommandsFailure<M>["reason"],
      model: M,
      evaluate: () => boolean | Effect.Effect<boolean, unknown, any>
    ) {
      let output: boolean | Effect.Effect<boolean, unknown, any>
      try {
        output = evaluate()
      } catch (defect) {
        return yield* fail(reason, model, Cause.die(defect))
      }
      if (Effect.isEffect(output)) {
        const checked = yield* Effect.exit(output)
        if (Exit.isFailure(checked)) {
          if (Cause.hasInterrupts(checked.cause)) return yield* Effect.failCause(checked.cause)
          return yield* fail(reason, model, checked.cause)
        }
        output = checked.value
      }
      if (output !== true) return yield* fail(reason, model)
    })
    const checkInvariant = (model: M) =>
      definition.invariant === undefined
        ? Effect.void
        : check("Invariant", model, () => definition.invariant!(model, resolve))
    return Effect.gen(function*() {
      yield* checkInvariant(models[0])
      for (let index = 0; index < steps.length; index++) {
        const planned = steps[index]
        const command = definition.commands[planned.command]
        const model = models[index]
        const next = models[index + 1]
        const args = planned.args
        const exit = yield* Effect.exit(Effect.suspend(() => command.run(args, resolve)))
        if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) return yield* Effect.failCause(exit.cause)
        results.set(planned.reference, exit)
        trace.push({
          command: command.name,
          args,
          reference: planned.reference as unknown as Reference<unknown>,
          model,
          exit
        })
        // Without a postcondition, the command must succeed.
        yield* check(
          "Postcondition",
          next,
          () =>
            command.postcondition === undefined
              ? Exit.isSuccess(exit)
              : command.postcondition(model, args, exit, resolve)
        )
        yield* checkInvariant(next)
      }
      return { steps: trace, model: models[models.length - 1] } satisfies CommandsRun<M>
    })
  })
