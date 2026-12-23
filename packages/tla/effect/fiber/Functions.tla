---- MODULE Functions ----
\* Functions that compute a value, passed around as callbacks.
EXTENDS Effect

\* It gives x, changes nothing and calls nothing.
Computed(v, b, w, e, x) == e = <<>> /\ w = v /\ Hands(b, x)

ConstTrue(a, v, b, w, e) == Computed(v, b, w, e, TRUE)
ConstUndefined(a, v, b, w, e) == Computed(v, b, w, e, Undefined)
\* constant(x) is a function that gives x.
Constant(a, v, b, w, e) ==
  \E x : Get(a, "fn") = Closure("effect/Function#constant.fn1", <<x>>) /\ Computed(v, b, w, e, x)
\* What a fiber that interrupts its children gives flatMap: a function that gives its exit.
GivesTheExit(a, v, b, w, e) ==
  \E x : Get(a, "fn") = Closure("effect/internal/effect#fiberInterruptChildren.fn1", <<x>>) /\ Computed(v, b, w, e, x)
\* The function forever gives flatMap: whatever it is given, it gives yieldNow.
GivesYieldNow(a, v, b, w, e) == Computed(v, b, w, e, yieldNowWith(0))
====
