---- MODULE Fail ----
\* A failure with any cause c: a typed failure, a defect or an interrupt. It asks
\* getCont who takes a cause.
\*
\*   If a frame does, its handler is called with c. If none does, the fiber exits
\*   with the failure.
\*
\*   A fiber that was interrupted and can be is not allowed to recover: handlers are
\*   passed over, one after the other, until the fiber is no longer interruptible or
\*   no frame is left. The interrupts are added to the cause. If a handler was
\*   passed over, the typed failures it would have handled are left out.
EXTENDS HandOn

FailName == "effect/internal/core#exitFailCause.[evaluate]"
Interrupted(v) == v.k__5f_interruptedCause # Undefined /\ v.interruptible = TRUE
\* Whether it can be interrupted, and an interrupt is pending, stays the same.
KeepsRegion(v, w) ==
  Sets(v, w, "interruptible", v.interruptible) /\ Sets(v, w, "k__5f_deferredInterrupt", v.k__5f_deferredInterrupt)
\* The handler h is given the cause c, or there is none and the fiber exits.
FailsTo(h, c, v, b, w) ==
  /\ h # Undefined => CallsWith(b, h, ContEKey, c, FailCause(c)) /\ Sets(v, w, "stack", v.stack) /\ KeepsYielded(v, w)
                      /\ KeepsRegion(v, w)
  /\ h = Undefined => /\ Hands(b, Yield) /\ Sets(v, w, "stack", v.stack)
                      /\ Sets(v, w, "k__5f_yielded", FailCause(c))
\* It is passing over handlers: h is the one it was given last, over whether it has
\* passed one, and ic the interrupts of the fiber.
PassingOver(b, over, h, c, ic) ==
  \E at, rest : b = <<[k |-> "head", of |-> FailName, at |-> at, values |-> <<over, h>>, saved |-> <<c, ic, rest>>]>>
AsksAgain(b, c, ic) ==
  /\ b = <<b[1], b[2]>>
  /\ b[2] = [k |-> "enter", fn |-> Fn("effect/internal/effect#FiberImpl.getCont"), self |-> Fiber, args |-> <<AskCause>>]
  /\ \E at : b[1] = [k |-> "wait", of |-> FailName, at |-> at, saved |-> <<c, ic>>]
Over(a) == Get(a, "values")[1]
Candidate(a) == Get(a, "values")[2]
ItsInterrupts(a) == Get(a, "saved")[2]
Fail(a, v, b, w, e) ==
  /\ e = <<>>
  /\ StackStays(v, w)
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "resume" \/ Get(a, "k") = "head"
  /\ Get(a, "k") = "resume" => Len(Get(a, "saved")) = 1 \/ Len(Get(a, "saved")) = 2
  /\ Get(a, "k") = "head" => Over(a) = TRUE \/ Over(a) = FALSE
  /\ Get(a, "k") = "head" /\ Candidate(a) # Undefined => v.interruptible = TRUE \/ v.interruptible = FALSE
  /\ Get(a, "k") = "enter" => \E c : Get(a, "self") = FailCause(c) /\ w = v /\ Asks(b, AskCause, c, FailName)
  /\ Get(a, "k") = "resume" /\ Has(Get(a, "out"), "thrown") => w = v /\ Gives(b, Get(a, "out"))
  \* The first answer.
  /\ Get(a, "k") = "resume" /\ ~Has(Get(a, "out"), "thrown") /\ Len(Get(a, "saved")) = 1 /\ ~Interrupted(v) =>
       FailsTo(Found(a), Kept(a), v, b, w)
  /\ Get(a, "k") = "resume" /\ ~Has(Get(a, "out"), "thrown") /\ Len(Get(a, "saved")) = 1 /\ Interrupted(v) =>
       PassingOver(b, FALSE, Found(a), Kept(a), v.k__5f_interruptedCause) /\ KeepsYielded(v, w) /\ KeepsRegion(v, w)
  \* The next ones.
  /\ Get(a, "k") = "resume" /\ ~Has(Get(a, "out"), "thrown") /\ Len(Get(a, "saved")) = 2 =>
       KeepsYielded(v, w) /\ KeepsRegion(v, w) /\ \E over : PassingOver(b, over, Found(a), Kept(a), ItsInterrupts(a))
  /\ Get(a, "k") = "head" /\ Candidate(a) # Undefined /\ v.interruptible = TRUE =>
       AsksAgain(b, Kept(a), ItsInterrupts(a)) /\ KeepsYielded(v, w) /\ KeepsRegion(v, w)
  /\ Get(a, "k") = "head" /\ (Candidate(a) = Undefined \/ v.interruptible = FALSE) /\ Over(a) = FALSE =>
       FailsTo(Candidate(a), AddInterrupts(Kept(a), ItsInterrupts(a)), v, b, w)
  /\ Get(a, "k") = "head" /\ (Candidate(a) = Undefined \/ v.interruptible = FALSE) /\ Over(a) = TRUE =>
       \E reasons : FailsTo(Candidate(a), AddInterrupts(CauseOf(reasons), ItsInterrupts(a)), v, b, w)

\* What getCont gives when an interrupt is pending: in place of the outcome, it
\* makes the interrupt the next effect.
\* The fiber stays as it is: at most, its interrupts are written back.
Same(v, w) == w = v \/ w = [v EXCEPT !.k__5f_interruptedCause = v.k__5f_interruptedCause]
Interrupts(a, v, b, w, e) ==
  /\ e = <<>>
  /\ Same(v, w)
  /\ Hands(b, FailCause(v.k__5f_interruptedCause))
====
