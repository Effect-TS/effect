---- MODULE WhileLoop ----
\* What whileLoop's own code does. o holds the functions it is given: while says
\* whether to go on, body gives the effect to run, and step takes what it gave.
EXTENDS Effect

CallsWhile(o, out) == [fn |-> Get(o, "while"), args |-> <<>>, out |-> out]
CallsBody(o, out) == [fn |-> Get(o, "body"), args |-> <<>>, out |-> out]
CallsStep(o, x, out) == [fn |-> Get(o, "step"), args |-> <<x>>, out |-> out]

\* Running it asks while. If that is false it succeeds. If it is true, body is
\* called and what it gives is run, with whileLoop(o) on the stack to come back to.
\* If either throws, so does this.
WhileStarts(a, v, b, w, e) ==
  \E o :
    /\ Get(a, "self") = whileLoop(o)
    /\ \/ \E err : e = <<CallsWhile(o, [thrown |-> err])>> /\ w = v /\ Gives(b, [thrown |-> err])
       \/ e = <<CallsWhile(o, [ret |-> FALSE])>> /\ w = v /\ Hands(b, succeed(Undefined))
       \/ \E out : /\ e = <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>> /\ Gives(b, out)
                   /\ w = [v EXCEPT !.stack = v.stack \o <<whileLoop(o)>>]
\* Given what the effect gave, x, it calls step with it and asks while again.
StepsAndAsks(o, x, v, b, w, e) ==
  \/ \E err : e = <<CallsStep(o, x, [thrown |-> err])>> /\ w = v /\ Gives(b, [thrown |-> err])
  \/ \E y, err : /\ e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [thrown |-> err])>>
                 /\ w = v /\ Gives(b, [thrown |-> err])
  \/ \E y : /\ e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [ret |-> FALSE])>>
            /\ w = v /\ Hands(b, succeed(Undefined))
  \/ \E y, out : /\ e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>
                 /\ Gives(b, out) /\ w = [v EXCEPT !.stack = v.stack \o <<whileLoop(o)>>]
WhileGoesOn(a, v, b, w, e) ==
  \E o : Get(a, "self") = whileLoop(o) /\ StepsAndAsks(o, Arg(Get(a, "args"), 1), v, b, w, e)
====
