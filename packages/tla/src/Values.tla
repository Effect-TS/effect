---- MODULE Values ----
\* The values of a TypeScript program, and what a step of one says.
\*
\* A step relates:
\*   a  the activity it starts from,
\*   v  the program state before,
\*   b  the activities it leaves, the last one running next,
\*   w  the program state after,
\*   e  the calls of unknown code it made, in order.
\*
\* Activities:
\*   [k |-> "enter", fn, self, args]         a call about to run
\*   [k |-> "wait", of, at, saved]               a call waiting for the one above it
\*   [k |-> "resume", of, at, saved, out]        a waiting call receiving an outcome
\*   [k |-> "head", of, at, values, saved]       a loop about to start an iteration
\*   [k |-> "done", out]                     a finished call
\* of is the function it belongs to, and at the place in its code.
\* An outcome is [ret |-> value] or [thrown |-> error].
EXTENDS Integers, Sequences, TLAPS

\* undefined and null have no fields.
CONSTANTS Undefined, Null
ASSUME NoFields ==
  /\ DOMAIN Undefined = {} /\ DOMAIN Null = {}
  /\ Undefined \notin STRING /\ Null \notin STRING /\ Undefined # Null
  /\ Undefined # TRUE /\ Undefined # FALSE /\ Null # TRUE /\ Null # FALSE

\* Induction on the natural numbers.
ASSUME NatInduction == \A S \in SUBSET Nat : 0 \in S /\ (\A n \in S : n + 1 \in S) => S = Nat

\* Any values. Arrays of unknown length are sequences of them.
CONSTANT Value
IsSeq(s) == s \in Seq(Value)
\* What pop takes off a sequence, and what it leaves.
Last(s) == s[Len(s)]
Front(s) == SubSeq(s, 1, Len(s) - 1)

\* The element of a list, whether i is the place of the first x in it, or 0 when it has
\* none, and the list without the element at a place.
At(l, i) == l[i]
IndexOf(l, x, i) ==
  \/ i = 0 /\ \A j \in 1..Len(l) : l[j] # x
  \/ i \in 1..Len(l) /\ l[i] = x /\ \A j \in 1..(i - 1) : l[j] # x
Without(l, i) == [j \in 1..(Len(l) - 1) |-> IF j < i THEN l[j] ELSE l[j + 1]]

\* A function: its name, and the values it captures.
Closure(n, c) == [fn |-> n, env |-> c]
Fn(n) == Closure(n, <<>>)
EmptyObject == [x \in {} |-> Undefined]
\* Reading a field, testing for one, and reading an argument.
Get(o, k) == IF k \in DOMAIN o THEN o[k] ELSE Undefined
Has(o, k) == k \in DOMAIN o
\* o after its field k was set to x.
With(o, k, x) == [y \in DOMAIN o \cup {k} |-> IF y = k THEN x ELSE o[y]]
Arg(args, i) == IF i \in DOMAIN args THEN args[i] ELSE Undefined
\* What runs after a step: the kind of the last activity it leaves.
Runs(b, kind) == Get(b[Len(b)], "k") = kind
\* The function an activity belongs to, by name.
Owner(a) == IF Get(a, "k") = "enter" THEN Get(Get(a, "fn"), "fn") ELSE Get(a, "of")

\* A program that is running: its state, the activity on top, and what waits
\* below it, one inside the other.
Running(view, top, below) == [view |-> view, top |-> top, below |-> below]
\* The activities b take the place of the one on top.
Leaves(s, b, w) ==
  IF Len(b) = 1 THEN Running(w, b[1], s.below) ELSE Running(w, b[2], [top |-> b[1], below |-> s.below])
\* A finished call gives its outcome to the one waiting below.
Returned(s) ==
  Running(s.view,
          [k |-> "resume", of |-> Get(s.below.top, "of"), at |-> Get(s.below.top, "at"),
           saved |-> Get(s.below.top, "saved"), out |-> Get(s.top, "out")],
          s.below.below)
\* A list of any values, and one that has all of another, l, underneath: m is l with
\* some number of values, or none, added at the end.
IsList(l) == l \in Seq({l[i] : i \in DOMAIN l})
Grows(l, m) == IsList(l) => IsList(m) /\ Len(l) <= Len(m) /\ \A i \in 1..Len(l) : m[i] = l[i]

LEMMA ListOf == \A l, S : l \in Seq(S) => IsList(l)
  BY DEF IsList
LEMMA GrowsSame == \A l : Grows(l, l)
  BY DEF Grows, IsList
LEMMA GrowsMore == \A l, m, n : Grows(l, m) /\ Grows(m, n) => Grows(l, n)
  <1> SUFFICES ASSUME NEW l, NEW m, NEW n, Grows(l, m), Grows(m, n), IsList(l)
               PROVE IsList(n) /\ Len(l) <= Len(n) /\ \A i \in 1..Len(l) : n[i] = l[i]
    BY DEF Grows
  <1>1. IsList(m) /\ IsList(n) /\ Len(l) <= Len(m) /\ Len(m) <= Len(n) BY DEF Grows
  <1>2. Len(l) \in Nat /\ Len(m) \in Nat /\ Len(n) \in Nat BY <1>1 DEF IsList
  <1> QED BY <1>1, <1>2 DEF Grows
LEMMA GrowsAdded == \A l, x : Grows(l, l \o <<x>>)
  <1> SUFFICES ASSUME NEW l, NEW x, IsList(l)
               PROVE IsList(l \o <<x>>) /\ Len(l) <= Len(l \o <<x>>) /\ \A i \in 1..Len(l) : (l \o <<x>>)[i] = l[i]
    BY DEF Grows
  <1> DEFINE S == {l[i] : i \in DOMAIN l} \cup {x}
  <1>1. l \in Seq(S) /\ <<x>> \in Seq(S) BY DEF IsList
  <1> HIDE DEF S
  <1>2. l \o <<x>> \in Seq(S) BY <1>1
  <1> QED BY <1>1, <1>2, ListOf
\* Taking off the last value leaves what is underneath, unless that is all there is.
LEMMA GrowsFront == \A l, m : IsList(l) /\ Grows(l, m) /\ m # l => Grows(l, Front(m))
  <1> SUFFICES ASSUME NEW l, NEW m, IsList(l), Grows(l, m), m # l PROVE Grows(l, Front(m)) OBVIOUS
  <1>1. IsList(m) /\ Len(l) <= Len(m) /\ \A i \in 1..Len(l) : m[i] = l[i] BY DEF Grows
  <1>2. Len(l) \in Nat /\ Len(m) \in Nat BY <1>1 DEF IsList
  <1>3. Len(l) # Len(m) BY <1>1, <1>2 DEF IsList
  <1>4. Len(m) >= 1 /\ Len(l) <= Len(m) - 1 BY <1>1, <1>2, <1>3
  <1>5. Front(m) \in Seq({m[i] : i \in DOMAIN m}) /\ Len(Front(m)) = Len(m) - 1
        /\ \A i \in 1..(Len(m) - 1) : Front(m)[i] = m[i]
    BY <1>1, <1>4 DEF IsList, Front
  <1>6. IsList(Front(m)) BY <1>5, ListOf
  <1> QED BY <1>1, <1>2, <1>4, <1>5, <1>6 DEF Grows
====
