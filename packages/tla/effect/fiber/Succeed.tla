---- MODULE Succeed ----
\* How a success is handed on. succeed(x) is evaluated by the run loop, and
\* succeedWith(x) is the shortcut primitives take when they succeed.
\*
\*   It asks getCont who takes a value. If there is a continuation, it is called
\*   with x, and what it gives is what this gives. If there is none, the fiber
\*   yields the success as its exit.
EXTENDS HandOn

ExitName == "effect/internal/core#exitSucceed.[evaluate]"
Succeed(a, v, b, w, e) ==
  /\ e = <<>>
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "resume"
  /\ Get(a, "k") = "enter" => \E x : Get(a, "self") = succeed(x) /\ w = v /\ Asks(b, AskValue, x, ExitName)
  /\ Get(a, "k") = "resume" => Answered(a, v, b, w, ContAKey, succeed(Kept(a)))

\* Every so often succeedWith gives the exit back to the run loop instead, so
\* that continuations calling each other never nest too deep.
WithName == "effect/internal/effect#FiberImpl.succeedWith"
SucceedWith(a, v, b, w, e) ==
  /\ e = <<>>
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "resume"
  /\ Get(a, "k") = "enter" => w = [v EXCEPT !.currentOpCount = (v.currentOpCount + 1)]
  /\ Get(a, "k") = "enter" =>
       Asks(b, AskValue, Arg(Get(a, "args"), 1), WithName) \/ Hands(b, succeed(Arg(Get(a, "args"), 1)))
  /\ Get(a, "k") = "resume" => Answered(a, v, b, w, ContAKey, succeed(Kept(a)))
====
