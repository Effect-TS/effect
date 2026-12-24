---- MODULE Arrays ----
\* Arrays, and what Array.prototype.pop does to them.
EXTENDS Builtins

\* Arrays have fewer elements than IntLimit, which is 2^30.
Whole(n) == NumFromInt(n)
LEMMA WholeIs == \A n \in 0..(IntLimit - 1) :
    /\ Whole(n) = [k |-> "int", neg |-> FALSE, i |-> n, m |-> <<>>, e |-> 0] /\ (NumIsZero(Whole(n)) <=> n = 0) /\ Whole(0) = PosZero
    /\ NumToIntegerOrInfinity(Whole(n)) = Whole(n) /\ NumClampLength(Whole(n)) = Whole(n) /\ NumToUint32(Whole(n)) = Whole(n)
    /\ NumSameValueZero(Whole(n), Whole(n)) /\ (n # 0 => NumSub(Whole(n), OneNum) = Whole(n - 1))
    /\ \A m \in 0..(IntLimit - 1) : NumLess(Whole(n), Whole(m)) = (n < m)
  <1> SUFFICES ASSUME NEW n \in 0..(IntLimit - 1)
               PROVE  /\ Whole(n) = [k |-> "int", neg |-> FALSE, i |-> n, m |-> <<>>, e |-> 0] /\ (NumIsZero(Whole(n)) <=> n = 0) /\ Whole(0) = PosZero
                      /\ NumToIntegerOrInfinity(Whole(n)) = Whole(n) /\ NumClampLength(Whole(n)) = Whole(n) /\ NumToUint32(Whole(n)) = Whole(n)
                      /\ NumSameValueZero(Whole(n), Whole(n)) /\ (n # 0 => NumSub(Whole(n), OneNum) = Whole(n - 1))
                      /\ \A m \in 0..(IntLimit - 1) : NumLess(Whole(n), Whole(m)) = (n < m) OBVIOUS
  <1>0. IntLimit = 1073741824 BY DEF IntLimit
  <1>1. \A m \in 0..(IntLimit - 1) : Whole(m) = [k |-> "int", neg |-> FALSE, i |-> m, m |-> <<>>, e |-> 0] BY <1>0 DEF Whole, NumFromInt, NumIntNum, MkNum
  <1>2. 0 \in 0..(IntLimit - 1) /\ 1 \in 0..(IntLimit - 1) BY <1>0
  <1>3. PosZero = Whole(0) BY <1>1, <1>2 DEF PosZero, MkNum
  <1>4. NumIsZero(Whole(n)) <=> n = 0 BY <1>1 DEF NumIsZero
  <1>5. NumToIntegerOrInfinity(Whole(n)) = Whole(n) BY <1>1, <1>3, <1>4 DEF NumToIntegerOrInfinity, MathTrunc, NumIsNonintegral
  <1>6. NumClampLength(Whole(n)) = Whole(n) BY <1>1, <1>3 DEF NumClampLength, NumToLength
  <1>7. NumToUint32(Whole(n)) = Whole(n) /\ NumSameValueZero(Whole(n), Whole(n)) BY <1>1 DEF NumToUint32, NumSameValueZero
  <1>8. ASSUME n # 0 PROVE NumSub(Whole(n), OneNum) = Whole(n - 1)
    <2>1. OneNum = [k |-> "int", neg |-> FALSE, i |-> 1, m |-> <<>>, e |-> 0] BY <1>1, <1>2 DEF OneNum, Whole
    <2>2. NumUnaryMinus(OneNum) = [k |-> "int", neg |-> TRUE, i |-> -1, m |-> <<>>, e |-> 0] BY <2>1 DEF NumUnaryMinus, NumIntNum, MkNum
    <2>3. NumSub(Whole(n), OneNum) = NumFromInt(n + (-1)) BY <1>1, <2>2 DEF NumSub, NumSubtract, NumAdd
    <2>4. n + (-1) = n - 1 OBVIOUS
    <2> QED BY <2>3, <2>4 DEF Whole
  <1>9. \A m \in 0..(IntLimit - 1) : NumLess(Whole(n), Whole(m)) = (n < m) BY <1>1 DEF NumLess, NumLessThan, NumIsNaN
  <1> QED BY <1>1, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9
\* The keys of the elements, which are the texts of 0, 1 and so on.
KeyOf(i) == Index(Whole(i))
LengthKey == SV("length")
LengthDesc(n) == [value |-> Num(Whole(n)), writable |-> True, get |-> Absent, set |-> Absent, enumerable |-> False, configurable |-> False]
ItemDesc(v) == [value |-> v, writable |-> True, get |-> Absent, set |-> Absent, enumerable |-> True, configurable |-> True]
\* The text of i reads as i.
ReadsBack(i) == StrToNum(KeyOf(i).value) = Whole(i)
IsMap(f) == f = [x \in DOMAIN f |-> f[x]]
\* An array with the elements l, and no other keys.
IsItems(o, l) ==
  /\ IsSeq(l) /\ Len(l) < IntLimit /\ o = [x \in DOMAIN o |-> o[x]] /\ {"class", "proto", "props"} \subseteq DOMAIN o /\ o.class = "array"
  /\ IsMap(o.props) /\ NamedBucket \in DOMAIN o.props /\ IsMap(o.props[NamedBucket]) /\ LengthKey \in DOMAIN o.props[NamedBucket] /\ o.props[NamedBucket][LengthKey] = LengthDesc(Len(l))
  /\ (\A i \in 1..Len(l) : IsValue(l[i]) /\ OrdinaryGetOwnProperty(o, KeyOf(i - 1)) = ItemDesc(l[i]) /\ ReadsBack(i - 1))
  /\ (\E m \in Nat : \A b \in DOMAIN o.props : b = NamedBucket \/ b \in 0..m)
  /\ (\A b \in DOMAIN o.props : b # NamedBucket => \A k \in DOMAIN o.props[b] : PropBucket(k) = b /\ \E i \in 1..Len(l) : k = KeyOf(i - 1))
IsList(s, a, l) == IsIn(s, a) /\ IsItems(O(s, a), l)
LEMMA LengthName == PropBucket(LengthKey) = NamedBucket /\ LengthKey.type = "string"
  BY DEF LengthKey, SV, N, PropBucket, IsArrayIndex, IsArrayIndexUnits, IsDigit, IsString, Str
\* Without its last element.
Shorter(o, n) == [DropProp(o, KeyOf(n - 1)) EXCEPT !.props[NamedBucket][LengthKey].value = Num(Whole(n - 1))]
LEMMA ShorterIs ==
  ASSUME NEW o, NEW l, NEW n, IsItems(o, l), n = Len(l), n # 0
  PROVE  LET k == KeyOf(n - 1)
             p == DropProp(o, k)
             q == Shorter(o, n)
             r == SubSeq(l, 1, n - 1) IN
         /\ IsItems(q, r) /\ q.proto = o.proto /\ (\A x : x # k /\ x # LengthKey => OrdinaryGetOwnProperty(q, x) = OrdinaryGetOwnProperty(o, x))
         /\ OrdinaryGetOwnProperty(o, k) = ItemDesc(l[n]) /\ p.class = "array" /\ OrdinaryGetOwnProperty(p, LengthKey) = LengthDesc(n) /\ PutProp(p, LengthKey, LengthDesc(n - 1)) = q
         /\ q.props[NamedBucket][LengthKey] = LengthDesc(n - 1)
  <1> DEFINE k == KeyOf(n - 1)
             c == PropBucket(k)
             p == DropProp(o, k)
             q == Shorter(o, n)
             r == SubSeq(l, 1, n - 1)
  <1>0. n \in Nat /\ n \in 1..n /\ n - 1 \in Nat /\ IsSeq(l) /\ IntLimit = 1073741824 /\ n < IntLimit BY Lengths DEF IsItems, IntLimit
  <1>1. OrdinaryGetOwnProperty(o, k) = ItemDesc(l[n]) /\ IsValue(l[n]) BY <1>0 DEF IsItems
  <1>2. HasProp(o, k) /\ c \in DOMAIN o.props /\ k \in DOMAIN o.props[c] /\ o.props[c][k] = ItemDesc(l[n])
    <2>1. ItemDesc(l[n]) # Absent BY DEF ItemDesc, Absent
    <2> QED BY <1>1, <2>1 DEF OrdinaryGetOwnProperty, HasProp
  <1>3. k # LengthKey
    <2>1. LengthDesc(n).configurable # ItemDesc(l[n]).configurable BY DEF LengthDesc, ItemDesc, True, False
    <2> QED BY <1>0, <1>2, <2>1, LengthName DEF IsItems
  <1> HIDE DEF k, c
  <1>4. /\ p = [x \in DOMAIN p |-> p[x]] /\ DOMAIN p = DOMAIN o /\ p.class = "array" /\ p.proto = o.proto /\ DOMAIN p.props = DOMAIN o.props
        /\ (\A b \in DOMAIN o.props : b # c => p.props[b] = o.props[b]) /\ DOMAIN p.props[c] = DOMAIN o.props[c] \ {k} /\ \A x \in DOMAIN p.props[c] : p.props[c][x] = o.props[c][x]
    BY <1>2 DEF DropProp, IsItems, c
  <1> HIDE DEF p
  <1>5. NamedBucket \in DOMAIN p.props /\ LengthKey \in DOMAIN p.props[NamedBucket] /\ p.props[NamedBucket][LengthKey] = LengthDesc(n)
    <2>1. CASE c = NamedBucket BY <1>0, <1>3, <1>4, <2>1 DEF IsItems
    <2>2. CASE c # NamedBucket BY <1>0, <1>4, <2>2 DEF IsItems
    <2> QED BY <2>1, <2>2
  <1>6. OrdinaryGetOwnProperty(p, LengthKey) = LengthDesc(n) BY <1>5, LengthName DEF OrdinaryGetOwnProperty, HasProp
  <1>7. q = [p EXCEPT !.props[NamedBucket][LengthKey] = LengthDesc(n - 1)]
    <2>1. [LengthDesc(n) EXCEPT !.value = Num(Whole(n - 1))] = LengthDesc(n - 1) BY DEF LengthDesc
    <2>2. q = [p EXCEPT !.props[NamedBucket][LengthKey].value = Num(Whole(n - 1))] BY DEF Shorter, p, k
    <2> QED BY <1>5, <2>1, <2>2
  <1>8. PutProp(p, LengthKey, LengthDesc(n - 1)) = q BY <1>5, <1>7, LengthName DEF PutProp
  <1> HIDE DEF q
  <1>9. /\ q = [x \in DOMAIN q |-> q[x]] /\ DOMAIN q = DOMAIN o /\ q.class = "array" /\ q.proto = o.proto /\ DOMAIN q.props = DOMAIN o.props
        /\ (\A b \in DOMAIN o.props : b # NamedBucket => q.props[b] = p.props[b]) /\ DOMAIN q.props[NamedBucket] = DOMAIN p.props[NamedBucket]
        /\ q.props[NamedBucket][LengthKey] = LengthDesc(n - 1) /\ \A x \in DOMAIN p.props[NamedBucket] : x # LengthKey => q.props[NamedBucket][x] = p.props[NamedBucket][x]
    BY <1>4, <1>5, <1>7 DEF IsItems
  <1>10. ASSUME NEW x, x # k, x # LengthKey PROVE OrdinaryGetOwnProperty(q, x) = OrdinaryGetOwnProperty(o, x)
    <2>1. \A b \in DOMAIN o.props : (x \in DOMAIN q.props[b] <=> x \in DOMAIN o.props[b]) /\ (x \in DOMAIN q.props[b] => q.props[b][x] = o.props[b][x])
      <3>1. \A b \in DOMAIN o.props : (x \in DOMAIN p.props[b] <=> x \in DOMAIN o.props[b]) /\ (x \in DOMAIN p.props[b] => p.props[b][x] = o.props[b][x]) BY <1>4, <1>10
      <3> QED BY <1>5, <1>9, <1>10, <3>1
    <2> QED BY <1>9, <2>1 DEF OrdinaryGetOwnProperty, HasProp
  <1>11. IsSeq(r) /\ Len(r) = n - 1 /\ \A i \in 1..(n - 1) : r[i] = l[i]
    <2>1. PICK S : l \in Seq(S) BY <1>0 DEF IsSeq
    <2>2. r \in Seq(S) /\ Len(r) = n - 1 /\ \A i \in 1..(n - 1) : r[i] = l[i] BY <1>0, <2>1
    <2> QED BY <2>2 DEF IsSeq
  <1> HIDE DEF r
  \* The other elements have other keys, for their keys read as other numbers.
  <1>12. ASSUME NEW i \in 1..(n - 1) PROVE i \in 1..n /\ KeyOf(i - 1) # k /\ KeyOf(i - 1) # LengthKey
    <2>1. i \in 1..n /\ i - 1 \in 0..(IntLimit - 1) /\ n - 1 \in 0..(IntLimit - 1) /\ i - 1 # n - 1 BY <1>0
    <2>2. StrToNum(KeyOf(i - 1).value) = Whole(i - 1) /\ StrToNum(k.value) = Whole(n - 1) BY <1>0, <2>1 DEF IsItems, ReadsBack, k
    <2>3. Whole(i - 1).i = i - 1 /\ Whole(n - 1).i = n - 1 BY <2>1, WholeIs
    <2>4. KeyOf(i - 1) # LengthKey
      <3>1. OrdinaryGetOwnProperty(o, KeyOf(i - 1)) = ItemDesc(l[i]) BY <1>0, <2>1 DEF IsItems
      <3>2. OrdinaryGetOwnProperty(o, LengthKey) = LengthDesc(n) BY <1>0, LengthName DEF IsItems, OrdinaryGetOwnProperty, HasProp
      <3>3. LengthDesc(n).configurable # ItemDesc(l[i]).configurable BY DEF LengthDesc, ItemDesc, True, False
      <3> QED BY <3>1, <3>2, <3>3
    <2> QED BY <2>1, <2>2, <2>3, <2>4
  <1>13. ASSUME NEW i \in 1..(n - 1) PROVE IsValue(r[i]) /\ OrdinaryGetOwnProperty(q, KeyOf(i - 1)) = ItemDesc(r[i]) /\ ReadsBack(i - 1) BY <1>0, <1>10, <1>11, <1>12 DEF IsItems
  <1>14. ASSUME NEW b \in DOMAIN q.props, b # NamedBucket, NEW x \in DOMAIN q.props[b] PROVE PropBucket(x) = b /\ \E i \in 1..(n - 1) : x = KeyOf(i - 1)
    <2>1. b \in DOMAIN o.props /\ x \in DOMAIN p.props[b] BY <1>9, <1>14
    <2>2. x \in DOMAIN o.props[b] /\ x # k
      <3>1. CASE b = c BY <1>4, <2>1, <3>1
      <3>2. CASE b # c
        <4>1. x \in DOMAIN o.props[b] BY <1>4, <2>1, <3>2
        <4>2. PropBucket(x) = b BY <1>14, <2>1, <4>1 DEF IsItems
        <4> QED BY <3>2, <4>1, <4>2 DEF c
      <3> QED BY <3>1, <3>2
    <2>3. PropBucket(x) = b /\ \E i \in 1..n : x = KeyOf(i - 1) BY <1>0, <1>14, <2>1, <2>2 DEF IsItems
    <2>4. PICK i \in 1..n : x = KeyOf(i - 1) BY <2>3
    <2>5. i \in 1..(n - 1)
      <3>1. i # n BY <2>2, <2>4 DEF k
      <3> QED BY <1>0, <3>1
    <2> QED BY <2>3, <2>4, <2>5
  <1>15. \E m \in Nat : \A b \in DOMAIN q.props : b = NamedBucket \/ b \in 0..m BY <1>9 DEF IsItems
  <1>16. IsItems(q, r)
    <2>1. Len(r) < IntLimit BY <1>0, <1>11
    <2>2. {"class", "proto", "props"} \subseteq DOMAIN q /\ NamedBucket \in DOMAIN q.props /\ LengthKey \in DOMAIN q.props[NamedBucket] BY <1>5, <1>9 DEF IsItems
    <2>3. IsMap(p.props) /\ IsMap(p.props[NamedBucket])
      <3>1. p.props = [o.props EXCEPT ![c] = [x \in DOMAIN @ \ {k} |-> @[x]]] BY <1>2 DEF DropProp, IsItems, c, p, k
      <3> QED BY <1>2, <3>1 DEF IsItems, IsMap
    <2>4. IsMap(q.props) /\ IsMap(q.props[NamedBucket])
      <3>1. q.props = [p.props EXCEPT ![NamedBucket][LengthKey] = LengthDesc(n - 1)] BY <1>4, <1>7 DEF IsItems
      <3> QED BY <1>5, <2>3, <3>1 DEF IsMap
    <2> QED BY <1>9, <1>11, <1>13, <1>14, <1>15, <2>1, <2>2, <2>4 DEF IsItems
  <1> QED BY <1>1, <1>4, <1>6, <1>8, <1>9, <1>10, <1>16 DEF k, p, q, r
\* The keys of the elements in order, as the spec lists them. All that matters is that they are keys the array has.
LEMMA SortStep == ASSUME NEW S, NEW a, a \in S, \A y \in S : a <= y /\ y \in Int, Finishes_SortInts(S \ {a}) PROVE Finishes_SortInts(S) /\ SortInts(S) = <<a>> \o SortInts(S \ {a})
  <1>1. \A x \in S : (\A y \in S : x <= y) => x = a
    <2>1. ASSUME NEW x \in S, \A y \in S : x <= y PROVE x = a
      <3>1. x <= a /\ a <= x /\ x \in Int /\ a \in Int BY <2>1
      <3> QED BY <3>1
    <2> QED BY <2>1
  <1>2. Finishes_SortInts(S)
    <2>1. \A x \in S : (\A y \in S : x <= y) => Finishes_SortInts(S \ {x}) BY <1>1
    <2> QED BY <2>1, SortInts_Finishes DEF Inner_Finishes_SortInts
  <1>3. \E x \in S : (\A y \in S : x <= y) /\ SortInts(S) = <<x>> \o SortInts(S \ {x}) BY <1>2, SortInts_Is DEF Inner_SortInts
  <1> QED BY <1>1, <1>2, <1>3
LEMMA SortsInts == \A m \in Nat : \A S : S \subseteq 0..m => Finishes_SortInts(S) /\ IsSeq(SortInts(S)) /\ \A i \in 1..Len(SortInts(S)) : SortInts(S)[i] \in S
  <1> SUFFICES ASSUME NEW m \in Nat PROVE \A S : S \subseteq 0..m => Finishes_SortInts(S) /\ IsSeq(SortInts(S)) /\ \A i \in 1..Len(SortInts(S)) : SortInts(S)[i] \in S OBVIOUS
  <1> DEFINE R(S) == Finishes_SortInts(S) /\ IsSeq(SortInts(S)) /\ \A i \in 1..Len(SortInts(S)) : SortInts(S)[i] \in S
             P(j) == \A S : S \subseteq (m + 1 - j)..m => R(S)
             Good == {j \in Nat : j <= m + 1 => P(j)}
  <1>1. P(0)
    <2> SUFFICES ASSUME NEW S, S \subseteq (m + 1 - 0)..m PROVE R(S) OBVIOUS
    <2>1. S = {}
      <3>1. \A x : x \notin (m + 1 - 0)..m OBVIOUS
      <3> QED BY <3>1
    <2>2. Finishes_SortInts(S) /\ SortInts(S) = <<>> BY <2>1, SortInts_Finishes, SortInts_Is
    <2> QED BY <2>2, Nil
  <1>2. ASSUME NEW j \in Nat, j + 1 <= m + 1, P(j) PROVE P(j + 1)
    <2> SUFFICES ASSUME NEW S, S \subseteq (m + 1 - (j + 1))..m PROVE R(S) OBVIOUS
    <2> DEFINE a == m + 1 - (j + 1)
    <2>1. a \in Nat /\ m + 1 - j = a + 1 BY <1>2
    <2> HIDE DEF a
    <2>2. CASE a \notin S
      <3>1. S \subseteq (m + 1 - j)..m
        <4>1. ASSUME NEW x \in S PROVE x \in (a + 1)..m
          <5>1. x \in a..m /\ x # a BY <2>2, <4>1 DEF a
          <5> QED BY <2>1, <5>1
        <4> QED BY <2>1, <4>1
      <3> HIDE DEF R
      <3> QED BY <1>2, <3>1
    <2>3. CASE a \in S

      <3>1. \A y \in S : a <= y /\ y \in Int
        <4>1. \A y \in S : y \in a..m BY DEF a
        <4> QED BY <2>1, <4>1

      <3>4. S \ {a} \subseteq (m + 1 - j)..m
        <4>1. ASSUME NEW x \in S \ {a} PROVE x \in (a + 1)..m
          <5>1. x \in a..m /\ x # a BY <4>1 DEF a
          <5> QED BY <2>1, <5>1
        <4> QED BY <2>1, <4>1
      <3>5. R(S \ {a})
        <4> HIDE DEF R
        <4> QED BY <1>2, <3>4
      <3>6. S # {} BY <2>3
      <3>8. Finishes_SortInts(S) /\ SortInts(S) = <<a>> \o SortInts(S \ {a}) BY <2>3, <3>1, <3>5, SortStep
      <3>9. PICK r : r = SortInts(S \ {a}) /\ IsSeq(r) /\ \A i \in 1..Len(r) : r[i] \in S \ {a} BY <3>5
      <3>10. IsSeq(<<a>> \o r) /\ <<a>> \o r # <<>> /\ Head(<<a>> \o r) = a /\ Tail(<<a>> \o r) = r BY <3>9, Cons
      <3>11. \A i \in 1..Len(<<a>> \o r) : (<<a>> \o r)[i] \in S
        <4>1. PICK l : l = <<a>> \o r OBVIOUS
        <4>2. IsSeq(l) /\ Len(l) = Len(r) + 1 /\ l[1] = a /\ Len(r) \in Nat /\ \A i \in 1..Len(r) : r[i] = l[i + 1] BY <3>10, <4>1, Tails
        <4>3. ASSUME NEW i \in 1..Len(l) PROVE l[i] \in S
          <5>1. CASE i = 1 BY <2>3, <4>2, <5>1
          <5>2. CASE i # 1
            <6>1. i - 1 \in 1..Len(r) /\ (i - 1) + 1 = i BY <4>2, <5>2
            <6>2. l[i] = r[i - 1] BY <4>2, <6>1
            <6> QED BY <3>9, <6>1, <6>2
          <5> QED BY <5>1, <5>2
        <4> QED BY <4>1, <4>3
      <3> QED BY <3>8, <3>9, <3>10, <3>11
    <2> QED BY <2>2, <2>3
  <1>3. P(m + 1)
    <2> HIDE DEF P
    <2>1. 0 \in Good BY <1>1
    <2>2. ASSUME NEW j \in Good PROVE j + 1 \in Good BY <1>2, <2>2
    <2>3. Good = Nat BY <2>1, <2>2, NatInduction
    <2>4. m + 1 \in Good /\ m + 1 <= m + 1 BY <2>3
    <2> QED BY <2>4
  <1>4. m + 1 - (m + 1) = 0 OBVIOUS
  <1> HIDE DEF R
  <1> QED BY <1>3, <1>4 DEF R
\* What is in lists joined into one is in one of them.
LEMMA FoldHas == \A n \in Nat : \A q : AreSeqs(q) /\ Len(q) = n => \A i \in 1..Len(FoldLeftSeq(q)) : \E j \in 1..Len(q) : \E k \in 1..Len(q[j]) : FoldLeftSeq(q)[i] = q[j][k]
  <1> DEFINE R(q) == \A i \in 1..Len(FoldLeftSeq(q)) : \E j \in 1..Len(q) : \E k \in 1..Len(q[j]) : FoldLeftSeq(q)[i] = q[j][k]
             P(n) == \A q : AreSeqs(q) /\ Len(q) = n => R(q)
             Good == {n \in Nat : P(n)}
  <1>1. P(0)
    <2> SUFFICES ASSUME NEW q, AreSeqs(q), Len(q) = 0 PROVE R(q) OBVIOUS
    <2>1. q = <<>> BY Lengths DEF AreSeqs
    <2> QED BY <2>1, Small, Nil
  <1>2. ASSUME NEW n \in Nat, P(n) PROVE P(n + 1)
    <2> SUFFICES ASSUME NEW q, AreSeqs(q), Len(q) = n + 1 PROVE R(q) OBVIOUS
    <2>1. PICK t : t = Tail(q) OBVIOUS
    <2>2. q # <<>> /\ IsSeq(t) /\ Len(t) = n /\ \A i \in 1..n : t[i] = q[i + 1] /\ i + 1 \in 1..(n + 1)
      <3>1. q # <<>> BY <1>2, Lengths DEF AreSeqs
      <3>2. IsSeq(t) /\ Len(q) = Len(t) + 1 /\ Len(t) \in Nat /\ \A i \in 1..Len(t) : t[i] = q[i + 1] BY <2>1, <3>1, Tails DEF AreSeqs
      <3>3. Len(t) = n BY <1>2, <3>2
      <3> QED BY <1>2, <3>1, <3>2, <3>3
    <2>3. AreSeqs(t) BY <2>2 DEF AreSeqs
    <2>4. R(t) BY <1>2, <2>2, <2>3
    <2>5. PICK a, f : a = q[1] /\ f = FoldLeftSeq(t) /\ FoldLeftSeq(q) = a \o f /\ IsSeq(a) /\ IsSeq(f)
      <3>1. 1 \in 1..Len(q) BY <1>2
      <3>2. FoldLeftSeq(q) = q[1] \o FoldLeftSeq(t) BY <2>1, <2>2, FoldStep
      <3>3. IsSeq(q[1]) /\ IsSeq(FoldLeftSeq(t)) BY <2>3, <3>1, FoldEnds DEF AreSeqs
      <3> QED BY <3>2, <3>3
    <2>6. Len(a \o f) = Len(a) + Len(f) /\ (\A i \in 1..Len(a) : (a \o f)[i] = a[i]) /\ (\A i \in 1..Len(f) : (a \o f)[Len(a) + i] = f[i]) /\ Len(a) \in Nat /\ Len(f) \in Nat BY <2>5, Joined, Lengths
    <2>7. ASSUME NEW i \in 1..Len(a \o f) PROVE \E j \in 1..Len(q) : \E k \in 1..Len(q[j]) : (a \o f)[i] = q[j][k]
      <3>1. CASE i <= Len(a)
        <4>1. i \in 1..Len(a) /\ 1 \in 1..Len(q) BY <1>2, <2>6, <3>1
        <4> QED BY <2>5, <2>6, <4>1
      <3>2. CASE ~(i <= Len(a))
        <4>1. PICK x \in 1..Len(f) : i = Len(a) + x
          <5>1. i - Len(a) \in 1..Len(f) /\ i = Len(a) + (i - Len(a)) BY <2>6, <3>2
          <5> QED BY <5>1
        <4>2. PICK j \in 1..Len(t) : \E k \in 1..Len(t[j]) : f[x] = t[j][k] BY <2>4, <2>5
        <4>4. PICK k \in 1..Len(t[j]) : f[x] = t[j][k] BY <4>2
        <4>3. t[j] = q[j + 1] /\ j + 1 \in 1..Len(q) BY <1>2, <2>2
        <4> QED BY <2>6, <4>1, <4>3, <4>4
      <3> QED BY <3>1, <3>2
    <2> QED BY <2>5, <2>7
  <1>3. Good = Nat
    <2> HIDE DEF P
    <2>1. 0 \in Good BY <1>1
    <2>2. ASSUME NEW n \in Good PROVE n + 1 \in Good BY <1>2, <2>2
    <2> QED BY <2>1, <2>2, NatInduction
  <1> QED BY <1>3
LEMMA Listed == ASSUME NEW o, NEW l, IsItems(o, l) PROVE IsSeq(OwnIndexKeys(o)) /\ \A i \in 1..Len(OwnIndexKeys(o)) : \E j \in 1..Len(l) : OwnIndexKeys(o)[i] = KeyOf(j - 1)
  <1> DEFINE S == DOMAIN o.props \ {NamedBucket}
             B(b) == BucketIndexKeys(o.props[b], b)
  <1>1. ASSUME NEW b PROVE IsSeq(B(b)) /\ \A i \in 1..Len(B(b)) : B(b)[i] \in DOMAIN o.props[b]
    <2> DEFINE prefix == IF b = 0 THEN <<>> ELSE NumToString(NumFromInt(b))
               all == [i \in 1..100 |-> Str(IF b = 0 /\ i <= 10 THEN <<47 + i>> ELSE prefix \o <<48 + ((i - 1) \div 10), 48 + ((i - 1) % 10)>>)]
               T == {all[i] : i \in 1..100}
    <2>1. all \in Seq(T)
      <3> HIDE DEF prefix
      <3>1. all \in [1..100 -> T] OBVIOUS
      <3> HIDE DEF all, T
      <3> QED BY <3>1
    <2>2. B(b) = SelectSeq(all, LAMBDA k : k \in DOMAIN o.props[b]) BY DEF BucketIndexKeys
    <2> HIDE DEF all, T, prefix
    <2>3. SelectSeq(all, LAMBDA k : k \in DOMAIN o.props[b]) \in Seq(T) /\ \A i \in 1..Len(SelectSeq(all, LAMBDA k : k \in DOMAIN o.props[b])) : SelectSeq(all, LAMBDA k : k \in DOMAIN o.props[b])[i] \in DOMAIN o.props[b] BY <2>1
    <2> HIDE DEF B
    <2> QED BY <2>2, <2>3 DEF IsSeq
  <1>2. PICK q : q = SortInts(S) OBVIOUS
  <1>3. IsSeq(q) /\ \A i \in 1..Len(q) : q[i] \in S
    <2>1. PICK m \in Nat : \A b \in DOMAIN o.props : b = NamedBucket \/ b \in 0..m BY DEF IsItems
    <2>2. S \subseteq 0..m BY <2>1
    <2> QED BY <1>2, <2>2, SortsInts
  <1> DEFINE p == [i \in DOMAIN q |-> B(q[i])]
  <1>4. AreSeqs(p) /\ Len(p) = Len(q) /\ \A i \in 1..Len(q) : p[i] = B(q[i])
    <2> DEFINE T == {B(q[i]) : i \in 1..Len(q)}
    <2> HIDE DEF B
    <2>1. DOMAIN q = 1..Len(q) /\ Len(q) \in Nat BY <1>3, Lengths
    <2>2. p \in [1..Len(q) -> T] BY <2>1
    <2>3. p \in Seq(T) /\ Len(p) = Len(q) BY <2>1, <2>2
    <2> QED BY <1>1, <2>1, <2>3 DEF AreSeqs, IsSeq
  <1>5. OwnIndexKeys(o) = FoldLeftSeq(p) BY <1>2 DEF OwnIndexKeys, ConcatMap
  <1> HIDE DEF p, B
  <1>6. IsSeq(FoldLeftSeq(p)) BY <1>4, FoldEnds
  <1>7. ASSUME NEW i \in 1..Len(FoldLeftSeq(p)) PROVE \E j \in 1..Len(l) : FoldLeftSeq(p)[i] = KeyOf(j - 1)
    <2>1. Len(p) \in Nat BY <1>4, Lengths DEF AreSeqs
    <2>2. PICK j \in 1..Len(p) : \E k \in 1..Len(p[j]) : FoldLeftSeq(p)[i] = p[j][k] BY <1>4, <2>1, FoldHas
    <2>3. PICK k \in 1..Len(p[j]) : FoldLeftSeq(p)[i] = p[j][k] BY <2>2
    <2>4. q[j] \in S /\ p[j][k] \in DOMAIN o.props[q[j]] BY <1>1, <1>3, <1>4
    <2> QED BY <2>3, <2>4 DEF IsItems
  <1> QED BY <1>5, <1>6, <1>7
LEMMA SetTwice == ASSUME NEW s, NEW v, NEW a, NEW b, IsState(s), IsIn(s, v)
                  PROVE  SetO(SetO(s, v, a), v, b) = SetO(s, v, b) /\ O(SetO(s, v, a), v) = a /\ IsState(SetO(s, v, a)) /\ IsIn(SetO(s, v, a), v)
  <1>1. PICK t : t = SetO(s, v, a) OBVIOUS
  <1>2. IsState(t) /\ t.objs.size = s.objs.size /\ t = [s EXCEPT !.objs = t.objs] /\ \A w : IsIn(s, w) => O(t, w) = IF w.id = v.id THEN a ELSE O(s, w) BY <1>1, SetsObject
  <1>3. IsIn(t, v) BY <1>2 DEF IsIn
  <1>4. PICK g, h : g = HeapSet(t.objs, v.id, b) /\ h = HeapSet(s.objs, v.id, b) OBVIOUS
  <1>5. IsHeap(g) /\ g.size = t.objs.size /\ \A j \in 1..t.objs.size : HeapGet(g, j) = IF j = v.id THEN b ELSE HeapGet(t.objs, j) BY <1>2, <1>3, <1>4, HeapSets DEF IsState, IsIn
  <1>6. IsHeap(h) /\ h.size = s.objs.size /\ \A j \in 1..s.objs.size : HeapGet(h, j) = IF j = v.id THEN b ELSE HeapGet(s.objs, j) BY <1>4, HeapSets DEF IsState, IsIn
  <1>7. t.objs = HeapSet(s.objs, v.id, a) BY <1>1 DEF SetO, IsState
  <1>8. \A j \in 1..s.objs.size : HeapGet(t.objs, j) = IF j = v.id THEN a ELSE HeapGet(s.objs, j) BY <1>7, HeapSets DEF IsState, IsIn
  <1>9. g = h BY <1>2, <1>5, <1>6, <1>8, SameHeap
  <1>10. SetO(t, v, b) = [t EXCEPT !.objs = g] /\ SetO(s, v, b) = [s EXCEPT !.objs = h] BY <1>4 DEF SetO
  <1>11. [t EXCEPT !.objs = g] = [s EXCEPT !.objs = g] BY <1>2 DEF IsState
  <1> QED BY <1>1, <1>2, <1>3, <1>9, <1>10, <1>11
LEMMA SetSame == ASSUME NEW s, NEW v, IsState(s), IsIn(s, v) PROVE SetO(s, v, O(s, v)) = s
  <1>1. PICK h : h = HeapSet(s.objs, v.id, O(s, v)) OBVIOUS
  <1>2. IsHeap(h) /\ h.size = s.objs.size /\ \A j \in 1..s.objs.size : HeapGet(h, j) = IF j = v.id THEN O(s, v) ELSE HeapGet(s.objs, j) BY <1>1, HeapSets DEF IsState, IsIn
  <1>3. h = s.objs BY <1>2, SameHeap DEF IsState, O
  <1>4. SetO(s, v, O(s, v)) = [s EXCEPT !.objs = h] BY <1>1 DEF SetO
  <1> QED BY <1>3, <1>4 DEF IsState
\* Writing the length.
NewLength(n) == [EmptyDesc EXCEPT !.value = Num(Whole(n))]
LEMMA LengthApplies == ASSUME NEW p, NEW n, NEW m PROVE ValidateAndApply(p, LengthKey, p.ext, NewLength(n), LengthDesc(m)) = [ok |-> TRUE, o |-> PutProp(p, LengthKey, LengthDesc(n))]
  <1> DEFINE d == LengthDesc(m)
             e == NewLength(n)
  <1>1. e = [value |-> Num(Whole(n)), writable |-> Absent, get |-> Absent, set |-> Absent, enumerable |-> Absent, configurable |-> Absent] BY DEF NewLength, EmptyDesc
  <1>2. Num(Whole(n)) # Absent /\ True # Absent /\ False # Absent /\ d # Absent /\ True # False BY DEF Num, Absent, True, False, LengthDesc
  <1>3. IsDataDescriptor(e) /\ IsAccessorDescriptor(e) = FALSE /\ ~IsGenericDescriptor(e) /\ IsDataDescriptor(d) /\ IsAccessorDescriptor(d) = FALSE /\ d.writable = True BY <1>1, <1>2 DEF IsDataDescriptor, IsAccessorDescriptor, IsGenericDescriptor, LengthDesc
  <1>4. [f \in DOMAIN d |-> IF e[f] # Absent THEN e[f] ELSE d[f]] = LengthDesc(n) BY <1>1, <1>2 DEF LengthDesc
  <1>5. e.enumerable = Absent /\ e.configurable = Absent /\ e.writable = Absent BY <1>1
  <1> HIDE DEF d, e
  <1> QED BY <1>2, <1>3, <1>4, <1>5, Applies DEF d, e
\* When no key is at or after the new length, setting it deletes nothing. The new length is as the spec works it
\* out, for the checker compares operators like the one here by their text.
LEMMA LastOf == \A n \in Nat : \A x : IsSeq(x) /\ Len(x) = n + 1 => LET f == SubSeq(x, 1, Len(x) - 1) IN \E S : f \in Seq(S) /\ x[n + 1] \in S /\ Len(f) = n /\ IsSeq(f) /\ x = Append(f, x[n + 1]) /\ \A i \in 1..n : f[i] = x[i]
  <1> SUFFICES ASSUME NEW n \in Nat, NEW x, IsSeq(x), Len(x) = n + 1, NEW f, f = SubSeq(x, 1, Len(x) - 1) PROVE \E S : f \in Seq(S) /\ x[n + 1] \in S /\ Len(f) = n /\ IsSeq(f) /\ x = Append(f, x[n + 1]) /\ \A i \in 1..n : f[i] = x[i] OBVIOUS
  <1>1. PICK S : x \in Seq(S) BY DEF IsSeq
  <1>2. f \in Seq(S) /\ Len(f) = n /\ (\A i \in 1..n : f[i] = x[i]) /\ x[n + 1] \in S BY <1>1
  <1>3. Append(f, x[n + 1]) \in Seq(S) /\ Len(Append(f, x[n + 1])) = n + 1 /\ Append(f, x[n + 1])[n + 1] = x[n + 1] /\ \A i \in 1..n : Append(f, x[n + 1])[i] = f[i] BY <1>2
  <1>4. \A i \in 1..(n + 1) : i = n + 1 \/ i \in 1..n OBVIOUS
  <1>5. \A i \in 1..Len(x) : x[i] = Append(f, x[n + 1])[i] BY <1>2, <1>3, <1>4
  <1> QED BY <1>1, <1>2, <1>3, <1>5, SameSeq DEF IsSeq
LEMMA NoneAfter == \A n \in Nat : \A x, s, d : IsSeq(x) /\ Len(x) = n /\ (\A i \in 1..n : NumLess(StrToNum(x[i].value), Val(Inner_ToUint32(s, d.value)).value) = TRUE) =>
                 SelectSeq(x, LAMBDA k : ~NumLess(StrToNum(k.value), Val(Inner_ToUint32(s, d.value)).value)) = <<>>
  <1> DEFINE P(n) == \A x, s, d : IsSeq(x) /\ Len(x) = n /\ (\A i \in 1..n : NumLess(StrToNum(x[i].value), Val(Inner_ToUint32(s, d.value)).value) = TRUE) =>
                 SelectSeq(x, LAMBDA k : ~NumLess(StrToNum(k.value), Val(Inner_ToUint32(s, d.value)).value)) = <<>>
             Good == {n \in Nat : P(n)}
  <1>1. P(0) BY Lengths
  <1>2. ASSUME NEW n \in Nat, P(n) PROVE P(n + 1)
    <2>1. n + 1 \in 1..(n + 1) /\ \A i \in 1..n : i \in 1..(n + 1) OBVIOUS
    <2> QED BY <1>2, <2>1, LastOf
  <1>3. Good = Nat
    <2> HIDE DEF P
    <2>1. 0 \in Good BY <1>1
    <2>2. ASSUME NEW n \in Good PROVE n + 1 \in Good BY <1>2, <2>2
    <2> QED BY <2>1, <2>2, NatInduction
  <1> QED BY <1>3
LEMMA LengthDefined ==
  ASSUME NEW s, NEW a, NEW p, NEW m, NEW n, IsState(s), IsIn(s, a), O(s, a) = p, p.class = "array", OrdinaryGetOwnProperty(p, LengthKey) = LengthDesc(m), m \in 0..(IntLimit - 1), n \in 0..(IntLimit - 1),
         LET q == PutProp(p, LengthKey, LengthDesc(n)) IN \/ n = m /\ n <= 134217728
                                                          \/ n < m /\ \E l : IsItems(q, l) /\ Len(l) = n
  PROVE  Finishes_DefineOwnProperty(s, a, LengthKey, NewLength(n)) /\ DefineOwnProperty(s, a, LengthKey, NewLength(n)) = Ok(SetO(s, a, PutProp(p, LengthKey, LengthDesc(n))), True)
  <1> DEFINE q == PutProp(p, LengthKey, LengthDesc(n))
             t == SetO(s, a, q)
             d == NewLength(n)
  <1>1. OrdinaryDefineOwnProperty(s, a, LengthKey, d) = Ok(t, True) BY LengthApplies DEF OrdinaryDefineOwnProperty, Bool
  <1>2. d.value = Num(Whole(n)) /\ d.value # Absent /\ d.writable = Absent /\ [d EXCEPT !.value = Num(Whole(n))] = d BY DEF NewLength, EmptyDesc, Num, Absent
  <1>3. LengthDesc(m).value.value = Whole(m) /\ LengthDesc(m).writable = True /\ Num(Whole(n)).value = Whole(n) /\ Num(Whole(n)).type = "number" BY DEF LengthDesc, Num
  <1>4. Finishes_ToNumber(s, Num(Whole(n))) /\ ToNumber(s, Num(Whole(n))) = Ok(s, Num(Whole(n))) BY <1>3, ToNumber_Finishes, ToNumber_Is DEF PrimitiveToNumber
  <1>5. Finishes_ToUint32(s, Num(Whole(n))) /\ ToUint32(s, Num(Whole(n))) = Ok(s, Num(Whole(n)))
    <2>1. Finishes_ToUint32(s, Num(Whole(n))) BY <1>4, ToUint32_Finishes DEF Inner_Finishes_ToNumber
    <2>2. NumToUint32(Whole(n)) = Whole(n) BY WholeIs
    <2> QED BY <1>3, <1>4, <2>1, <2>2, OkIs, ToUint32_Is DEF Inner_ToNumber
  <1>6. NumSameValueZero(Whole(n), Whole(n)) /\ NumLess(Whole(n), Whole(m)) = (n < m) BY WholeIs
  <1> HIDE DEF d, t, q
  <1>8. Finishes_ArraySetLength(s, a, d) BY <1>2, <1>4, <1>5, OkIs, ArraySetLength_Finishes DEF Inner_ToUint32, Inner_Finishes_ToUint32, Inner_Finishes_ToNumber
  <1>7. ArraySetLength(s, a, d) = Ok(t, True)
    <2>1. CASE n = m /\ n <= 134217728
      <3>1. NumLess(Whole(n), Whole(m)) = FALSE BY <1>6, <2>1
      <3>2. NumLess(ElementsMost, Whole(n)) = FALSE
        <4>1. ElementsMost = Whole(134217728) /\ 134217728 \in 0..(IntLimit - 1) BY DEF ElementsMost, Whole, IntLimit
        <4>2. NumLess(Whole(134217728), Whole(n)) = (134217728 < n) BY <4>1, WholeIs
        <4>3. ~(134217728 < n) BY <2>1
        <4> QED BY <4>1, <4>2, <4>3
      <3> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>8, <3>1, <3>2, OkIs, ArraySetLength_Is DEF Inner_ToUint32, Inner_ToNumber, LengthKey
    <2>2. CASE n < m /\ \E l : IsItems(q, l) /\ Len(l) = n
      <3>1. PICK l : IsItems(q, l) /\ Len(l) = n BY <2>2
      <3>2. O(t, a) = q /\ SetO(t, a, q) = t /\ IsState(t) BY SetTwice DEF t
      \* None of the keys is at or after the new length, so setting it deletes nothing more.
      <3> DEFINE L == Val(ToUint32(s, d.value)).value
      <3>7. L = Whole(n) BY <1>2, <1>3, <1>5, OkIs
      <3>8. L = Val(Inner_ToUint32(s, d.value)).value BY DEF Inner_ToUint32
      <3>9. Inner_ToUint32(s, d.value) = Ok(s, Num(Whole(n))) BY <1>2, <1>5 DEF Inner_ToUint32
      <3> HIDE DEF L
      <3>3. /\ IsSeq(OwnIndexKeys(q)) /\ Len(OwnIndexKeys(q)) \in Nat
            /\ \A i \in 1..Len(OwnIndexKeys(q)) : NumLess(StrToNum(OwnIndexKeys(q)[i].value), Val(Inner_ToUint32(s, d.value)).value) = TRUE
        <4>1. ASSUME NEW i \in 1..Len(OwnIndexKeys(q)) PROVE NumLess(StrToNum(OwnIndexKeys(q)[i].value), Whole(n)) = TRUE
          <5>1. PICK j \in 1..n : OwnIndexKeys(q)[i] = KeyOf(j - 1) BY <3>1, <4>1, Listed
          <5>2. StrToNum(KeyOf(j - 1).value) = Whole(j - 1) BY <3>1, <5>1 DEF IsItems, ReadsBack
          <5>3. j - 1 \in 0..(IntLimit - 1) /\ j - 1 < n BY DEF IntLimit
          <5> QED BY <5>1, <5>2, <5>3, WholeIs
        <4>2. IsSeq(OwnIndexKeys(q)) /\ Len(OwnIndexKeys(q)) \in Nat BY <3>1, Listed, Lengths
        <4>3. \A i \in 1..Len(OwnIndexKeys(q)) : NumLess(StrToNum(OwnIndexKeys(q)[i].value), Val(Inner_ToUint32(s, d.value)).value) = TRUE BY <3>7, <3>8, <4>1
        <4> QED BY <4>2, <4>3
      <3>4. ArrayDeleteDown(q, <<>>, 0) = [o |-> q, stopped |-> Absent] /\ Len(<<>>) = 0 BY Nil, ArrayDeleteDown_Finishes, ArrayDeleteDown_Is
      <3>5. [q EXCEPT !.props[NamedBucket][LengthKey].value = Num(Whole(n)), !.props[NamedBucket][LengthKey].writable = True] = q
        <4>1. q.props[NamedBucket][LengthKey] = LengthDesc(n) BY <3>1 DEF IsItems
        <4>2. PICK z : z = LengthDesc(n) /\ z = [y \in DOMAIN z |-> z[y]] /\ z.value = Num(Whole(n)) /\ z.writable = True BY DEF LengthDesc
        <4>3. PICK c : c = q.props[NamedBucket] /\ LengthKey \in DOMAIN c /\ c[LengthKey] = z /\ q.props = [y \in DOMAIN q.props |-> q.props[y]] /\ c = [y \in DOMAIN c |-> c[y]] BY <3>1, <4>1, <4>2 DEF IsItems, IsMap
        <4> QED BY <3>1, <4>2, <4>3 DEF IsItems
      <3>6. True # False /\ Absent # False BY DEF True, False, Absent
      <3> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <2>2, <3>2, <3>3, <3>4, <3>5, <3>6, <3>9, <1>8, OkIs, ArraySetLength_Is, NoneAfter DEF Inner_ToNumber, LengthKey, Bool
    <2> QED BY <2>1, <2>2 DEF q
  <1>9. Finishes_ArrayDefineOwnProperty(s, a, LengthKey, d) BY <1>8, ArrayDefineOwnProperty_Finishes DEF LengthKey, Inner_Finishes_ArraySetLength
  <1>10. ArrayDefineOwnProperty(s, a, LengthKey, d) = Ok(t, True) BY <1>7, <1>9, ArrayDefineOwnProperty_Is DEF LengthKey, Inner_ArraySetLength
  <1>11. Finishes_DefineOwnProperty(s, a, LengthKey, d) BY <1>9, DefineOwnProperty_Finishes DEF Inner_Finishes_ArrayDefineOwnProperty
  <1> QED BY <1>10, <1>11, DefineOwnProperty_Is DEF d, t, q, Inner_ArrayDefineOwnProperty
CanBeLength(s, a, p, m, n) ==
  /\ IsState(s) /\ IsIn(s, a) /\ O(s, a) = p /\ p.class = "array" /\ OrdinaryGetOwnProperty(p, LengthKey) = LengthDesc(m) /\ m \in 0..(IntLimit - 1) /\ n \in 0..(IntLimit - 1)
  /\ ((n = m /\ n <= 134217728) \/ (n < m /\ \E l : IsItems(PutProp(p, LengthKey, LengthDesc(n)), l) /\ Len(l) = n))
LEMMA LengthSet == ASSUME NEW s, NEW a, NEW p, NEW m, NEW n, NEW x, CanBeLength(s, a, p, m, n)
                   PROVE  Finishes_SetLength(s, a, Whole(n), x) /\ SetLength(s, a, Whole(n), x) = Ok(SetO(s, a, PutProp(p, LengthKey, LengthDesc(n))), x)
  <1> DEFINE k == LengthKey
             v == Num(Whole(n))
             d == LengthDesc(m)
             t == SetO(s, a, PutProp(p, LengthKey, LengthDesc(n)))
  <1>1. IsState(s) /\ IsIn(s, a) /\ O(s, a) = p /\ p.class = "array" /\ OrdinaryGetOwnProperty(p, k) = d BY DEF CanBeLength
  <1>2. Inner_Finishes_DefineOwnProperty(s, a, k, [EmptyDesc EXCEPT !.value = v]) /\ Inner_DefineOwnProperty(s, a, k, [EmptyDesc EXCEPT !.value = v]) = Ok(t, True)
    <2>1. Finishes_DefineOwnProperty(s, a, k, NewLength(n)) /\ DefineOwnProperty(s, a, k, NewLength(n)) = Ok(t, True) BY LengthDefined DEF CanBeLength
    <2> QED BY <2>1 DEF NewLength, Inner_DefineOwnProperty, Inner_Finishes_DefineOwnProperty
  <1>3. Inner_Finishes_GetOwnProperty(s, a, k) /\ Inner_GetOwnProperty(s, a, k) = Ok(s, d) BY <1>1, OwnGot DEF Stores
  <1>4. d # Absent /\ IsDataDescriptor(d) /\ IsAccessorDescriptor(d) = FALSE /\ d.writable # False /\ IsObject(a) /\ True # False
    BY <1>1 DEF LengthDesc, Absent, IsDataDescriptor, IsAccessorDescriptor, True, False, Num, IsObject, IsIn
  <1> HIDE DEF k, v, d, t
  <1>5. Finishes_OrdinarySetWithOwnDescriptor(s, a, k, v, a, d) BY <1>2, <1>3, <1>4, OkIs, OrdinarySetWithOwnDescriptor_Finishes
  <1>6. OrdinarySetWithOwnDescriptor(s, a, k, v, a, d) = Ok(t, True) BY <1>2, <1>3, <1>4, <1>5, OkIs, OrdinarySetWithOwnDescriptor_Is
  <1>7. Finishes_OrdinarySet(s, a, k, v, a) /\ OrdinarySet(s, a, k, v, a) = Ok(t, True) BY <1>3, <1>5, <1>6, OkIs, OrdinarySet_Finishes, OrdinarySet_Is DEF Inner_OrdinarySetWithOwnDescriptor, Inner_Finishes_OrdinarySetWithOwnDescriptor
  <1>8. Finishes_SetV(s, a, k, v, a) /\ SetV(s, a, k, v, a) = Ok(t, True) BY <1>1, <1>7, SetV_Finishes, SetV_Is DEF Inner_OrdinarySet, Inner_Finishes_OrdinarySet
  <1>9. Finishes_Set(s, a, k, v, TRUE) /\ Set(s, a, k, v, TRUE) = Ok(t, Undefined) BY <1>4, <1>8, OkIs, Set_Finishes, Set_Is DEF Inner_SetV, Inner_Finishes_SetV
  <1>10. Finishes_SetLength(s, a, Whole(n), x) BY <1>9, SetLength_Finishes DEF k, v, LengthKey, Inner_Finishes_Set
  <1> QED BY <1>9, <1>10, OkIs, SetLength_Is DEF k, v, t, LengthKey, Inner_Set
\* a without its last element, if it has one.
Popped(s, a, n) == IF n = 0 THEN s ELSE SetO(s, a, Shorter(O(s, a), n))
LEMMA LengthRead == ASSUME NEW s, NEW a, NEW l, IsState(s), IsList(s, a, l) PROVE Finishes_LengthOfArrayLike(s, a) /\ LengthOfArrayLike(s, a) = Ok(s, Num(Whole(Len(l))))
  <1> DEFINE w == Whole(Len(l))
  <1>1. Len(l) \in 0..(IntLimit - 1)
    <2>1. Len(l) \in Nat /\ Len(l) < 1073741824 BY Lengths DEF IsList, IsItems, IntLimit
    <2> QED BY <2>1 DEF IntLimit
  <1>2. HasOwn(s, a, LengthKey, Num(w)) /\ IsValue(Num(w))
    <2>1. OrdinaryGetOwnProperty(O(s, a), LengthKey) = LengthDesc(Len(l)) BY LengthName DEF IsList, IsItems, OrdinaryGetOwnProperty, HasProp
    <2> QED BY <2>1 DEF HasOwn, IsPlainObject, Stores, Own, IsList, IsItems, LengthDesc, Absent, IsDataDescriptor, Num, IsValue
  <1>3. Finishes_GetV(s, a, LengthKey, a) /\ GetV(s, a, LengthKey, a) = Ok(s, Num(w)) BY <1>2, ReadsHere, ReadsIs
  <1>4. Finishes_Get(s, a, LengthKey) /\ Get(s, a, LengthKey) = Ok(s, Num(w)) BY <1>3, Get_Finishes, Get_Is DEF Inner_GetV, Inner_Finishes_GetV
  <1>5. Finishes_ToLength(s, Num(w)) /\ ToLength(s, Num(w)) = Ok(s, Num(w))
    <2>1. Num(w).value = w /\ Num(w).type = "number" BY DEF Num
    <2> HIDE DEF w
    <2>2. Finishes_ToNumber(s, Num(w)) /\ ToNumber(s, Num(w)) = Ok(s, Num(w)) BY <2>1, ToNumber_Finishes, ToNumber_Is DEF PrimitiveToNumber
    <2>3. NumToIntegerOrInfinity(w) = w /\ NumClampLength(w) = w BY <1>1, WholeIs DEF w
    <2>5. Finishes_ToIntegerOrInfinity(s, Num(w)) BY <2>2, ToIntegerOrInfinity_Finishes DEF Inner_Finishes_ToNumber
    <2>4. ToIntegerOrInfinity(s, Num(w)) = Ok(s, Num(w)) BY <2>1, <2>2, <2>3, <2>5, OkIs, ToIntegerOrInfinity_Is DEF Inner_ToNumber
    <2>6. Finishes_ToLength(s, Num(w)) BY <2>5, ToLength_Finishes DEF Inner_Finishes_ToIntegerOrInfinity
    <2> QED BY <2>1, <2>3, <2>4, <2>6, OkIs, ToLength_Is DEF Inner_ToIntegerOrInfinity
  <1> HIDE DEF w
  <1>6. Finishes_LengthOfArrayLike(s, a) BY <1>4, <1>5, OkIs, LengthOfArrayLike_Finishes DEF LengthKey, Inner_Get, Inner_Finishes_Get, Inner_Finishes_ToLength
  <1> QED BY <1>4, <1>5, <1>6, OkIs, LengthOfArrayLike_Is DEF LengthKey, Inner_Get, Inner_ToLength, w
LEMMA PopRuns == ASSUME NEW s, NEW a, NEW l, NEW n, IsState(s), IsList(s, a, l), n = Len(l)
                 PROVE  LET r == Ok(Popped(s, a, n), IF n = 0 THEN Undefined ELSE l[n]) IN
                        Finishes_ArrayMethod(s, a, Whole(n), "pop", <<>>) /\ ArrayMethod(s, a, Whole(n), "pop", <<>>) = r
  <1>1. n \in 0..(IntLimit - 1)
    <2>1. Len(l) \in Nat /\ Len(l) < 1073741824 BY Lengths DEF IsList, IsItems, IntLimit
    <2> QED BY <2>1 DEF IntLimit
  <1>2. IsIn(s, a) /\ O(s, a).class = "array" /\ OrdinaryGetOwnProperty(O(s, a), LengthKey) = LengthDesc(n) BY LengthName DEF IsList, IsItems, OrdinaryGetOwnProperty, HasProp
  <1>3. CASE n = 0
    <2>1. CanBeLength(s, a, O(s, a), 0, 0) BY <1>1, <1>2, <1>3 DEF CanBeLength
    <2>2. PutProp(O(s, a), LengthKey, LengthDesc(0)) = O(s, a)
      <3>1. PICK o : o = O(s, a) /\ IsItems(o, l) BY DEF IsList
      <3>2. PICK z : z = LengthDesc(0) OBVIOUS
      <3>3. o = [x \in DOMAIN o |-> o[x]] /\ "props" \in DOMAIN o /\ IsMap(o.props) /\ NamedBucket \in DOMAIN o.props /\ IsMap(o.props[NamedBucket]) /\ LengthKey \in DOMAIN o.props[NamedBucket] /\ o.props[NamedBucket][LengthKey] = z BY <1>3, <3>1, <3>2 DEF IsItems
      <3>4. PutProp(o, LengthKey, z) = [o EXCEPT !.props[NamedBucket][LengthKey] = z] BY <3>3, LengthName DEF PutProp
      <3> QED BY <3>1, <3>2, <3>3, <3>4 DEF IsMap
    <2>3. Finishes_SetLength(s, a, Whole(0), Undefined) /\ SetLength(s, a, Whole(0), Undefined) = Ok(s, Undefined) BY <1>2, <2>1, <2>2, LengthSet, SetSame
    <2>4. Whole(0) = PosZero /\ NumIsZero(PosZero) BY <1>1, <1>3, WholeIs
    <2>5. Finishes_ArrayMethod(s, a, PosZero, "pop", <<>>) BY <2>3, <2>4, ArrayMethod_Finishes DEF Inner_Finishes_SetLength
    <2>6. ArrayMethod(s, a, PosZero, "pop", <<>>) = Ok(s, Undefined) BY <2>3, <2>4, <2>5, ArrayMethod_Is DEF Inner_SetLength
    <2> QED BY <1>3, <2>4, <2>5, <2>6 DEF Popped
  <1>4. CASE n # 0
    <2> DEFINE o == O(s, a)
               k == KeyOf(n - 1)
               p == DropProp(o, k)
               q == Shorter(o, n)
               t == SetO(s, a, p)
    <2>1. /\ IsItems(q, SubSeq(l, 1, n - 1)) /\ OrdinaryGetOwnProperty(o, k) = ItemDesc(l[n]) /\ p.class = "array" /\ OrdinaryGetOwnProperty(p, LengthKey) = LengthDesc(n) /\ PutProp(p, LengthKey, LengthDesc(n - 1)) = q
      BY <1>4, ShorterIs DEF IsList
    <2>2. n - 1 \in 0..(IntLimit - 1) /\ n - 1 < n /\ Len(SubSeq(l, 1, n - 1)) = n - 1
      <3>1. PICK S : l \in Seq(S) BY DEF IsList, IsItems, IsSeq
      <3>2. n \in Nat /\ n - 1 \in 0..n /\ n - 1 \in Nat /\ n - 1 < n /\ n < 1073741824 /\ IntLimit = 1073741824 BY <1>1, <1>4 DEF IntLimit
      <3>3. n - 1 \in 0..(IntLimit - 1) BY <3>2
      <3>4. Len(SubSeq(l, 1, n - 1)) = n - 1 BY <3>1, <3>2
      <3> QED BY <3>2, <3>3, <3>4
    <2>3. IsState(t) /\ IsIn(t, a) /\ O(t, a) = p /\ SetO(t, a, q) = SetO(s, a, q) BY <1>2, SetTwice
    <2>4. CanBeLength(t, a, p, n, n - 1) BY <1>1, <2>1, <2>2, <2>3 DEF CanBeLength
    <2>5. Finishes_SetLength(t, a, Whole(n - 1), l[n]) /\ SetLength(t, a, Whole(n - 1), l[n]) = Ok(SetO(s, a, q), l[n]) BY <2>1, <2>3, <2>4, LengthSet
    <2>6. ~NumIsZero(Whole(n)) /\ NumSub(Whole(n), OneNum) = Whole(n - 1) BY <1>1, <1>4, WholeIs
    <2>7. Index(Whole(n - 1)) = k BY DEF KeyOf
    <2> HIDE DEF k, p, q, t
    <2>8. IsValue(l[n]) /\ n \in 1..n
      <3>1. n \in 1..n BY <1>1, <1>4
      <3> QED BY <3>1 DEF IsList, IsItems
    <2>9. ItemDesc(l[n]) # Absent /\ IsDataDescriptor(ItemDesc(l[n])) /\ ItemDesc(l[n]).value = l[n] /\ ItemDesc(l[n]).configurable = True /\ True # False BY <2>8, Differ DEF ItemDesc, Absent, IsDataDescriptor, True, False
    <2>10. Finishes_Get(s, a, k) /\ Get(s, a, k) = Ok(s, l[n])
      <3>1. HasOwn(s, a, k, l[n]) BY <1>2, <2>1, <2>9 DEF HasOwn, IsPlainObject, Stores, Own
      <3>2. Finishes_GetV(s, a, k, a) /\ GetV(s, a, k, a) = Ok(s, l[n]) BY <2>8, <3>1, ReadsHere, ReadsIs
      <3> QED BY <3>2, Get_Finishes, Get_Is DEF Inner_GetV, Inner_Finishes_GetV
    <2>11. Finishes_DeletePropertyOrThrow(s, a, k) /\ DeletePropertyOrThrow(s, a, k) = Ok(t, True)
      <3>1. Inner_Finishes_GetOwnProperty(s, a, k) /\ Inner_GetOwnProperty(s, a, k) = Ok(s, ItemDesc(l[n])) BY <1>2, <2>1, OwnGot DEF Stores
      <3>2. Finishes_OrdinaryDelete(s, a, k) BY <3>1, OrdinaryDelete_Finishes
      <3>3. OrdinaryDelete(s, a, k) = Ok(t, True) BY <2>9, <3>1, <3>2, OkIs, OrdinaryDelete_Is DEF t, p
      <3>4. Finishes_Delete(s, a, k) BY <1>2, <3>2, Delete_Finishes DEF Inner_Finishes_OrdinaryDelete
      <3>5. Delete(s, a, k) = Ok(t, True) BY <1>2, <3>3, <3>4, Delete_Is DEF Inner_OrdinaryDelete
      <3>6. Finishes_DeletePropertyOrThrow(s, a, k) BY <3>4, DeletePropertyOrThrow_Finishes DEF Inner_Finishes_Delete
      <3> QED BY <2>9, <3>5, <3>6, OkIs, DeletePropertyOrThrow_Is DEF Inner_Delete
    <2>12. Finishes_ArrayMethod(s, a, Whole(n), "pop", <<>>) BY <2>5, <2>6, <2>7, <2>10, <2>11, OkIs, ArrayMethod_Finishes DEF Inner_Get, Inner_Finishes_Get, Inner_Finishes_SetLength, Inner_DeletePropertyOrThrow, Inner_Finishes_DeletePropertyOrThrow
    <2>13. ArrayMethod(s, a, Whole(n), "pop", <<>>) = Ok(SetO(s, a, q), l[n]) BY <2>5, <2>6, <2>7, <2>10, <2>11, <2>12, OkIs, ArrayMethod_Is DEF Inner_Get, Inner_SetLength, Inner_DeletePropertyOrThrow
    <2> QED BY <1>4, <2>12, <2>13 DEF Popped, q
  <1> QED BY <1>3, <1>4
\* a.pop() takes the last element away and gives it, or gives undefined when there is none.
THEOREM PopCalls == ASSUME NEW s, NEW pop, NEW a, NEW l, NEW n, IsState(s), IsBuiltin(s, pop, <<"Array", "pop">>), IsList(s, a, l), n = Len(l)
                    PROVE  Calls(s, pop, a, <<>>, Ok(Popped(s, a, n), IF n = 0 THEN Undefined ELSE l[n]))
  <1> DEFINE q == PushCaller(s, pop, <<>>)
             c == [f |-> pop, args |-> <<>>, next |-> s.callers]
             id == <<"Array", "pop">>
             x == IF n = 0 THEN Undefined ELSE l[n]
             u == Popped(q, a, n)
  <1>1. q = WithCallers(s, c) BY DEF PushCaller, WithCallers
  <1>2. IsState(q) /\ q.objs = s.objs /\ q.realmId = s.realmId /\ WithCallers(q, s.callers) = s BY <1>1, CallersSame
  <1> HIDE DEF q
  <1>3. IsList(q, a, l) /\ O(q, a) = O(s, a) /\ IsIn(s, a) BY <1>2 DEF IsList, IsIn, O
  <1>4. Finishes_ArrayMethod(q, a, Whole(n), "pop", <<>>) /\ ArrayMethod(q, a, Whole(n), "pop", <<>>) = Ok(u, x) BY <1>2, <1>3, PopRuns
  <1>5. Finishes_LengthOfArrayLike(q, a) /\ LengthOfArrayLike(q, a) = Ok(q, Num(Whole(n))) BY <1>2, <1>3, LengthRead
  <1>6. ToObject(q, a) = Ok(q, a) /\ Num(Whole(n)).value = Whole(n) BY <1>3 DEF IsIn, ToObject, Num
  <1> HIDE DEF u, x
  <1>7. Finishes_ArrayBuiltin(q, pop, "pop", a, <<>>, Undefined) BY <1>4, <1>5, <1>6, OkIs, ArrayBuiltin_Finishes DEF Inner_LengthOfArrayLike, Inner_Finishes_LengthOfArrayLike, Inner_Finishes_ArrayMethod
  <1>8. ArrayBuiltin(q, pop, "pop", a, <<>>, Undefined) = Ok(u, x) BY <1>4, <1>5, <1>6, <1>7, OkIs, ArrayBuiltin_Is DEF Inner_LengthOfArrayLike, Inner_ArrayMethod
  <1>9. id[1] = "Array" /\ id[2] = "pop" OBVIOUS
  <1>10. Finishes_CallBuiltin(q, pop, id, a, <<>>, Undefined) BY <1>7, <1>9, CallBuiltin_Finishes DEF Inner_Finishes_ArrayBuiltin
  <1>11. CallBuiltin(q, pop, id, a, <<>>, Undefined) = Ok(u, x) BY <1>8, <1>9, <1>10, CallBuiltin_Is DEF Inner_ArrayBuiltin
  <1>12. IsState(u) /\ u.realmId = s.realmId /\ WithCallers(u, s.callers) = Popped(s, a, n)
    <2>1. CASE n = 0 BY <1>2, <2>1 DEF u, Popped
    <2>2. CASE n # 0
      <3> DEFINE o == Shorter(O(s, a), n)
      <3>1. u = SetO(q, a, o) /\ Popped(s, a, n) = SetO(s, a, o) BY <1>3, <2>2 DEF u, Popped
      <3>2. IsIn(q, a) BY <1>3 DEF IsList
      <3> HIDE DEF o
      <3>3. IsState(u) /\ u = [q EXCEPT !.objs = u.objs] BY <1>2, <3>1, <3>2, SetsObject
      <3>4. u.objs = SetO(s, a, o).objs /\ SetO(s, a, o) = [s EXCEPT !.objs = SetO(s, a, o).objs]
        <4>1. SetO(q, a, o) = [q EXCEPT !.objs = HeapSet(s.objs, a.id, o)] /\ SetO(s, a, o) = [s EXCEPT !.objs = HeapSet(s.objs, a.id, o)] BY <1>2 DEF SetO
        <4> QED BY <1>2, <3>1, <4>1 DEF IsState
      <3>5. u.realmId = q.realmId BY <1>2, <3>3 DEF IsState
      <3>6. WithCallers(u, s.callers) = [s EXCEPT !.objs = u.objs] BY <1>1, <3>3 DEF WithCallers, IsState
      <3> QED BY <1>2, <3>1, <3>3, <3>4, <3>5, <3>6
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>10, <1>11, <1>12, BuiltinCalls DEF q, x
\* That changes this array and nothing else.
THEOREM PoppedLater == ASSUME NEW s, NEW a, NEW l, NEW n, IsState(s), IsList(s, a, l), n = Len(l)
                       PROVE  LET t == Popped(s, a, n) IN
                              /\ IsState(t) /\ Later({}, s, t) /\ t.envsHeld = s.envsHeld /\ (\A v : IsIn(s, v) /\ v.id # a.id => O(t, v) = O(s, v)) /\ t.objs.size = s.objs.size
                              /\ (n # 0 => IsList(t, a, SubSeq(l, 1, n - 1)))
  <1>1. CASE n = 0 BY <1>1, LaterSelf DEF Popped
  <1>2. CASE n # 0
    <2> DEFINE o == O(s, a)
               q == Shorter(o, n)
               k == KeyOf(n - 1)
    <2>1. PICK t : t = Popped(s, a, n) /\ t = SetO(s, a, q) BY <1>2 DEF Popped
    <2>2. IsItems(q, SubSeq(l, 1, n - 1)) /\ q.proto = o.proto /\ (\A x : x # k /\ x # LengthKey => OrdinaryGetOwnProperty(q, x) = OrdinaryGetOwnProperty(o, x)) /\ OrdinaryGetOwnProperty(o, k) = ItemDesc(l[n])
      BY <1>2, ShorterIs DEF IsList
    <2>3. IsIn(s, a) /\ o.class = "array" /\ OrdinaryGetOwnProperty(o, LengthKey) = LengthDesc(n) BY LengthName DEF IsList, IsItems, OrdinaryGetOwnProperty, HasProp
    <2> HIDE DEF q, k
    <2>4. IsState(t) /\ t.objs.size = s.objs.size /\ t = [s EXCEPT !.objs = t.objs] /\ \A w : IsIn(s, w) => O(t, w) = IF w.id = a.id THEN q ELSE O(s, w) BY <2>1, <2>3, SetsObject
    <2>5. s.objs.size \in Nat /\ \A w : IsIn(s, w) <=> IsIn(t, w) BY <2>4, Sizes DEF IsIn
    <2>6. ASSUME NEW g, NEW x, NEW y, IsFixed(s, g, x, y) PROVE IsFixed(t, g, x, y)
      <3>1. IsIn(s, g) /\ Own(s, g, x).writable = False BY <2>6 DEF IsFixed, HasOwn, IsPlainObject, Stores
      <3>2. CASE g.id # a.id
        <4>1. O(t, g) = O(s, g) BY <2>4, <3>1, <3>2
        <4> QED BY <2>5, <2>6, <4>1 DEF IsFixed, HasOwn, IsPlainObject, Stores, Own
      <3>3. CASE g.id = a.id
        <4>1. O(s, g) = o /\ O(t, g) = q BY <2>4, <3>1, <3>3 DEF O
        <4>2. LengthDesc(n).writable = True /\ ItemDesc(l[n]).writable = True /\ True # False BY DEF LengthDesc, ItemDesc, True, False
        <4>3. x # k /\ x # LengthKey BY <2>2, <2>3, <3>1, <4>1, <4>2 DEF Own
        <4>4. Own(t, g, x) = Own(s, g, x) /\ O(t, g).class = "array" BY <2>2, <4>1, <4>3 DEF Own, IsItems
        <4> QED BY <2>5, <2>6, <4>1, <4>4 DEF IsFixed, HasOwn, IsPlainObject, Stores
      <3> QED BY <3>2, <3>3
    <2>7. \A w : IsIn(s, w) /\ O(s, w).class \in {"function", "builtin"} => O(t, w) = O(s, w)
      <3>1. \A w : IsIn(s, w) /\ w.id = a.id => O(s, w) = o BY DEF O
      <3> QED BY <2>3, <2>4, <3>1
    <2>8. Later({}, s, t) BY <2>4, <2>5, <2>6, <2>7, ObjectsLater
    <2>9. t.envsHeld = s.envsHeld BY <2>4 DEF IsState
    <2>10. IsList(t, a, SubSeq(l, 1, n - 1)) BY <2>2, <2>3, <2>4, <2>5 DEF IsList
    <2> QED BY <1>2, <2>1, <2>4, <2>8, <2>9, <2>10
  <1> QED BY <1>1, <1>2
LEMMA PoppedSame == \A s, t, a, n : IsState(s) /\ IsState(t) /\ t.objs = s.objs => Popped(t, a, n).objs = Popped(s, a, n).objs
  <1> SUFFICES ASSUME NEW s, NEW t, NEW a, NEW n, IsState(s), IsState(t), t.objs = s.objs PROVE Popped(t, a, n).objs = Popped(s, a, n).objs OBVIOUS
  <1>1. PICK o : o = Shorter(O(s, a), n) OBVIOUS
  <1>2. O(t, a) = O(s, a) BY DEF O
  <1>3. SetO(s, a, o).objs = HeapSet(s.objs, a.id, o) /\ SetO(t, a, o).objs = HeapSet(s.objs, a.id, o) BY DEF SetO, IsState
  <1> QED BY <1>1, <1>2, <1>3 DEF Popped
\* A key that is not of an element, and not the length.
IsNamed(k) == IsPropertyKey(k) /\ k # LengthKey /\ \A i \in Nat : k # KeyOf(i)
THEOREM PoppedReads == ASSUME NEW s, NEW a, NEW l, NEW n, NEW v, NEW k, NEW x, IsState(s), IsList(s, a, l), n = Len(l), IsNamed(k), Reads(s, v, k, x) PROVE Reads(Popped(s, a, n), v, k, x)
  <1>1. CASE n = 0 BY <1>1 DEF Popped
  <1>2. CASE n # 0
    <2>1. PICK t : t = Popped(s, a, n) /\ t = SetO(s, a, Shorter(O(s, a), n)) BY <1>2 DEF Popped
    <2>2. n - 1 \in Nat /\ IsIn(s, a)
      <3>1. n \in Nat BY Lengths DEF IsList, IsItems
      <3> QED BY <1>2, <3>1 DEF IsList
    <2>3. PICK q : /\ q = Shorter(O(s, a), n) /\ q.class = O(s, a).class /\ q.proto = O(s, a).proto
                   /\ \A y : y # KeyOf(n - 1) /\ y # LengthKey => OrdinaryGetOwnProperty(q, y) = OrdinaryGetOwnProperty(O(s, a), y) BY <1>2, ShorterIs DEF IsList, IsItems
    <2>4. IsState(t) /\ t.objs.size = s.objs.size /\ \A w : IsIn(s, w) => O(t, w) = IF w.id = a.id THEN q ELSE O(s, w) BY <2>1, <2>2, <2>3, SetsObject
    <2>5. OrdinaryGetOwnProperty(q, k) = OrdinaryGetOwnProperty(O(s, a), k) BY <2>2, <2>3 DEF IsNamed
    <2>6. ASSUME NEW w, IsIn(s, w) PROVE O(t, w).class = O(s, w).class /\ O(t, w).proto = O(s, w).proto /\ Own(t, w, k) = Own(s, w, k)
      <3>1. CASE w.id = a.id
        <4>1. O(s, w) = O(s, a) /\ O(t, w) = q BY <2>4, <2>6, <3>1 DEF O
        <4> QED BY <2>3, <2>5, <4>1 DEF Own
      <3>2. CASE w.id # a.id BY <2>4, <2>6, <3>2 DEF Own
      <3> QED BY <3>1, <3>2
    <2>7. SameFor(s, t, k) BY <2>4, <2>6, Sizes DEF SameFor
    <2> QED BY <2>1, <2>4, <2>7, ReadsSame
  <1> QED BY <1>1, <1>2
====
