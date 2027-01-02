---- MODULE Lists ----
\* Sequences, one element at a time.
EXTENDS JavaScript

IsSeq(l) == \E S : l \in Seq(S)
LEMMA Nil == IsSeq(<<>>) /\ Len(<<>>) = 0 /\ <<>> # None
  <1>1. 0 \notin DOMAIN <<>> OBVIOUS
  <1> QED BY <1>1 DEF IsSeq, None
LEMMA SameSeq == ASSUME NEW l, NEW m, IsSeq(l), IsSeq(m), Len(l) = Len(m), \A i \in 1..Len(l) : l[i] = m[i] PROVE l = m
  <1>1. PICK S : l \in Seq(S) BY DEF IsSeq
  <1>2. PICK T : m \in Seq(T) BY DEF IsSeq
  <1>3. l = [i \in 1..Len(l) |-> l[i]] BY <1>1
  <1>4. m = [i \in 1..Len(m) |-> m[i]] BY <1>2
  <1> QED BY <1>3, <1>4
LEMMA Cons == ASSUME NEW a, NEW l, IsSeq(l)
              PROVE  LET m == <<a>> \o l IN IsSeq(m) /\ m # <<>> /\ m # None /\ Head(m) = a /\ Tail(m) = l /\ Len(m) = Len(l) + 1
  <1>1. PICK S : l \in Seq(S) BY DEF IsSeq
  <1> DEFINE T == S \cup {a}
             m == <<a>> \o l
  <1>2. l \in Seq(T) /\ Len(l) \in Nat
    <2>1. l \in [1..Len(l) -> T] /\ Len(l) \in Nat BY <1>1
    <2> QED BY <2>1
  <1>3. m \in Seq(T) /\ Len(m) = Len(l) + 1 /\ m[1] = a /\ \A i \in 1..Len(l) : m[i + 1] = l[i] BY <1>2
  <1>4. m # <<>> BY <1>2, <1>3, Nil
  <1>5. m # None
    <2>1. 0 \notin DOMAIN m BY <1>3
    <2> QED BY <2>1 DEF None
  <1>6. Tail(m) \in Seq(T) /\ Len(Tail(m)) = Len(l) /\ \A i \in 1..Len(l) : Tail(m)[i] = l[i] BY <1>2, <1>3, <1>4
  <1>7. Tail(m) = l BY <1>2, <1>6, SameSeq DEF IsSeq
  <1>8. Head(m) = a BY <1>3, <1>4
  <1> QED BY <1>3, <1>4, <1>5, <1>7, <1>8 DEF IsSeq
LEMMA Lengths == \A l : IsSeq(l) => Len(l) \in Nat /\ (Len(l) = 0 <=> l = <<>>) /\ DOMAIN l = 1..Len(l) BY DEF IsSeq
LEMMA Tails == ASSUME NEW l, IsSeq(l), l # <<>>
               PROVE  IsSeq(Tail(l)) /\ Len(l) = Len(Tail(l)) + 1 /\ Len(Tail(l)) \in Nat /\ Head(l) = l[1] /\ \A i \in 1..Len(Tail(l)) : Tail(l)[i] = l[i + 1]
  <1>1. PICK S : l \in Seq(S) BY DEF IsSeq
  <1> QED BY <1>1 DEF IsSeq
====
