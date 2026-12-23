---- MODULE OnExit ----
\* onExit(e, f): e runs. When it is over, f is called with its exit, and the effect
\* f returns, the finalizer, runs. Then the exit of e is the outcome. The finalizer
\* cannot be interrupted, unless onExit was told that it may.
EXTENDS Interruption

OnExitRuns(a, v, b, w, e) ==
  \E x, f, i : Get(a, "self") = onExit(x, f, i) /\ Hands(b, x) /\ Pushes(v, w, onExit(x, f, i)) /\ e = <<>>

\* Before the outcome is looked at: from here on the fiber is not interruptible, and
\* what makes it interruptible again is put on the stack.
OnExitShields(a, v, b, w, e) ==
  \E x, f, i :
    /\ Get(a, "self") = onExit(x, f, i) /\ e = <<>> /\ Hands(b, Undefined)
    /\ v.interruptible = TRUE /\ i # TRUE =>
         Shielded(v, w)
    /\ v.interruptible = FALSE \/ i = TRUE => AsItWas(v, w)

\* e succeeded with x: f is called with that exit. If it gives nothing, the exit is
\* the outcome. If it gives an effect, that runs and then the exit is the outcome.
\* If f throws, that is a finalizer that died.
OnExitSuccess(a, v, b, w, e) ==
  \E x, f, i :
    LET exit1 == succeed(Given(a)) IN
    /\ Get(a, "self") = onExit(x, f, i) /\ w = v
    /\ \/ e = <<Call(f, <<exit1>>, [ret |-> Undefined])>> /\ Hands(b, exit1)
       \/ \E y : e = <<Call(f, <<exit1>>, [ret |-> y])>> /\ y # Undefined /\ Hands(b, andThen(y, exit1))
       \/ \E err : e = <<Call(f, <<exit1>>, [thrown |-> err])>> /\ Hands(b, andThen(Die(err), exit1))
\* e failed: the same with that exit, and if the finalizer fails too, neither cause
\* is lost.
BothFail(exit1) == Closure("effect/internal/effect#combineFinalizerCause.fn1", <<exit1>>)
OnExitFailure(a, v, b, w, e) ==
  \E x, f, i :
    LET exit1 == FailCause(Given(a)) IN
    /\ Get(a, "self") = onExit(x, f, i) /\ w = v
    /\ \/ e = <<Call(f, <<exit1>>, [ret |-> Undefined])>> /\ Hands(b, exit1)
       \/ \E y : /\ e = <<Call(f, <<exit1>>, [ret |-> y])>> /\ y # Undefined
                 /\ Hands(b, andThen(catchCause(y, BothFail(exit1)), exit1))
       \/ \E err : /\ e = <<Call(f, <<exit1>>, [thrown |-> err])>>
                   /\ Hands(b, andThen(catchCause(Die(err), BothFail(exit1)), exit1))
\* e failed with first and the finalizer with second.
BothFailed(a, v, b, w, e) ==
  \E first :
    /\ Get(a, "fn") = BothFail(FailCause(first))
    /\ Hands(b, FailCause(DefectsFirst(BothCauses(first, Given(a))))) /\ Quiet(v, w, e)

\* onExitUnsafe(fiber, f): f will be called with the exit of the effect that is
\* running, as if it were inside onExit.
AddsFinalizer(a, v, b, w, e) ==
  /\ Pushes(v, w, onExit(Undefined, Arg(Get(a, "args"), 2), Undefined))
  /\ Hands(b, Undefined) /\ e = <<>>
====
