---- MODULE GetCont ----
\* The contract of FiberImpl.getCont(key): which continuation receives an
\* outcome, and what happens to the stack. key says whether the outcome is a
\* value (ContAKey) or a failure (ContEKey).
EXTENDS OnExit

SearchName == "effect/internal/effect#FiberImpl.getCont"

\* What the ensure continuation of a frame does: the fiber before, the frame, the
\* arguments, the fiber after, and what it returned or threw. It is what the
\* contracts of the ones in the runtime say. No code adds fields to the fiber.
Ensured(contract(_, _, _, _, _), v, f, args, w, out) ==
  contract([k |-> "enter", fn |-> Get(f, ContAllKey), self |-> f, args |-> args], v,
           <<[k |-> "done", out |-> out]>>, w, <<>>)
Ensures(v, f, args, w, out) ==
  /\ StackGrows(v, w)
  /\ "stack" \in DOMAIN v => DOMAIN w = DOMAIN v
  /\ KeepsExit(v, w) /\ KeepsYielded(v, w) /\ Sets(v, w, "k__5f_deferredInterrupt", v.k__5f_deferredInterrupt)
  /\ Get(f, ContAllKey) = Fn("effect/internal/effect#OnExitImpl.fn1.Proto.[contAll]") => Ensured(OnExitShields, v, f, args, w, out)
  /\ Get(f, ContAllKey) = Fn("effect/internal/effect#asyncFinalizer.[contAll]") => Ensured(CancelShields, v, f, args, w, out)
  /\ Get(f, ContAllKey) = Fn("effect/internal/effect#setInterruptible.[contAll]") => Ensured(Restores, v, f, args, w, out)

LEMMA EnsuresKeepsExit == \A v, f, args, w, out : Ensures(v, f, args, w, out) =>
  Sets(v, w, "k__5f_exit", v.k__5f_exit) /\ Sets(v, w, "k__5f_yielded", v.k__5f_yielded)
  BY DEF Ensures, KeepsExit, KeepsYielded

\* The continuation that replaces every other when the fiber was interrupted.
InterruptCont ==
  [k__7e_effect_2f_Effect_2f_successCont |-> Fn("effect/internal/effect#deferredInterruptCont.[contA]"),
   k__7e_effect_2f_Effect_2f_failureCont |-> Fn("effect/internal/effect#deferredInterruptCont.[contE]")]

\* The top frame is taken off. If it has an ensure continuation, that runs,
\* on the fiber without the frame. w is the fiber afterwards and out what the
\* ensure continuation gave, undefined when there is none.
Top(v) == Last(v.stack)
Taken(v, w, out) ==
  /\ v.stack # <<>>
  /\ \/ /\ Get(Top(v), ContAllKey) = Undefined
        /\ w = [v EXCEPT !.stack = Front(v.stack)] /\ out = [ret |-> Undefined]
     \/ /\ Get(Top(v), ContAllKey) # Undefined
        /\ Ensures([v EXCEPT !.stack = Front(v.stack)], Top(v), <<Fiber>>, w, out)

\* The top frame has nothing for the outcome: the search goes on without it.
Passes(key, v, w) == Taken(v, w, [ret |-> Undefined]) /\ Get(Top(v), key) = Undefined

\* The search ends: no frame is left, the top frame takes the outcome, or its
\* ensure continuation gives another continuation or throws. What it gives is a
\* function: it becomes the continuation for this outcome.
Ends(key, v, w, out) ==
  \/ v.stack = <<>> /\ w = [v EXCEPT !.stack = <<>>] /\ out = [ret |-> Undefined]
  \/ Taken(v, w, [ret |-> Undefined]) /\ Get(Top(v), key) # Undefined /\ out = [ret |-> Top(v)]
  \/ \E c : Taken(v, w, [ret |-> c]) /\ c # Undefined /\ out = [ret |-> With(c, key, c)]
  \/ \E x : Taken(v, w, [thrown |-> x]) /\ out = [thrown |-> x]

\* From v the search passed frames until it reached u.
Reaches(key, v, u) ==
  \E n \in Nat : \E c :
    /\ c[0] = v /\ c[n] = u
    /\ \A i \in 0..(n - 1) : Passes(key, c[i], c[i + 1])

\* A whole call. A pending interrupt is delivered first and touches no frame.
GetCont(key, v, w, out) ==
  \/ /\ v.k__5f_deferredInterrupt = TRUE
     /\ w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE]
     /\ out = [ret |-> InterruptCont]
  \/ /\ v.k__5f_deferredInterrupt = FALSE
     /\ \E u : Reaches(key, v, u) /\ Ends(key, u, w, out)

\* The steps of a call. It starts, or delivers the interrupt; then every step
\* passes the top frame or ends the call.
Asked(a) == IF Get(a, "k") = "enter" THEN Arg(Get(a, "args"), 1) ELSE Get(a, "saved")[1]
Key(a) == IF Asked(a) = "~effect/Effect/successCont" THEN ContAKey ELSE ContEKey
Searches(b, asked) == \E at : b = <<[k |-> "head", of |-> SearchName, at |-> at, values |-> <<>>, saved |-> <<asked>>]>>
GoesOn(a, v, b, w) == Passes(Key(a), v, w) /\ Searches(b, Asked(a))
Outcome(b) == Get(b[1], "out")
Finishes(a, v, b, w) == Gives(b, Outcome(b)) /\ Ends(Key(a), v, w, Outcome(b))
GetContStep(a, v, b, w, e) ==
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "head"
  /\ Runs(b, "head") \/ Runs(b, "done")
  \* It calls nothing. When an ensure continuation gives a function, it writes to it
  \* that it is the continuation, which With says. What the ensure continuation calls
  \* is not listed.
  /\ Get(a, "k") = "enter" => e = <<>>
  /\ Get(a, "k") = "head" /\ e # <<>> => \E c : Taken(v, w, [ret |-> c]) /\ c # Undefined /\ Gives(b, [ret |-> With(c, Key(a), c)])
  /\ Get(a, "k") = "enter" => w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE]
  /\ Get(a, "k") = "enter" /\ v.k__5f_deferredInterrupt = TRUE => Gives(b, [ret |-> InterruptCont])
  /\ Get(a, "k") = "enter" /\ v.k__5f_deferredInterrupt # TRUE =>
       v.k__5f_deferredInterrupt = FALSE /\ Searches(b, Asked(a))
  /\ Get(a, "k") = "head" /\ Runs(b, "head") => GoesOn(a, v, b, w)
  /\ Get(a, "k") = "head" /\ Runs(b, "done") => Finishes(a, v, b, w)

LEMMA ReachesStart == \A key, v : Reaches(key, v, v)
  <1> SUFFICES ASSUME NEW key, NEW v PROVE Reaches(key, v, v) OBVIOUS
  <1> DEFINE c == [i \in Nat |-> v]
  <1>1. c[0] = v /\ 0 \in Nat OBVIOUS
  <1>2. \A i \in 0..(0 - 1) : Passes(key, c[i], c[i + 1]) OBVIOUS
  <1> QED BY <1>1, <1>2 DEF Reaches
LEMMA ReachesOn == \A key, v, u, w : Reaches(key, v, u) /\ Passes(key, u, w) => Reaches(key, v, w)
  <1> SUFFICES ASSUME NEW key, NEW v, NEW u, NEW w, Reaches(key, v, u), Passes(key, u, w)
               PROVE Reaches(key, v, w)
    OBVIOUS
  <1>2. PICK m \in Nat : \E c1 : /\ c1[0] = v /\ c1[m] = u
                                 /\ \A i \in 0..(m - 1) : Passes(key, c1[i], c1[i + 1])
    BY DEF Reaches
  <1>3. PICK c1 : /\ c1[0] = v /\ c1[m] = u
                  /\ \A i \in 0..(m - 1) : Passes(key, c1[i], c1[i + 1])
    BY <1>2
  <1> DEFINE d == [i \in 0..(m + 1) |-> IF i = m + 1 THEN w ELSE c1[i]]
  <1>4. m + 1 \in Nat /\ d[0] = v /\ d[m + 1] = w BY <1>3
  <1>5. ASSUME NEW i \in 0..((m + 1) - 1) PROVE Passes(key, d[i], d[i + 1])
    <2>1. CASE i = m
      <3>1. d[i] = u /\ d[i + 1] = w BY <2>1, <1>3
      <3> QED BY <3>1
    <2>2. CASE i # m
      <3>1. i \in 0..(m - 1) BY <2>2, <1>5
      <3>2. d[i] = c1[i] /\ d[i + 1] = c1[i + 1] BY <3>1
      <3> QED BY <3>1, <3>2, <1>3
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF d
  <1> QED BY <1>4, <1>5 DEF Reaches

\* So a call does what GetCont says: from its start in v0, the steps keep to
\* what the search reaches, and end it as GetCont allows.
THEOREM CallGoesOn == \A a, v0, v, b, w : Reaches(Key(a), v0, v) /\ GoesOn(a, v, b, w) => Reaches(Key(a), v0, w)
  BY ReachesOn DEF GoesOn
THEOREM CallEnds == \A a, v0, v, b, w :
  v0.k__5f_deferredInterrupt = FALSE /\ Reaches(Key(a), v0, v) /\ Finishes(a, v, b, w)
  => \E out : GetCont(Key(a), v0, w, out) /\ Gives(b, out)
  BY DEF Finishes, GetCont
====
