# Contracts for TypeScript, proved from source

This private package proves that TypeScript functions satisfy contracts written in TLA+. It knows nothing about Effect. The Effect runtime is its first client.

```sh
pnpm --filter @effect/tla prove
```

It needs the `z3` program, on the PATH or named by `TLA_Z3`. The dev shell has it. The command prints what is proved and what is not, and fails unless everything is. It takes about twenty-three seconds from scratch and four when nothing changed. Proofs are kept in `.proofs` by the text they depend on.

## How it works

1. **Compile.** [src/compiler](src/compiler) runs the real source on every path, with unknown values where the program could receive anything. It cuts each path where other code takes over and at the head of loops. Each piece becomes a step in TLA+: what it starts from, what it depends on, which fields of the program state it changes, and what runs next.
2. **State.** A contract is a TLA+ operator over such a step. [Values.tla](src/Values.tla) says what a step is made of. A contract with many cases reads "if the step does this, then that holds".
3. **Prove.** [src/contracts.ts](src/contracts.ts) writes the goals of each step, and [src/checker](src/checker) gives them to Z3, two seconds each. There are no proof scripts for functions.

A contract says what code does, not what its values are made of. A function that only builds a value, such as `flatMap`, is declared as a constructor: everything else sees `flatMap(e, f)` as a name, and knows only what its contracts say. A call of it from other code is replaced by that name, so its code does not run there. If its contracts are not proved, compilation stops with an error.

[test/toy](test/toy) is a complete client in three files.

## The Effect runtime

Everything has one contract, whatever its size: what it does, proved from its source and from the contracts of what it uses. [effect/fiber](effect/fiber) has the fiber, [effect/effects](effect/effects) the effects, and [effect/source](effect/source) where the functions are and what they can be given, such as what a fiber looks like ([fiber.ts](effect/source/fiber.ts)). [contracts.ts](effect/contracts.ts) puts them together and is what runs.

**Effects.** A contract of an effect says what happens when it starts on a fiber, and how it ends. For `flatMap(x, f)`: `x` runs. If it succeeds with `v`, `f(v)` is called, once, and the effect it gives runs in its place. If it fails, that is the outcome. An interrupt may cut any of it short. What "starts", "runs for", "in place of" and "ends with" mean is said once, in [Life.tla](effect/fiber/Life.tla) and [Waits.tla](effect/fiber/Waits.tla), about a fiber over its whole life, stops and wake-ups included.

- [Endings.tla](effect/fiber/Endings.tla): `succeed` and failures.
- [Combinators.tla](effect/effects/Combinators.tla): `andThen`, `as`, `flatMap`, `map`, `tap`, `catchCause`, `matchCauseEffect`, `matchCause`, `match` and `exit`.
- [Effects.tla](effect/effects/Effects.tla): `sync`, `suspend`, `withFiber`, `withFiberSucceed`, `gen`, `uninterruptible`, `interruptible` and their masks, and `Queue.take`. Effects made with `Effectable`, such as services, `Config` and `Prompt`, are no primitives: they work out an ordinary effect, and that runs. One contract says so for all of them.
- [Finalizers.tla](effect/effects/Finalizers.tla): `onExit` and `callback`. A `callback` goes on with the effect its function is called with, at once or later. The finalizer of `onExit` is called with the exit also when the fiber was interrupted, unless `onExit` was told that an interrupt may keep it from that.
- [YieldNow.tla](effect/effects/YieldNow.tla) and [Loops.tla](effect/effects/Loops.tla): `yieldNow`, `whileLoop` and `forever`.

`forever(x)`: `x` runs. If it succeeds, the fiber yields so that others run, and `x` runs again. If it fails, that is the outcome. It ends in no other way, or by an interrupt. This is proved from the contracts of `whileLoop`, `flatMap` and `yieldNow` alone, and so is what is built on `forever`, from its contract. The tool reads from the source what an effect is built from, and fails when the proof of its contract does not use the contracts of the parts: such a contract would say too little.

**The fiber.**

- [Exits.tla](effect/fiber/Exits.tla): it has no exit until the effect it started with has ended, and then its exit is how that ended. When that is a failure and the fiber was interrupted, the interrupts are added. A fiber with children interrupts them first, and then ends with the same exit. So a fiber that runs `forever(x)` has none, unless `x` failed or it was interrupted.
- [Observers.tla](effect/fiber/Observers.tla): the exit is set at most once. The observers are called with it, each once and in order, unless one throws. After the exit, running, interrupting or observing the fiber changes nothing. A fiber that stopped goes on at most once, whoever resumes it.

**The functions of the runtime.** These contracts rest on those of the functions that do the work, each proved from its source, one step at a time:

- [RunLoop.tla](effect/fiber/RunLoop.tla), [GetCont.tla](effect/fiber/GetCont.tla), [Succeed.tla](effect/fiber/Succeed.tla), [Fail.tla](effect/fiber/Fail.tla) and [Lifecycle.tla](effect/fiber/Lifecycle.tla): how the fiber evaluates an effect, who takes its outcome, and what code that holds the fiber can call.
- [Frames.tla](effect/effects/Frames.tla), [Start.tla](effect/effects/Start.tla), [WhileLoop.tla](effect/effects/WhileLoop.tla), [OnExit.tla](effect/effects/OnExit.tla) and [Interruption.tla](effect/effects/Interruption.tla): the methods of the effects above.
- [Custom.tla](effect/effects/Custom.tla) and [Modules.tla](effect/effects/Modules.tla): the effects of the package made with `Effectable`, and the primitives of `Queue`, `DatagramSocket` and `HttpEffect`.

All of them also keep to `Every` in [Effect.tla](effect/fiber/Effect.tla): only `evaluate` sets the exit of a fiber, and only what succeeds or fails yields one.

**None is missing.** [covered.ts](effect/source/covered.ts) looks the functions up in the source of the `effect` package: every method an effect or a frame gives the fiber to call, every `evaluate` given to `Effectable`, every function that reaches the stack, and every one that sets what only the fiber may. There are no exceptions. One without a contract is printed as `NO CONTRACT` and fails the run. And the steps of a function leave out nothing its description allows: what the compiler rules out is proved impossible, and it refuses a function that could be left with no step.

Not done yet:

- `DatagramSocket` and `HttpEffect` have frames and `withFiber` functions of their own. These only have the contracts of their functions, not one that says what happens when they start;
- the code around a fiber: forking, joining and scopes. [Life.tla](effect/fiber/Life.tla) is about one fiber, whichever it is. Joining is about two.

## What is assumed

- Programs are well typed. What JavaScript can do around the types, such as reaching a fiber's private fields, is out of scope.
- Unknown code does what its description in `fiber.ts` says. The scheduler's `shouldYield` changes nothing, and a task it is given does not run before `scheduleTask` returns.
- The fiber has no tracer, supervisor, metrics, parent or async context. What interrupts its children, when it has some, gives an effect.
- Code of users that is given the fiber, the function given to `withFiber` or the `evaluate` of an effect they make with `Effectable`, only adds to the stack (`Outside` in [Effect.tla](effect/fiber/Effect.tla)). Its type does not let it reach the stack.
- A fiber lives as [Life.tla](effect/fiber/Life.tla) says. Code outside may interrupt it, observe it and change its context while a step calls it or while the fiber is stopped, and does not reach the rest. A fiber that stopped goes on only when code outside calls the function it left behind for that, or interrupts it. What tells that a fiber goes on does not throw.
- What the ensure continuation of a frame does during `getCont` is what its own contract says, and it calls no outside code.
- Functions that compute causes, and `Queue`'s buffer, are not looked at: they give some value and leave the fiber alone. How causes are combined is only named. Nor is making a span, or what the fiber's context has for a key: a service a program needs is there.
- Callbacks are called through the branch taken on engines that keep method names in stack traces. The other branch wraps them in `internalCall`.
- The evaluator follows JavaScript, the checker turns TLA+ into the right Z3 problems, and Z3 is right.
- What unknown values can be is described in `fiber.ts`, and the steps cover that. The compiler refuses what it cannot describe, and a step that sets a field to a value the description rules out.
- No effect and no frame has a method of the fiber as its function, and the function given to `withFiberSucceed` is not a primitive.

## Origin

The checker and the evaluator started as [TLA-ts 0.0.23](https://github.com/aidenybai/tla-ts/tree/2a41235b823717ba6a3884cfba96d627ec98bf3a/packages/tla-ts), under the [MIT license](src/checker/LICENSE). Its solvers, model checker and compatibility with the Java tools are gone. `TLAPS.tla` is from the TLA+ Proof System, whose license is in [library.ts](src/checker/library.ts).
