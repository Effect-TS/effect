---- MODULE Toy ----
EXTENDS Names

\* pair(x, y) keeps what it was given: two pairs are the same only if they were given the same.
THEOREM PairContract == \A x, y, x1, y1 : pair(x, y) = pair(x1, y1) => x1 = x /\ y1 = y
  <1>1. \A x, y : Get(pair(x, y), "a") = x /\ Get(pair(x, y), "b") = y BY DEF pair, Get
  <1> QED BY <1>1

\* A step of drain takes one element off the end of the stack, and returns it,
\* goes on, or throws what keep threw. It returns undefined on an empty stack.
Pops(v, w) == v.stack # <<>> /\ w = [v EXCEPT !.stack = Front(v.stack)]
Drain(a, v, b, w, e) ==
  /\ Runs(b, "head") \/ Runs(b, "done")
  /\ Get(a, "k") = "enter" => w = v
  /\ Get(a, "k") = "head" /\ Runs(b, "head") => Pops(v, w)
  /\ Get(a, "k") = "head" /\ Runs(b, "done") =>
       \/ v.stack = <<>> /\ Get(b[1], "out") = [ret |-> Undefined]
       \/ Pops(v, w) /\ (Get(b[1], "out") = [ret |-> Last(v.stack)] \/ Has(Get(b[1], "out"), "thrown"))

Pair(a, v, b, w, e) ==
  /\ w = v /\ e = <<>>
  /\ b = <<[k |-> "done", out |-> [ret |-> pair(Arg(Get(a, "args"), 1), Arg(Get(a, "args"), 2))]]>>
Twice(a, v, b, w, e) ==
  b = <<[k |-> "done", out |-> [ret |-> pair(Arg(Get(a, "args"), 1), Arg(Get(a, "args"), 1))]]>>
====
