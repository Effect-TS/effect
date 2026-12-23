---- MODULE Interruption ----
\* Regions where the fiber can or cannot be interrupted, and what happens to an
\* interrupt that comes while it cannot.
EXTENDS Frames

\* The region starts: the fiber is or is not interruptible, and restores puts back
\* how it was when the region ends.
RestKept(v, w) ==
  /\ DOMAIN w = DOMAIN v
  /\ Sets(v, w, "k__5f_deferredInterrupt", v.k__5f_deferredInterrupt)
  /\ Sets(v, w, "k__5f_interruptedCause", v.k__5f_interruptedCause)
Shielded(v, w) == RestKept(v, w) /\ Sets(v, w, "stack", v.stack \o <<restores(TRUE)>>) /\ Sets(v, w, "interruptible", FALSE)
Opened(v, w) == RestKept(v, w) /\ Sets(v, w, "stack", v.stack \o <<restores(FALSE)>>) /\ Sets(v, w, "interruptible", TRUE)
\* No region starts.
AsItWas(v, w) == RestKept(v, w) /\ Sets(v, w, "stack", v.stack) /\ Sets(v, w, "interruptible", v.interruptible)

\* restores(on), when the outcome of the region reaches it: the fiber is interruptible
\* or not, as on says. If it now is and an interrupt waited, the outcome is replaced:
\* what it gives is called with it, and fails with the interrupt.
Waited == Closure("effect/internal/effect#setInterruptible.[contAll].fn1", <<Fiber>>)
Restores(a, v, b, w, e) ==
  \E on :
    /\ Get(a, "self") = restores(on) /\ e = <<>> /\ RestKept(v, w)
    /\ Sets(v, w, "stack", v.stack) /\ Sets(v, w, "interruptible", on)
    /\ on = TRUE /\ v.k__5f_interruptedCause # Undefined => Hands(b, Waited)
    /\ on = FALSE \/ v.k__5f_interruptedCause = Undefined => Hands(b, Undefined)
InterruptWaited(a, v, b, w, e) ==
  /\ e = <<>> /\ RestKept(v, w) /\ Sets(v, w, "stack", v.stack)
  /\ Hands(b, FailCause(v.k__5f_interruptedCause))

\* uninterruptible(e) is withFiber of this: e runs in an uninterruptible region. When
\* the fiber is already in one, e just runs.
Uninterruptible(a, v, b, w, e) ==
  \E x :
    /\ Get(a, "fn") = Closure("effect/internal/effect#uninterruptible.fn1", <<x>>)
    /\ Hands(b, x) /\ e = <<>>
    /\ v.interruptible = TRUE => Shielded(v, w)
    /\ v.interruptible = FALSE => AsItWas(v, w)
\* interruptible(e): e runs in an interruptible region. If an interrupt waited, it
\* fails with it at once and e does not run.
Interruptible(a, v, b, w, e) ==
  \E x :
    /\ Get(a, "fn") = Closure("effect/internal/effect#interruptible.fn1", <<x>>) /\ e = <<>>
    /\ v.interruptible = TRUE => AsItWas(v, w) /\ Hands(b, x)
    /\ v.interruptible = FALSE => Opened(v, w)
    /\ v.interruptible = FALSE /\ v.k__5f_interruptedCause = Undefined => Hands(b, x)
    /\ v.interruptible = FALSE /\ v.k__5f_interruptedCause # Undefined => Hands(b, FailCause(v.k__5f_interruptedCause))
\* uninterruptibleMask(f): f is called with a function that puts back how the fiber
\* was, and the effect it returns runs in an uninterruptible region.
UninterruptibleMask(a, v, b, w, e) ==
  \E f :
    /\ Get(a, "fn") = Closure("effect/internal/effect#uninterruptibleMask.fn1", <<f>>)
    /\ v.interruptible = TRUE =>
         Shielded(v, w) /\ GivesResultOf(f, <<Fn("effect/internal/effect#interruptible")>>, b, e)
    /\ v.interruptible = FALSE =>
         AsItWas(v, w) /\ GivesResultOf(f, <<Fn("effect/Function#identity")>>, b, e)
\* interruptibleMask(f): the same the other way round. If an interrupt waited, f is
\* still called, but the effect it returns does not run: it fails with the interrupt.
InterruptibleMask(a, v, b, w, e) ==
  \E f :
    /\ Get(a, "fn") = Closure("effect/internal/effect#interruptibleMask.fn1", <<f>>)
    /\ v.interruptible = TRUE =>
         AsItWas(v, w) /\ GivesResultOf(f, <<Fn("effect/Function#identity")>>, b, e)
    /\ v.interruptible = FALSE => Opened(v, w)
    /\ v.interruptible = FALSE /\ v.k__5f_interruptedCause = Undefined =>
         GivesResultOf(f, <<Fn("effect/internal/effect#uninterruptible")>>, b, e)
    /\ v.interruptible = FALSE /\ v.k__5f_interruptedCause # Undefined =>
         LET out == Get(e[1], "out") IN
         /\ e = <<Call(f, <<Fn("effect/internal/effect#uninterruptible")>>, out)>>
         /\ \/ \E x : out = [ret |-> x] /\ Hands(b, FailCause(v.k__5f_interruptedCause))
            \/ \E err : out = [thrown |-> err] /\ Gives(b, out)
\* The same regions, started from inside withFiber.
EntersUninterruptible(a, v, b, w, e) ==
  /\ Hands(b, Undefined) /\ e = <<>>
  /\ v.interruptible = TRUE => Shielded(v, w)
  /\ v.interruptible = FALSE => AsItWas(v, w)
EntersInterruptible(a, v, b, w, e) ==
  /\ e = <<>>
  /\ v.interruptible = TRUE => AsItWas(v, w) /\ Hands(b, Undefined)
  /\ v.interruptible = FALSE => Opened(v, w)
  /\ v.interruptible = FALSE /\ v.k__5f_interruptedCause = Undefined => Hands(b, Undefined)
  /\ v.interruptible = FALSE /\ v.k__5f_interruptedCause # Undefined => Hands(b, FailCause(v.k__5f_interruptedCause))

\* cancelsWith(cancel) waits below a callback that has not resumed. Any outcome that
\* reaches it makes the fiber uninterruptible first.
CancelShields(a, v, b, w, e) ==
  /\ Hands(b, Undefined) /\ e = <<>>
  /\ v.interruptible = TRUE => Shielded(v, w)
  /\ v.interruptible = FALSE => AsItWas(v, w)
\* When it is a failure because the fiber was interrupted, cancel runs and then the
\* failure goes on; if cancel fails too, neither cause is lost. Another failure goes
\* on at once.
Cancels(a, v, b, w, e) ==
  \E cancel :
    LET failure == FailCause(Given(a)) IN
    /\ Get(a, "self") = cancelsWith(cancel) /\ Quiet(v, w, e)
    /\ \/ /\ HasInterrupts(Given(a)) = TRUE
          /\ Hands(b, andThen(catchCause(cancel, Closure("effect/internal/effect#combineFinalizerCause.fn1", <<failure>>)), failure))
       \/ HasInterrupts(Given(a)) = FALSE /\ Hands(b, failure)
====
