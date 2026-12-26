# Proofs of the Effect runtime

This private package proves what functions of Effect do, from their source and a specification of JavaScript, both in TLA+.

```sh
pnpm --filter @effect/tla prove
```

It needs the `z3` program, on the PATH or named by `TLA_Z3`. The dev shell has it. The command prints what is proved and what is not, and fails unless everything is. From scratch it takes about a minute and a half on six cores.

What was proved before is not proved again while it is the same: the module, all it builds on, the part of the specification they use, the checker and Z3. So the rules about JavaScript are proved once, and a change to a function of Effect proves that function and what uses its contract. A run with no change takes a few seconds. The record is in `node_modules/.cache/proofs`, which is not committed, so a new checkout proves everything. To do that at any time, call `node proofs/run.ts --again`.

## How it works

1. **The JavaScript specification.** [spec/JS.tla](src/javascript/spec/JS.tla) is ECMAScript written in TLA+, as definitions of what each kind of syntax and each built-in function does to the state of a program. It is a port of engine262.
2. **The program.** [program.ts](src/javascript/program.ts) blanks out the types of the TypeScript source, parses the rest with engine262 and writes the syntax tree of each function down as it is, each in a module of its own.
3. **Rules.** The modules in [src/javascript](src/javascript) prove from the specification what the parts of the language do: names, properties, statements, loops, blocks, calls, arrays, whole numbers, assignment, exceptions. Proofs about functions use these.
4. **Proofs.** Each file in [proofs](proofs) has the contract of one function. Where the function calls another, its proof uses the contract of that one, not its code.
5. **Checking.** [src/checker](src/checker) turns every step of a proof into a problem for Z3.

## What is proved

- [YieldWith.tla](proofs/YieldWith.tla): `fiber.yieldWith(value)` keeps `value` in `_yielded`, changes nothing else, and gives `Yield`.
- [GetCont.tla](proofs/GetCont.tla): `fiber.getCont(symbol)` takes frames from the stack until one goes on for `symbol`. A frame with a `contAll` is asked first, and what that gives goes on in its place. With no frame left it gives `undefined`. When an interruption waits, it gives `deferredInterruptCont` and takes no frame.
- [Succeed.tla](proofs/Succeed.tla): running `succeed(value)` calls the function for success of the next frame with `value`. When there is none, the fiber yields this exit. This uses the contracts of `getCont` and `yieldWith`.
- [Fail.tla](proofs/Fail.tla): running `failCause(cause)` does the same with the function for failure, when the fiber was not interrupted and has no stack frame to note. What is added to the cause in those cases is not proved.
- [Forward.tla](proofs/Forward.tla): `suspend` and `withFiber` call their function, and the effect it gives goes on. What `flatMap` leaves on the stack calls its function with the value, and what `matchCauseEffect` leaves there calls its function for failure with the cause.
- [Sync.tla](proofs/Sync.tla): `sync` and `withFiberSucceed` call their function, and pass its value to the next frame without an exit. When there is no frame, the fiber yields what `exitSucceed` gives for the value. They share [HandOn.tla](proofs/HandOn.tla). `exitSucceed` itself is not proved.
- [SucceedWith.tla](proofs/SucceedWith.tla): `fiber.succeedWith(value)` counts an operation. Every 32nd time it gives what `exitSucceed` gives for the value. Otherwise the value goes to the next frame, as in `Sync.tla`.
- [Map.tla](proofs/Map.tla): what `map` leaves on the stack calls its function with the value and gives the result to `succeedWith`. What `tap` leaves there while its effect runs gives `succeedWith` the value it holds. For `map` this is about engines where `continuationMarksStack` is true, such as V8. On others the function is called through `internalCall`, which is not proved.
- [Frames.tla](proofs/Frames.tla): `evaluateCont`, which starts `flatMap`, `catchCause`, `matchCauseEffect` and others, and the start of `exit`, put the effect on the stack and go on with the one inside it.
- [RunLoop.tla](proofs/RunLoop.tla): `fiber.runLoop(effect)` makes the fiber the current one, takes turns until one returns, and puts back what was there. [LoopTurns.tla](proofs/LoopTurns.tla) says what a turn does, with every branch and with every throw of the code it calls:
  - A fiber that is to be interrupted fails with the cause of that, instead of running the effect.
  - The operation is counted. The scheduler is asked whether the fiber should give up its turn, unless the fiber was just resumed, has given up its turn already, or may not.
  - Otherwise the effect runs, through the tracer if there is one, and what it gives runs in the next turn.
  - When it gives `Yield`, the loop returns the exit the fiber has yielded, or `Yield` when the fiber waits.
  - When something throws, the effect that dies with it runs in the next turn. When what should have run is no effect, the loop ends with an exit that says so, and the stack is emptied.

  The other files that start with `Loop` prove this, each for some statements.

Of the language, `Array.prototype.pop`, `Array.prototype.push` and `Function.prototype.call` are proved from the specification.

Everything else of the runtime is not proved: `evaluate`, interruption, observers, the other primitives, the functions that build effects, scopes and fibers together. The contract of `runLoop` is about any effect, and says what it does turn by turn. Nothing yet puts it together with the contracts of the primitives, to say what a whole effect such as `flatMap(succeed(1), f)` does. It also says nothing about a loop that never returns.

## What a contract asks for

A contract says what must be so before the call: that the fiber has its fields, that its stack is an array, that the names the code uses mean what they mean in the module. Five of these are less plain:

- Functions that a contract is given, such as those of a frame, end normally, change no variable but those the contract names, and leave the code of functions alone. What happens when they throw is covered only in the run loop, and not for `hasProperty`, `exitDie` and `String` there.
- `IsItems`, which says what an array is, includes that the text of each index reads as that number again. This is so for every index, but it is not proved here.
- `HasRoom`, which `push` needs, says that the array can be extended, has fewer than 134217727 elements, and that no prototype of arrays has the index it writes. It also asks that the text of that index reads as that number.
- `succeedWith` needs the count of operations to be a whole number from 0 to 2^30 - 2, and `maxInlineSteps` to be 32, which is what the module sets it to.
- `IsNamed` asks that a property key is not an index of an array and not `length`.

## What is trusted

- The JavaScript specification, the checker and Z3.
- Induction on the natural numbers, and what a power is: `x ^ 0 = 1` for `x` other than 0, and `x ^ (n + 1) = x * x ^ n`. TLA+ defines both, and Z3 is not told them.
- The rules for recursive definitions, which [recursion.ts](src/javascript/recursion.ts) writes for the recursive operators of the specification, after Gonthier and Lamport. A rule applies only where the recursion is shown to finish.
- [known.ts](src/checker/known.ts), which decides what is the same as when it was proved. With `--again` it is not used.
- [slice.ts](src/javascript/slice.ts), which gives each module the part of the specification that it and those it builds on use. The specification leaves its three marks for "nothing here" open and asks only that they differ from all else. Here they are given values for which that can be proved.
- The specification asks the parser whether code can reach the `arguments` object. That is answered by looking for the words `arguments` and `eval` in the code.

## Origin

`JS.tla` and the checker started as [TLA-ts](https://github.com/aidenybai/tla-ts), under [its license](src/checker/LICENSE): MIT, except that training AI models on it and selling it as a product or hosted service need permission. `TLAPS.tla` is from the TLA+ Proof System, whose license is in [library.ts](src/checker/library.ts).
