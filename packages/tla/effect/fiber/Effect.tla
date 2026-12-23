---- MODULE Effect ----
\* Names the Effect runtime gives the compiler: the fiber, the Yield marker
\* and the protocol keys of effects, as record fields.
EXTENDS Names

CONSTANTS Fiber, Yield
\* An AbortController and its signal.
CONSTANTS Controller, Signal
\* The cause made of a cause and interrupts, and of reasons.
CONSTANTS AddInterrupts(_, _), CauseOf(_)
\* The cause of both, the defects of a cause if it has any, and whether it says the
\* fiber was interrupted. Recoverable(c) is the first typed failure in c, tagged
\* "Success", or tagged "Failure" the cause of what is left when there is none.
CONSTANTS BothCauses(_, _), DefectsFirst(_), HasInterrupts(_), Recoverable(_)
\* What the fiber's context has for a key: a service, or the value of a reference.
CONSTANT ServiceOf(_)
\* The cause that says who interrupted, and a cause with annotations.
CONSTANTS InterruptBy(_), Annotated(_, _)
\* The fiber is the program state, and Yield a marker: neither is a record.
ASSUME FiberYieldNoFields ==
  /\ DOMAIN Fiber = {} /\ DOMAIN Yield = {}
  /\ Fiber \notin STRING /\ Yield \notin STRING
  /\ Fiber # Yield /\ Fiber # Undefined /\ Yield # Undefined

ArgsKey == "k__7e_effect_2f_Effect_2f_args"
IdentifierKey == "k__7e_effect_2f_Effect_2f_identifier"
EvaluateKey == "k__7e_effect_2f_Effect_2f_evaluate"
ContAKey == "k__7e_effect_2f_Effect_2f_successCont"
ContEKey == "k__7e_effect_2f_Effect_2f_failureCont"
ContAllKey == "k__7e_effect_2f_Effect_2f_ensureCont"
ExitKey == "k__7e_effect_2f_Exit"
TagKey == "k__5f_tag"

\* What the run loop asks of an effect.
LEMMA FailCauseIsEffect == \A c :
  /\ Get(FailCause(c), EvaluateKey) = Fn("effect/internal/core#exitFailCause.[evaluate]")
  /\ Get(FailCause(c), EvaluateKey) # Undefined
  <1>1. \A c : Get(FailCause(c), EvaluateKey) = Fn("effect/internal/core#exitFailCause.[evaluate]")
    BY DEF FailCause, EvaluateKey, Get
  <1>2. Fn("effect/internal/core#exitFailCause.[evaluate]") # Undefined
    <2>1. "fn" \in DOMAIN Fn("effect/internal/core#exitFailCause.[evaluate]") BY DEF Fn, Closure
    <2> QED BY <2>1, NoFields
  <1> QED BY <1>1, <1>2
LEMMA YieldIsNoEffect == Get(Yield, EvaluateKey) = Undefined /\ ~Has(Yield, EvaluateKey)
  BY FiberYieldNoFields DEF Get, Has

\* The step ends its call with an outcome, or with the value x.
Gives(b, out) == b = <<[k |-> "done", out |-> out]>>
Hands(b, x) == Gives(b, [ret |-> x])
\* The step leaves the stack alone.
StackStays(v, w) == "stack" \in DOMAIN v => w.stack = v.stack
\* Afterwards the field k holds x.
Sets(v, w, k, x) == k \in DOMAIN v => w[k] = x
\* It may add frames to the stack, any number, and never removes one.
StackGrows(v, w) == "stack" \in DOMAIN v => Grows(v.stack, w.stack)

\* The fiber's exit, and what it yielded, stay the same.
KeepsExit(v, w) == Sets(v, w, "k__5f_exit", v.k__5f_exit)
KeepsYielded(v, w) == Sets(v, w, "k__5f_yielded", v.k__5f_yielded)
\* What setContext does: it replaces the fiber's context, and what is kept with it. A
\* new scheduler needs a new dispatcher.
SetsContext(v, self, args, w, out) ==
  /\ out = [ret |-> Undefined] /\ KeepsExit(v, w)
  /\ Sets(v, w, "stack", v.stack) /\ Sets(v, w, "interruptible", v.interruptible)
  /\ Sets(v, w, "k__5f_deferredInterrupt", v.k__5f_deferredInterrupt)
  /\ Sets(v, w, "k__5f_interruptedCause", v.k__5f_interruptedCause)
  /\ Sets(v, w, "k__5f_yielded", v.k__5f_yielded) /\ Sets(v, w, "k__5f_observers", v.k__5f_observers)
\* What code outside that is given the fiber may do to it: the function given to
\* withFiber, or the evaluate of an effect made with Effectable. The stack is out of its
\* reach, and what it may call only adds to it. The exit and what the fiber yielded are
\* out of reach too. It gives anything, or throws.
Outside(a, v, b, w, e) ==
  /\ e = <<>>
  /\ \E out : b = <<[k |-> "done", out |-> out]>>
  /\ DOMAIN w = DOMAIN v
  /\ StackGrows(v, w) /\ KeepsExit(v, w) /\ KeepsYielded(v, w)

\* What a call is given first, usually the outcome a frame waits for.
Given(a) == Arg(Get(a, "args"), 1)
\* A call of outside code: what is called, with what, and what came out.
Call(f, args, out) == [fn |-> f, args |-> args, out |-> out]
\* The call of f, the only one, does this step's work: the step gives what f gave.
GivesResultOf(f, args, b, e) == e = <<Call(f, args, Get(b[1], "out"))>> /\ Gives(b, Get(b[1], "out"))
\* x is put on the stack.
Pushes(v, w, x) == w = [v EXCEPT !.stack = v.stack \o <<x>>]
\* The function f is called in place of this one, or next with this one waiting.
Becomes(b, f, self, args) == b = <<[k |-> "enter", fn |-> f, self |-> self, args |-> args]>>
\* The step ends its call with the success x: succeedWith says how.
SucceedsWith(b, x) == Becomes(b, Fn("effect/internal/effect#FiberImpl.succeedWith"), Fiber, <<x>>)

\* What every function keeps to, whatever else it does.
\*   Only evaluate sets the exit of the fiber. Only what succeeds or fails, having found
\*   no frame for it, yields an exit to the run loop. Nothing adds or removes a field.
\*   It finishes, turns, calls a function in its place, or, if it is one of those that
\*   do, waits below the one it calls.
Succeeders ==
  {"effect/internal/core#exitSucceed.[evaluate]", "effect/internal/effect#FiberImpl.succeedWith",
   "effect/internal/effect#sync.[evaluate]", "effect/internal/core#withFiberSucceed.[evaluate]",
   "effect/socket/DatagramSocket#makePull.fn1"}
Askers == Succeeders \cup {"effect/internal/core#exitFailCause.[evaluate]"}
Waiters == Askers \cup {"effect/internal/effect#FiberImpl.runLoop", "effect/internal/effect#FiberImpl.evaluate"}
YieldsExit(v) == Has(v.k__5f_yielded, ExitKey)
Every(name, a, v, b, w, e) ==
  /\ DOMAIN w = DOMAIN v
  /\ name # "effect/internal/effect#FiberImpl.evaluate" => KeepsExit(v, w)
  /\ name \notin Askers /\ "k__5f_yielded" \in DOMAIN v => (YieldsExit(w) => w.k__5f_yielded = v.k__5f_yielded)
  /\ \/ \E o : Gives(b, o)
     \/ \E f, self, args : Becomes(b, f, self, args)
     \/ Len(b) = 1 /\ Get(b[1], "k") = "head" /\ Get(b[1], "of") = name
     \/ /\ name \in Waiters /\ Len(b) = 2
        /\ Get(b[1], "k") = "wait" /\ Get(b[1], "of") = name /\ Get(b[2], "k") = "enter"
\* undefined and functions are no exits.
LEMMA FunctionsAreNoExits ==
  ~Has(Undefined, ExitKey) /\ (\A n : ~Has(Fn(n), ExitKey)) /\ (\A n, c : ~Has(Closure(n, c), ExitKey))
  BY NoFields DEF Has, Closure, ExitKey, Fn
====
