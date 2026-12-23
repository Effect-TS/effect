---- MODULE HandOn ----
\* How an outcome is handed on: getCont is asked who takes it. If there is a
\* continuation it is called with the outcome, and what it gives is what the call
\* gives. If there is none, the fiber yields an exit.
EXTENDS Effect

AskValue == "~effect/Effect/successCont"
AskCause == "~effect/Effect/failureCont"
\* It waits for getCont, keeping x.
Asks(b, asked, x, name) ==
  /\ b = <<b[1], b[2]>>
  /\ b[2] = [k |-> "enter", fn |-> Fn("effect/internal/effect#FiberImpl.getCont"), self |-> Fiber,
             args |-> <<asked>>]
  /\ \E at : b[1] = [k |-> "wait", of |-> name, at |-> at, saved |-> <<x>>]
\* The continuation c is called with x and the fiber, in place of this call. It may
\* also get exit, the exit x is the outcome of.
CallsWith(b, c, key, x, exit) ==
  /\ b = <<b[1]>>
  /\ Get(b[1], "k") = "enter" /\ Get(b[1], "fn") = Get(c, key) /\ Get(b[1], "self") = c
  /\ Arg(Get(b[1], "args"), 1) = x /\ Arg(Get(b[1], "args"), 2) = Fiber
  /\ Arg(Get(b[1], "args"), 3) = Undefined \/ Arg(Get(b[1], "args"), 3) = exit

Kept(a) == Get(a, "saved")[1]
Found(a) == Get(Get(a, "out"), "ret")
\* What it does with the answer: key is the kind of continuation it asked for, and
\* exit what the fiber exits with when there is none.
Answered(a, v, b, w, key, exit) ==
  /\ Len(Get(a, "saved")) = 1
  /\ \E x : Get(a, "out") = [ret |-> x] \/ Get(a, "out") = [thrown |-> x]
  /\ Has(Get(a, "out"), "thrown") => w = v /\ Gives(b, Get(a, "out"))
  /\ ~Has(Get(a, "out"), "thrown") /\ Found(a) # Undefined => w = v /\ CallsWith(b, Found(a), key, Kept(a), exit)
  /\ ~Has(Get(a, "out"), "thrown") /\ Found(a) = Undefined =>
       w = [v EXCEPT !.k__5f_yielded = exit] /\ Hands(b, Yield)
====
