---- MODULE Pushes ----
\* What Array.prototype.push does to an array.
EXTENDS Arrays, Digits

LEMMA UnitsCount == \A m \in Nat : \A t : t \in Seq(Int) /\ Len(t) = m /\ (\A i \in 1..m : IsDigit(t[i])) => Finishes_UnitsValue(t) /\ UnitsValue(t) \in Nat
  <1> DEFINE Good == {m \in Nat : \A t : t \in Seq(Int) /\ Len(t) = m /\ (\A i \in 1..m : IsDigit(t[i])) => Finishes_UnitsValue(t) /\ UnitsValue(t) \in Nat}
  <1>1. 0 \in Good
    <2>1. \A t : t \in Seq(Int) /\ Len(t) = 0 => t = <<>> OBVIOUS
    <2>2. Finishes_UnitsValue(<<>>) /\ UnitsValue(<<>>) = 0 BY UnitsValue_Finishes, UnitsValue_Is
    <2> QED BY <2>1, <2>2
  <1>2. ASSUME NEW m \in Good PROVE m + 1 \in Good
    <2>1. ASSUME NEW t, t \in Seq(Int), Len(t) = m + 1, \A i \in 1..(m + 1) : IsDigit(t[i]) PROVE Finishes_UnitsValue(t) /\ UnitsValue(t) \in Nat
      <3>1. PICK u : u = SubSeq(t, 1, Len(t) - 1) /\ u \in Seq(Int) /\ Len(u) = m /\ \A i \in 1..m : u[i] = t[i] BY <2>1
      <3>2. \A i \in 1..m : IsDigit(u[i]) BY <2>1, <3>1
      <3>3. Finishes_UnitsValue(u) /\ UnitsValue(u) \in Nat BY <3>1, <3>2
      <3>4. t # <<>> /\ t[Len(t)] \in Int /\ t[Len(t)] >= 48 BY <2>1 DEF IsDigit
      <3>5. Finishes_UnitsValue(t) BY <3>1, <3>3, <3>4, UnitsValue_Finishes DEF Inner_Finishes_UnitsValue
      <3>6. UnitsValue(t) = UnitsValue(u) * 10 + t[Len(t)] - 48 BY <3>1, <3>4, <3>5, UnitsValue_Is DEF Inner_UnitsValue
      <3> QED BY <3>3, <3>4, <3>5, <3>6
    <2> QED BY <2>1
  <1>3. Good = Nat BY <1>1, <1>2, NatInduction
  <1> QED BY <1>3
\* The key of an element is an index, so it is not among the named ones.
LEMMA KeyIs == ASSUME NEW n \in 0..(IntLimit - 1) PROVE IsArrayIndex(KeyOf(n)) /\ PropBucket(KeyOf(n)) \in Nat /\ PropBucket(KeyOf(n)) # NamedBucket
  <1>1. KeyOf(n) = Str(TextOf(n))
    <2>1. Whole(n) = [k |-> "int", neg |-> FALSE, i |-> n, m |-> <<>>, e |-> 0] /\ (NumIsZero(Whole(n)) <=> n = 0) BY WholeIs
    <2>2. TextOf(0) = <<48>> BY OneDigit
    <2> QED BY <2>1, <2>2 DEF KeyOf, Index, NumToString, PositiveToString, TextOf
  <1>2. IsArrayIndex(KeyOf(n)) BY <1>1, IsElementKey
  <1>3. IsText(TextOf(n), n)
    <2>1. n \in 0..(10000000000 - 1) BY DEF IntLimit
    <2> QED BY <2>1, WrittenAll DEF Written
  <1>4. PropBucket(KeyOf(n)) \in Nat
    <2>1. PICK t : t = TextOf(n) /\ KeyOf(n).value = t BY <1>1 DEF Str
    <2>2. CASE Len(t) <= 2 BY <1>2, <2>1, <2>2 DEF PropBucket
    <2>3. CASE ~(Len(t) <= 2)
      <3>1. PICK u, m : u = SubSeq(t, 1, Len(t) - 2) /\ m = Len(t) - 2 /\ m \in Nat /\ u \in Seq(Int) /\ Len(u) = m /\ \A i \in 1..m : u[i] = t[i] /\ i \in 1..Len(t) BY <1>3, <2>1, <2>3 DEF IsText
      <3>2. \A i \in 1..m : IsDigit(u[i]) BY <1>3, <2>1, <3>1 DEF IsText
      <3>3. UnitsValue(u) \in Nat BY <3>1, <3>2, UnitsCount
      <3> QED BY <1>2, <2>1, <2>3, <3>1, <3>3 DEF PropBucket
    <2> QED BY <2>2, <2>3
  <1> QED BY <1>2, <1>4 DEF NamedBucket
\* An array with one more element.
Longer(o, n, v) == [PutProp(o, KeyOf(n), ItemDesc(v)) EXCEPT !.props[NamedBucket][LengthKey].value = Num(Whole(n + 1))]
LEMMA Replaced == \A a, b, x : b = [a EXCEPT !.props = x] /\ {"class", "proto", "props"} \subseteq DOMAIN a => IsMap(b) /\ b.props = x /\ b.proto = a.proto /\ b.class = a.class /\ DOMAIN b = DOMAIN a BY DEF IsMap
LEMMA LongerIs ==
  ASSUME NEW o, NEW l, NEW n, NEW v, IsItems(o, l), n = Len(l), n + 1 < IntLimit, IsValue(v), ReadsBack(n)
  PROVE  LET k == KeyOf(n)
             p == PutProp(o, k, ItemDesc(v))
             q == Longer(o, n, v) IN
         /\ OrdinaryGetOwnProperty(o, k) = Absent /\ k # LengthKey /\ IsItems(q, Append(l, v)) /\ q.proto = o.proto /\ q.class = "array"
         /\ (\A x : x # k /\ x # LengthKey => OrdinaryGetOwnProperty(q, x) = OrdinaryGetOwnProperty(o, x))
         /\ OrdinaryGetOwnProperty(q, LengthKey) = LengthDesc(n + 1) /\ PutProp(q, LengthKey, LengthDesc(n + 1)) = q
  <1> DEFINE k == KeyOf(n)
             d == ItemDesc(v)
             c == PropBucket(k)
             p == PutProp(o, k, d)
             q == Longer(o, n, v)
             r == Append(l, v)
  <1>0. n \in Nat /\ n \in 0..(IntLimit - 1) /\ n + 1 \in Nat /\ n + 1 # 0 BY Lengths DEF IsItems, IntLimit
  <1>1. IsArrayIndex(k) /\ c \in Nat /\ c # NamedBucket BY <1>0, KeyIs
  <1>2. k # LengthKey BY <1>1, LengthName
  \* No element has this key yet, for their keys read as other numbers.
  <1>3. ASSUME NEW i \in 1..n PROVE KeyOf(i - 1) # k
    <2>1. i - 1 \in 0..(IntLimit - 1) /\ i - 1 # n BY <1>0 DEF IntLimit
    <2>2. StrToNum(KeyOf(i - 1).value) = Whole(i - 1) /\ StrToNum(k.value) = Whole(n) BY DEF IsItems, ReadsBack
    <2>3. Whole(i - 1).i = i - 1 /\ Whole(n).i = n BY <1>0, <2>1, WholeIs
    <2> QED BY <2>1, <2>2, <2>3
  <1>4. c \notin DOMAIN o.props \/ (c \in DOMAIN o.props /\ k \notin DOMAIN o.props[c]) BY <1>1, <1>3 DEF IsItems
  <1>5. OrdinaryGetOwnProperty(o, k) = Absent BY <1>4 DEF OrdinaryGetOwnProperty, HasProp
  <1> HIDE DEF k, d, c
  <1>6. /\ p.proto = o.proto /\ p.class = "array" /\ DOMAIN p = DOMAIN o /\ p = [x \in DOMAIN p |-> p[x]] /\ IsMap(p.props) /\ DOMAIN p.props = DOMAIN o.props \cup {c}
        /\ DOMAIN p.props[c] = (IF c \in DOMAIN o.props THEN DOMAIN o.props[c] ELSE {}) \cup {k} /\ p.props[c][k] = d
        /\ (\A x : x # k /\ c \in DOMAIN o.props /\ x \in DOMAIN o.props[c] => p.props[c][x] = o.props[c][x]) /\ (\A b \in DOMAIN o.props : b # c => p.props[b] = o.props[b])
    <2>1. PICK P : /\ P = (IF c \in DOMAIN o.props THEN [o.props EXCEPT ![c] = (k :> d) @@ @] ELSE (c :> (k :> d)) @@ o.props) OBVIOUS
    <2>2. p = [o EXCEPT !.props = P, !.keys = o.keys] BY <1>1, <1>4, <2>1 DEF PutProp, IsItems, c
    <2>3. /\ IsMap(P) /\ DOMAIN P = DOMAIN o.props \cup {c} /\ DOMAIN P[c] = (IF c \in DOMAIN o.props THEN DOMAIN o.props[c] ELSE {}) \cup {k} /\ P[c][k] = d
          /\ (\A x : x # k /\ c \in DOMAIN o.props /\ x \in DOMAIN o.props[c] => P[c][x] = o.props[c][x]) /\ (\A b \in DOMAIN o.props : b # c => P[b] = o.props[b])
      <3>0. IsMap(o.props) BY DEF IsItems
      <3>1. CASE c \in DOMAIN o.props
        <4>1. PICK e, x0 : x0 = o.props[c] /\ e = (k :> d) @@ x0 OBVIOUS
        <4>2. DOMAIN e = DOMAIN x0 \cup {k} /\ e[k] = d /\ \A x \in DOMAIN x0 : x # k => e[x] = x0[x]
          <5>1. DOMAIN (k :> d) = {k} /\ (k :> d)[k] = d BY DEF :>
          <5> QED BY <4>1, <5>1 DEF @@
        <4>3. P = [o.props EXCEPT ![c] = e] BY <2>1, <3>1, <4>1
        <4>4. DOMAIN P = DOMAIN o.props /\ P[c] = e /\ (\A b \in DOMAIN o.props : b # c => P[b] = o.props[b]) BY <3>1, <4>3
        <4>5. IsMap(P) BY <3>0, <4>3 DEF IsMap
        <4> QED BY <3>1, <4>1, <4>2, <4>4, <4>5
      <3>2. CASE c \notin DOMAIN o.props
        <4>1. PICK e : e = c :> (k :> d) OBVIOUS
        <4>2. DOMAIN e = {c} /\ e[c] = (k :> d) /\ DOMAIN (k :> d) = {k} /\ (k :> d)[k] = d BY <4>1 DEF :>
        <4>3. P = e @@ o.props BY <2>1, <3>2, <4>1
        <4>4. DOMAIN P = DOMAIN e \cup DOMAIN o.props /\ P[c] = e[c] /\ (\A b \in DOMAIN o.props : b # c => P[b] = o.props[b]) BY <4>2, <4>3 DEF @@
        <4>5. IsMap(P) BY <4>3 DEF IsMap, @@
        <4> QED BY <3>2, <4>2, <4>4, <4>5
      <3> QED BY <3>1, <3>2
    <2>4. p.props = P /\ p.proto = o.proto /\ p.class = "array" /\ DOMAIN p = DOMAIN o /\ p = [x \in DOMAIN p |-> p[x]] BY <2>2 DEF IsItems
    <2> QED BY <2>3, <2>4
  <1>7. p.props[NamedBucket] = o.props[NamedBucket] /\ IsMap(p.props[NamedBucket]) /\ LengthKey \in DOMAIN p.props[NamedBucket] /\ p.props[NamedBucket][LengthKey] = LengthDesc(n) BY <1>1, <1>6 DEF IsItems
  <1>8. [LengthDesc(n) EXCEPT !.value = Num(Whole(n + 1))] = LengthDesc(n + 1) BY DEF LengthDesc
  <1>9. /\ q.proto = o.proto /\ q.class = "array" /\ DOMAIN q = DOMAIN o /\ q = [x \in DOMAIN q |-> q[x]] /\ IsMap(q.props) /\ DOMAIN q.props = DOMAIN p.props /\ IsMap(q.props[NamedBucket])
        /\ DOMAIN q.props[NamedBucket] = DOMAIN o.props[NamedBucket] /\ q.props[NamedBucket][LengthKey] = LengthDesc(n + 1)
        /\ (\A x \in DOMAIN o.props[NamedBucket] : x # LengthKey => q.props[NamedBucket][x] = o.props[NamedBucket][x]) /\ (\A b \in DOMAIN p.props : b # NamedBucket => q.props[b] = p.props[b])
    <2>1. q = [p EXCEPT !.props[NamedBucket][LengthKey].value = Num(Whole(n + 1))] BY DEF Longer, k, d
    <2>2. "props" \in DOMAIN p /\ NamedBucket \in DOMAIN p.props BY <1>6 DEF IsItems
    <2> HIDE DEF p, q
    <2>3. PICK Q : Q = [p.props EXCEPT ![NamedBucket][LengthKey].value = Num(Whole(n + 1))] /\ q = [p EXCEPT !.props = Q] BY <2>1, <2>2
    <2>4. PICK N1 : N1 = [p.props[NamedBucket] EXCEPT ![LengthKey].value = Num(Whole(n + 1))] /\ Q = [p.props EXCEPT ![NamedBucket] = N1] BY <2>2, <2>3
    <2>5. N1[LengthKey] = LengthDesc(n + 1) /\ DOMAIN N1 = DOMAIN o.props[NamedBucket] /\ IsMap(N1) /\ \A x \in DOMAIN o.props[NamedBucket] : x # LengthKey => N1[x] = o.props[NamedBucket][x] BY <1>7, <1>8, <2>4 DEF IsMap
    <2>6. q.props = Q /\ q.proto = p.proto /\ q.class = p.class /\ DOMAIN q = DOMAIN p /\ q = [x \in DOMAIN q |-> q[x]]
      <3>1. q = [p EXCEPT !.props = Q] /\ {"class", "proto", "props"} \subseteq DOMAIN p BY <1>6, <2>2, <2>3 DEF IsItems
      <3>2. IsMap(p) BY <1>6 DEF IsMap
      <3>3. IsMap(q) BY <3>1, <3>2, Replaced
      <3> QED BY <3>1, <3>2, <3>3, Replaced DEF IsMap
    <2>7. IsMap(Q) /\ DOMAIN Q = DOMAIN p.props /\ Q[NamedBucket] = N1 /\ \A b \in DOMAIN p.props : b # NamedBucket => Q[b] = p.props[b] BY <2>2, <2>4 DEF IsMap
    <2> QED BY <1>6, <2>5, <2>6, <2>7
  <1> HIDE DEF p, q
  <1>10. ASSUME NEW x, x # k, x # LengthKey PROVE OrdinaryGetOwnProperty(q, x) = OrdinaryGetOwnProperty(o, x)
    <2> DEFINE b == PropBucket(x)
    <2>1. CASE b = NamedBucket BY <1>6, <1>9, <1>10, <2>1 DEF OrdinaryGetOwnProperty, HasProp, IsItems
    <2>2. CASE b # NamedBucket /\ b = c BY <1>6, <1>9, <1>10, <2>2 DEF OrdinaryGetOwnProperty, HasProp
    <2>3. CASE b # NamedBucket /\ b # c BY <1>6, <1>9, <1>10, <2>3 DEF OrdinaryGetOwnProperty, HasProp
    <2> QED BY <2>1, <2>2, <2>3
  <1>11. OrdinaryGetOwnProperty(q, k) = d BY <1>1, <1>6, <1>9 DEF OrdinaryGetOwnProperty, HasProp, c
  <1>19. "props" \in DOMAIN q /\ NamedBucket \in DOMAIN q.props /\ LengthKey \in DOMAIN q.props[NamedBucket] BY <1>6, <1>7, <1>9 DEF IsItems
  <1>12. OrdinaryGetOwnProperty(q, LengthKey) = LengthDesc(n + 1) BY <1>9, <1>19, LengthName DEF OrdinaryGetOwnProperty, HasProp
  <1>13. PutProp(q, LengthKey, LengthDesc(n + 1)) = q
    <2>1. PutProp(q, LengthKey, LengthDesc(n + 1)) = [q EXCEPT !.props[NamedBucket][LengthKey] = LengthDesc(n + 1)] BY <1>19, LengthName DEF PutProp
    <2> QED BY <1>9, <1>19, <2>1 DEF IsMap
  <1>14. IsSeq(r) /\ Len(r) = n + 1 /\ r[n + 1] = v /\ \A i \in 1..n : r[i] = l[i]
    <2>1. PICK S : l \in Seq(S) BY DEF IsItems, IsSeq
    <2>2. PICK T : T = S \cup {v} /\ l \in Seq(T) /\ v \in T
      <3>1. l \in [1..Len(l) -> S \cup {v}] BY <2>1
      <3> QED BY <1>0, <3>1
    <2> QED BY <1>0, <2>2 DEF IsSeq
  <1> HIDE DEF r
  <1>15. ASSUME NEW i \in 1..(n + 1) PROVE IsValue(r[i]) /\ OrdinaryGetOwnProperty(q, KeyOf(i - 1)) = ItemDesc(r[i]) /\ ReadsBack(i - 1)
    <2>1. CASE i = n + 1
      <3>1. i - 1 = n BY <1>0, <2>1
      <3> QED BY <1>11, <1>14, <2>1, <3>1 DEF k, d
    <2>2. CASE i # n + 1
      <3>1. i \in 1..n BY <1>0, <2>2
      <3>2. KeyOf(i - 1) # LengthKey
        <4>1. OrdinaryGetOwnProperty(o, KeyOf(i - 1)) = ItemDesc(l[i]) BY <3>1 DEF IsItems
        <4>2. OrdinaryGetOwnProperty(o, LengthKey) = LengthDesc(n) BY LengthName DEF IsItems, OrdinaryGetOwnProperty, HasProp
        <4>3. LengthDesc(n).configurable # ItemDesc(l[i]).configurable BY DEF LengthDesc, ItemDesc, True, False
        <4> QED BY <4>1, <4>2, <4>3
      <3> QED BY <1>3, <1>10, <1>14, <3>1, <3>2 DEF IsItems, k
    <2> QED BY <2>1, <2>2
  <1>16. ASSUME NEW b \in DOMAIN q.props, b # NamedBucket, NEW x \in DOMAIN q.props[b] PROVE PropBucket(x) = b /\ \E i \in 1..(n + 1) : x = KeyOf(i - 1)
    <2>1. CASE b = c /\ x = k
      <3>1. n + 1 \in 1..(n + 1) /\ (n + 1) - 1 = n BY <1>0
      <3> QED BY <2>1, <3>1 DEF c, k
    <2>2. CASE ~(b = c /\ x = k)
      <3>1. b \in DOMAIN o.props /\ x \in DOMAIN o.props[b] BY <1>6, <1>9, <1>16, <2>2
      <3>2. PropBucket(x) = b /\ \E i \in 1..n : x = KeyOf(i - 1) BY <1>16, <3>1 DEF IsItems
      <3>3. PICK i \in 1..n : x = KeyOf(i - 1) BY <3>2
      <3>4. i \in 1..(n + 1) BY <1>0
      <3> QED BY <3>2, <3>3, <3>4
    <2> QED BY <2>1, <2>2
  <1>17. \E m \in Nat : \A b \in DOMAIN q.props : b = NamedBucket \/ b \in 0..m
    <2>1. PICK m \in Nat : \A b \in DOMAIN o.props : b = NamedBucket \/ b \in 0..m BY DEF IsItems
    <2>2. m + c \in Nat /\ c \in 0..(m + c) /\ \A b \in 0..m : b \in 0..(m + c) BY <1>1
    <2> QED BY <1>6, <1>9, <2>1, <2>2
  <1>18. IsItems(q, r)
    <2>1. {"class", "proto", "props"} \subseteq DOMAIN q /\ NamedBucket \in DOMAIN q.props /\ LengthKey \in DOMAIN q.props[NamedBucket] BY <1>6, <1>9 DEF IsItems
    <2> QED BY <1>9, <1>14, <1>15, <1>16, <1>17, <2>1 DEF IsItems
  <1> QED BY <1>2, <1>5, <1>9, <1>10, <1>12, <1>13, <1>18 DEF k, d, p, q, r
\* None of v and its prototypes has k.
Misses(s, v, k) == \E n, p : n \in Nat /\ p[0] = v /\ Lacks(s, p[n], k) /\ O(s, p[n]).proto = Null /\ \A i \in 0..(n - 1) : Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1]
\* Then writing v[k] makes it on the object that is written to.
Makes(s, v, k, x, t) == Finishes_DefineOwnProperty(s, v, k, DataDesc(x, TRUE, TRUE, TRUE)) /\ DefineOwnProperty(s, v, k, DataDesc(x, TRUE, TRUE, TRUE)) = Ok(t, True)
Sets(s, v, k, x, to, t) == Finishes_SetV(s, v, k, x, to) /\ SetV(s, v, k, x, to) = Ok(t, True)
LEMMA MissesSet == ASSUME NEW s, NEW v, NEW to, NEW k, NEW x, NEW t, Misses(s, v, k), Lacks(s, to, k), Makes(s, to, k, x, t) PROVE Sets(s, v, k, x, to, t)
  <1> DEFINE d == DataDesc(Undefined, TRUE, TRUE, TRUE)
  <1>1. IsObject(to) /\ Stores(O(s, to)) /\ Own(s, to, k) = Absent BY DEF Lacks, IsPlainObject, IsIn, IsObject
  <1>2. IsDataDescriptor(d) /\ d # Absent /\ d.writable # False BY DEF DataDesc, IsDataDescriptor, Undefined, Absent, Bool, True, False
  <1> HIDE DEF d
  \* At the end of the chain.
  <1>3. ASSUME NEW w PROVE Finishes_OrdinarySetWithOwnDescriptor(s, w, k, x, to, d) /\ OrdinarySetWithOwnDescriptor(s, w, k, x, to, d) = Ok(t, True)
    <2>1. Inner_Finishes_GetOwnProperty(s, to, k) /\ Inner_GetOwnProperty(s, to, k) = Ok(s, Absent) BY <1>1, OwnGot DEF Own
    <2>2. Finishes_CreateDataProperty(s, to, k, x) /\ CreateDataProperty(s, to, k, x) = Ok(t, True) BY CreateDataProperty_Finishes, CreateDataProperty_Is DEF Makes, Inner_DefineOwnProperty, Inner_Finishes_DefineOwnProperty
    <2>3. Finishes_OrdinarySetWithOwnDescriptor(s, w, k, x, to, d) BY <1>1, <1>2, <2>1, <2>2, OkIs, OrdinarySetWithOwnDescriptor_Finishes DEF Inner_Finishes_CreateDataProperty
    <2> QED BY <1>1, <1>2, <2>1, <2>2, <2>3, OkIs, OrdinarySetWithOwnDescriptor_Is DEF Inner_CreateDataProperty
  <1>4. ASSUME NEW w, Lacks(s, w, k), O(s, w).proto = Null \/ (O(s, w).proto # Null /\ Sets(s, O(s, w).proto, k, x, to, t)) PROVE Sets(s, w, k, x, to, t)
    <2>1. Stores(O(s, w)) /\ Own(s, w, k) = Absent BY <1>4 DEF Lacks, IsPlainObject
    <2>2. Inner_Finishes_GetOwnProperty(s, w, k) /\ Inner_GetOwnProperty(s, w, k) = Ok(s, Absent) /\ Inner_Finishes_GetPrototypeOf(s, w) /\ Inner_GetPrototypeOf(s, w) = Ok(s, O(s, w).proto) BY <2>1, OwnGot, ProtoGot DEF Own
    <2>3. Finishes_OrdinarySetWithOwnDescriptor(s, w, k, x, to, Absent) /\ OrdinarySetWithOwnDescriptor(s, w, k, x, to, Absent) = Ok(t, True)
      <3>1. Finishes_OrdinarySetWithOwnDescriptor(s, w, k, x, to, Absent) BY <1>3, <1>4, <2>2, OkIs, OrdinarySetWithOwnDescriptor_Finishes DEF d, Sets, Inner_Finishes_SetV, Inner_Finishes_OrdinarySetWithOwnDescriptor
      <3> QED BY <1>3, <1>4, <2>2, <3>1, OkIs, OrdinarySetWithOwnDescriptor_Is DEF d, Sets, Inner_SetV, Inner_OrdinarySetWithOwnDescriptor
    <2>4. Finishes_OrdinarySet(s, w, k, x, to) /\ OrdinarySet(s, w, k, x, to) = Ok(t, True) BY <2>2, <2>3, OkIs, OrdinarySet_Finishes, OrdinarySet_Is DEF Inner_OrdinarySetWithOwnDescriptor, Inner_Finishes_OrdinarySetWithOwnDescriptor
    <2> QED BY <2>1, <2>4, SetV_Finishes, SetV_Is DEF Sets, Stores, Inner_OrdinarySet, Inner_Finishes_OrdinarySet
  <1>5. PICK n, p : n \in Nat /\ p[0] = v /\ Lacks(s, p[n], k) /\ O(s, p[n]).proto = Null /\ \A i \in 0..(n - 1) : Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1] BY DEF Misses
  <1> DEFINE Good == {j \in Nat : j <= n => Sets(s, p[n - j], k, x, to, t)}
  <1>6. 0 \in Good
    <2>1. n - 0 = n BY <1>5
    <2> QED BY <1>4, <1>5, <2>1
  <1>7. ASSUME NEW j \in Good PROVE j + 1 \in Good
    <2> SUFFICES ASSUME j + 1 <= n PROVE Sets(s, p[n - (j + 1)], k, x, to, t) OBVIOUS
    <2>1. PICK i : i = n - (j + 1) /\ i \in 0..(n - 1) /\ i + 1 = n - j /\ j <= n BY <1>5
    <2>2. Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1] /\ Sets(s, p[i + 1], k, x, to, t) BY <1>5, <2>1
    <2>3. p[i + 1] # Null
      <3>1. IsIn(s, p[i + 1])
        <4>1. CASE i + 1 = n BY <1>5, <4>1 DEF Lacks, IsPlainObject
        <4>2. CASE i + 1 # n
          <5>1. i + 1 \in 0..(n - 1) BY <1>5, <2>1, <4>2
          <5> QED BY <1>5, <5>1 DEF Lacks, IsPlainObject
        <4> QED BY <4>1, <4>2
      <3> QED BY <3>1 DEF IsIn, Null
    <2> QED BY <1>4, <2>1, <2>2, <2>3
  <1>8. Good = Nat BY <1>6, <1>7, NatInduction
  <1>9. n \in Good /\ n - n = 0 BY <1>5, <1>8
  <1> QED BY <1>5, <1>9
LEMMA TwoTo8 == 2 ^ 8 = 256
  <1>1. 2 ^ 0 = 1 /\ 2 ^ (0 + 1) = 2 * 2 ^ 0 /\ 2 ^ (1 + 1) = 2 * 2 ^ 1 /\ 2 ^ (2 + 1) = 2 * 2 ^ 2 /\ 2 ^ (3 + 1) = 2 * 2 ^ 3 BY Powers
  <1>2. 2 ^ (4 + 1) = 2 * 2 ^ 4 /\ 2 ^ (5 + 1) = 2 * 2 ^ 5 /\ 2 ^ (6 + 1) = 2 * 2 ^ 6 /\ 2 ^ (7 + 1) = 2 * 2 ^ 7 BY Powers
  <1>3. 0 + 1 = 1 /\ 1 + 1 = 2 /\ 2 + 1 = 3 /\ 3 + 1 = 4 /\ 4 + 1 = 5 /\ 5 + 1 = 6 /\ 6 + 1 = 7 /\ 7 + 1 = 8 OBVIOUS
  <1>4. 2 ^ 1 = 2 /\ 2 ^ 2 = 4 /\ 2 ^ 3 = 8 /\ 2 ^ 4 = 16 BY <1>1, <1>3
  <1> QED BY <1>2, <1>3, <1>4
\* Numbers below a have at most m bits.
BitsBelow(m, a) == \A n \in 0..(a - 1) : Finishes_BNIntBitLength(n) /\ BNIntBitLength(n) \in 0..m
LEMMA BitsMore == ASSUME NEW m \in Nat, NEW a \in Nat, a >= 1, BitsBelow(m, a) PROVE BitsBelow(m + 1, 2 * a)
  <1>1. ASSUME NEW n \in 0..(2 * a - 1) PROVE Finishes_BNIntBitLength(n) /\ BNIntBitLength(n) \in 0..(m + 1)
    <2>1. CASE n = 0 BY <2>1, BNIntBitLength_Finishes, BNIntBitLength_Is
    <2>2. CASE n # 0
      <3>1. PICK q : q = n \div 2 /\ q \in 0..(a - 1) BY <2>2
      <3>2. Finishes_BNIntBitLength(q) /\ BNIntBitLength(q) \in 0..m BY <3>1 DEF BitsBelow
      <3>3. Finishes_BNIntBitLength(n) BY <2>2, <3>1, <3>2, BNIntBitLength_Finishes DEF Inner_Finishes_BNIntBitLength
      <3>4. BNIntBitLength(n) = 1 + BNIntBitLength(q) BY <2>2, <3>1, <3>3, BNIntBitLength_Is DEF Inner_BNIntBitLength
      <3> QED BY <3>2, <3>3, <3>4
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>1 DEF BitsBelow
LEMMA LimbBits == BitsBelow(15, BNBase)
  <1>0. BitsBelow(0, 1)
    <2>1. \A n \in 0..(1 - 1) : n = 0 OBVIOUS
    <2> QED BY <2>1, BNIntBitLength_Finishes, BNIntBitLength_Is DEF BitsBelow
  <1>1. BitsBelow(1, 2) BY <1>0, BitsMore
  <1>2. BitsBelow(2, 4) BY <1>1, BitsMore
  <1>3. BitsBelow(3, 8) BY <1>2, BitsMore
  <1>4. BitsBelow(4, 16) BY <1>3, BitsMore
  <1>5. BitsBelow(5, 32) BY <1>4, BitsMore
  <1>6. BitsBelow(6, 64) BY <1>5, BitsMore
  <1>7. BitsBelow(7, 128) BY <1>6, BitsMore
  <1>8. BitsBelow(8, 256) BY <1>7, BitsMore
  <1>9. BitsBelow(9, 512) BY <1>8, BitsMore
  <1>10. BitsBelow(10, 1024) BY <1>9, BitsMore
  <1>11. BitsBelow(11, 2048) BY <1>10, BitsMore
  <1>12. BitsBelow(12, 4096) BY <1>11, BitsMore
  <1>13. BitsBelow(13, 8192) BY <1>12, BitsMore
  <1>14. BitsBelow(14, 16384) BY <1>13, BitsMore
  <1>15. BitsBelow(15, 32768) BY <1>14, BitsMore
  <1> QED BY <1>15 DEF BNBase
\* 2 ^ 53 - 1 in limbs of 15 bits.
LEMMA MostLimbs == BNSub(BNPow2(53), <<1>>) = <<32767, 32767, 32767, 255>>
  <1> DEFINE a == <<0, 0, 0, 256>>
             b == <<1>>
             c == <<32767, 32767, 32767, 255>>
  <1>1. BNPow2(53) = a
    <2>1. 53 \div 15 = 3 /\ 53 % 15 = 8 OBVIOUS
    <2>2. [i \in 1..3 |-> 0] = <<0, 0, 0>> OBVIOUS
    <2> QED BY <2>1, <2>2, TwoTo8 DEF BNPow2, BNZeroLimbs
  <1>2. Finishes_BNSubFrom(a, b, 5, 1) /\ BNSubFrom(a, b, 5, 1) = <<>> BY BNSubFrom_Finishes, BNSubFrom_Is
  <1>3. Finishes_BNSubFrom(a, b, 4, 1) /\ BNSubFrom(a, b, 4, 1) = <<255>>
    <2>1. a[4] - BNLimb(b, 4) - 1 = 255 /\ Len(a) = 4 /\ 4 + 1 = 5 BY DEF BNLimb
    <2>2. Finishes_BNSubFrom(a, b, 5, 0) /\ BNSubFrom(a, b, 5, 0) = <<>> BY BNSubFrom_Finishes, BNSubFrom_Is
    <2>3. Finishes_BNSubFrom(a, b, 4, 1) BY <2>1, <2>2, BNSubFrom_Finishes DEF Inner_Finishes_BNSubFrom
    <2> QED BY <2>1, <2>2, <2>3, BNSubFrom_Is DEF Inner_BNSubFrom
  <1>4. Finishes_BNSubFrom(a, b, 3, 1) /\ BNSubFrom(a, b, 3, 1) = <<32767, 255>>
    <2>1. a[3] - BNLimb(b, 3) - 1 = -1 /\ Len(a) = 4 /\ 3 + 1 = 4 /\ -1 + BNBase = 32767 BY DEF BNLimb, BNBase
    <2>2. Finishes_BNSubFrom(a, b, 3, 1) BY <1>3, <2>1, BNSubFrom_Finishes DEF Inner_Finishes_BNSubFrom
    <2> QED BY <1>3, <2>1, <2>2, BNSubFrom_Is DEF Inner_BNSubFrom
  <1>5. Finishes_BNSubFrom(a, b, 2, 1) /\ BNSubFrom(a, b, 2, 1) = <<32767, 32767, 255>>
    <2>1. a[2] - BNLimb(b, 2) - 1 = -1 /\ Len(a) = 4 /\ 2 + 1 = 3 /\ -1 + BNBase = 32767 BY DEF BNLimb, BNBase
    <2>2. Finishes_BNSubFrom(a, b, 2, 1) BY <1>4, <2>1, BNSubFrom_Finishes DEF Inner_Finishes_BNSubFrom
    <2> QED BY <1>4, <2>1, <2>2, BNSubFrom_Is DEF Inner_BNSubFrom
  <1>6. Finishes_BNSubFrom(a, b, 1, 0) /\ BNSubFrom(a, b, 1, 0) = c
    <2>1. a[1] - BNLimb(b, 1) - 0 = -1 /\ Len(a) = 4 /\ 1 + 1 = 2 /\ -1 + BNBase = 32767 BY DEF BNLimb, BNBase
    <2>2. Finishes_BNSubFrom(a, b, 1, 0) BY <1>5, <2>1, BNSubFrom_Finishes DEF Inner_Finishes_BNSubFrom
    <2> QED BY <1>5, <2>1, <2>2, BNSubFrom_Is DEF Inner_BNSubFrom
  <1>7. BNTopIndex(c, 4) = 4
    <2>1. c[4] # 0 OBVIOUS
    <2>2. Finishes_BNTopIndex(c, 4) BY <2>1, BNTopIndex_Finishes
    <2> QED BY <2>1, <2>2, BNTopIndex_Is
  <1>8. SubSeq(c, 1, 4) = c /\ Len(c) = 4 /\ b # <<>> OBVIOUS
  <1> QED BY <1>1, <1>6, <1>7, <1>8 DEF BNSub, BNNorm
LEMMA MostIsMore == \A n \in 1..134217728 : NumLess(MaxSafeInteger, Whole(n)) = FALSE
  <1> SUFFICES ASSUME NEW n \in 1..134217728 PROVE NumLess(MaxSafeInteger, Whole(n)) = FALSE OBVIOUS
  <1> DEFINE x == MaxSafeInteger
             y == Whole(n)
  <1>1. y = [k |-> "int", neg |-> FALSE, i |-> n, m |-> <<>>, e |-> 0]
    <2>1. n \in 0..(IntLimit - 1) BY DEF IntLimit
    <2> QED BY <2>1, WholeIs
  <1>2. x = [k |-> "fin", neg |-> FALSE, i |-> 0, m |-> <<32767, 32767, 32767, 255>>, e |-> 0] BY MostLimbs DEF MaxSafeInteger, MkNum
  <1>3. BNBitLength(NumMag(y)) \in 0..30
    <2>1. NumMag(y) = BNFromInt(n) BY <1>1 DEF NumMag, NumIntAbs
    <2>2. CASE n < BNBase
      <3>1. BNFromInt(n) = <<n>> /\ n \in 0..(BNBase - 1) /\ Len(<<n>>) = 1 /\ <<n>>[1] = n BY <2>2 DEF BNFromInt, BNBase
      <3>2. BNIntBitLength(n) \in 0..15 BY <3>1, LimbBits DEF BitsBelow
      <3> QED BY <2>1, <3>1, <3>2 DEF BNBitLength
    <2>3. CASE ~(n < BNBase)
      <3>1. PICK q, l : q = n \div BNBase /\ l = BNFromInt(n) /\ l = <<n % BNBase, q>> /\ q \in 0..(BNBase - 1) BY <2>3 DEF BNFromInt, BNBase
      <3>2. l # <<>> /\ Len(l) = 2 /\ l[2] = q BY <3>1
      <3>3. BNIntBitLength(q) \in 0..15 BY <3>1, LimbBits DEF BitsBelow
      <3> QED BY <2>1, <3>1, <3>2, <3>3 DEF BNBitLength
    <2> QED BY <2>2, <2>3
  <1>4. BNBitLength(NumMag(x)) \in Nat /\ BNBitLength(NumMag(x)) >= 45
    <2>1. BNIntBitLength(255) \in 0..15
      <3>1. 255 \in 0..(BNBase - 1) BY DEF BNBase
      <3> QED BY <3>1, LimbBits DEF BitsBelow
    <2>2. PICK l : l = NumMag(x) /\ l # <<>> /\ Len(l) = 4 /\ l[4] = 255 BY <1>2 DEF NumMag
    <2> QED BY <2>1, <2>2 DEF BNBitLength
  <1>5. x.k = "fin" /\ x.neg = FALSE /\ NumExponent(x) = 0 /\ ~NumIsZero(x) /\ y.k = "int" /\ y.neg = FALSE /\ y.i = n /\ NumExponent(y) = 0 /\ ~NumIsZero(y) BY <1>1, <1>2 DEF NumExponent, NumIsZero
  <1> HIDE DEF x, y
  <1>6. CompareMagnitude(x, y) = 1 BY <1>3, <1>4, <1>5 DEF CompareMagnitude
  <1>7. NumCompare(x, y) = 1 BY <1>5, <1>6 DEF NumCompare
  <1> QED BY <1>5, <1>7 DEF NumLess, NumLessThan, NumIsNaN, x, y
\* The array can take one more element: it can be extended, no prototype has this key, and there is space.
HasRoom(s, a, l) == Misses(s, a, KeyOf(Len(l))) /\ O(s, a).ext = TRUE /\ Len(l) < 134217727 /\ ReadsBack(Len(l))
Pushed(s, a, n, v) == SetO(s, a, Longer(O(s, a), n, v))
LEMMA ElementMakes == ASSUME NEW s, NEW a, NEW l, NEW n, NEW v, IsState(s), IsList(s, a, l), n = Len(l), HasRoom(s, a, l), IsValue(v) PROVE Makes(s, a, KeyOf(n), v, Pushed(s, a, n, v))
  <1> DEFINE o == O(s, a)
             k == KeyOf(n)
             d == DataDesc(v, TRUE, TRUE, TRUE)
             p == PutProp(o, k, ItemDesc(v))
             t == SetO(s, a, p)
  <1>1. IsItems(o, l) /\ IsIn(s, a) /\ o.class = "array" /\ o.ext = TRUE BY DEF IsList, IsItems, HasRoom
  <1>2. n \in Nat /\ n < 134217727 /\ n \in 0..(IntLimit - 1) /\ n + 1 < IntLimit /\ 134217728 \in 0..(IntLimit - 1) /\ 1 \in 0..(IntLimit - 1) BY Lengths DEF HasRoom, IsList, IsItems, IntLimit
  <1>3. OrdinaryGetOwnProperty(o, k) = Absent /\ k # LengthKey /\ OrdinaryGetOwnProperty(o, LengthKey) = LengthDesc(n)
    <2>1. OrdinaryGetOwnProperty(o, k) = Absent /\ k # LengthKey /\ Longer(o, n, v).class = "array" BY <1>1, <1>2, LongerIs DEF HasRoom
    <2>2. OrdinaryGetOwnProperty(o, LengthKey) = LengthDesc(n) BY <1>1, LengthName DEF IsItems, OrdinaryGetOwnProperty, HasProp
    <2> QED BY <2>1, <2>2
  <1>4. IsArrayIndex(k) /\ StrToNum(k.value) = Whole(n) BY <1>2, KeyIs DEF HasRoom, ReadsBack
  <1>5. LengthDesc(n).value.value = Whole(n) /\ LengthDesc(n).writable # False BY DEF LengthDesc, Num, True, False
  <1>6. NumLess(Whole(n), Whole(n)) = FALSE /\ NumLess(ElementsMost, Whole(n)) = FALSE /\ NumLess(Whole(n), ElementsMost) = TRUE
    <2>1. ElementsMost = Whole(134217728) BY DEF ElementsMost, Whole
    <2>2. NumLess(Whole(n), Whole(n)) = (n < n) /\ NumLess(Whole(134217728), Whole(n)) = (134217728 < n) /\ NumLess(Whole(n), Whole(134217728)) = (n < 134217728) BY <1>2, WholeIs
    <2> QED BY <1>2, <2>1, <2>2
  <1>7. NumAdd(Whole(n), NumFromInt(1)) = Whole(n + 1) BY <1>2, WholeIs DEF NumAdd, Whole
  <1>8. OrdinaryDefineOwnProperty(s, a, k, d) = Ok(t, True)
    <2>1. d = ItemDesc(v) /\ d.value = v /\ d.writable = True /\ d.enumerable = True /\ d.configurable = True /\ d.get = Absent /\ d.set = Absent /\ v # Absent BY Differ DEF DataDesc, ItemDesc, Bool
    <2>2. ValidateAndApply(o, k, o.ext, d, Absent) = [ok |-> TRUE, o |-> p] BY <1>1, <2>1 DEF ValidateAndApply, IsAccessorDescriptor, Truthy, DataDesc, ItemDesc, Bool
    <2> QED BY <1>3, <2>2 DEF OrdinaryDefineOwnProperty, Bool
  <1>9. O(t, a) = p /\ \A q : SetO(t, a, q) = SetO(s, a, q) BY <1>1, SetTwice
  <1>10. True # False BY DEF True, False
  <1> HIDE DEF d, t, p, k
  <1>11. Finishes_ArrayDefineOwnProperty(s, a, k, d) BY <1>3, <1>4, ArrayDefineOwnProperty_Finishes DEF LengthKey
  <1>12. ArrayDefineOwnProperty(s, a, k, d) = Ok(Pushed(s, a, n, v), True)
    <2>1. Pushed(s, a, n, v) = SetO(t, a, [p EXCEPT !.props[NamedBucket][LengthKey].value = Num(Whole(n + 1))]) BY <1>9 DEF Pushed, Longer, p, k
    <2> QED BY <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <2>1, OkIs, ArrayDefineOwnProperty_Is DEF LengthKey
  <1>13. Finishes_DefineOwnProperty(s, a, k, d) BY <1>1, <1>11, DefineOwnProperty_Finishes DEF Inner_Finishes_ArrayDefineOwnProperty
  <1>14. DefineOwnProperty(s, a, k, d) = Ok(Pushed(s, a, n, v), True) BY <1>1, <1>12, <1>13, DefineOwnProperty_Is DEF Inner_ArrayDefineOwnProperty
  <1> QED BY <1>13, <1>14 DEF Makes, k, d
LEMMA PushRuns == ASSUME NEW s, NEW a, NEW l, NEW n, NEW v, IsState(s), IsList(s, a, l), n = Len(l), HasRoom(s, a, l), IsValue(v)
                  PROVE  LET r == Ok(Pushed(s, a, n, v), Num(Whole(n + 1))) IN Finishes_ArrayMethod(s, a, Whole(n), "push", <<v>>) /\ ArrayMethod(s, a, Whole(n), "push", <<v>>) = r
  <1> DEFINE k == KeyOf(n)
             q == Longer(O(s, a), n, v)
             t == Pushed(s, a, n, v)
             x == Num(Whole(n + 1))
  <1>1. IsItems(O(s, a), l) /\ IsIn(s, a) BY DEF IsList
  <1>2. n \in Nat /\ n < 134217727 /\ n + 1 <= 134217728 /\ n \in 0..(IntLimit - 1) /\ n + 1 \in 0..(IntLimit - 1) /\ n + 1 < IntLimit /\ 1 \in 0..(IntLimit - 1) BY Lengths DEF HasRoom, IsList, IsItems, IntLimit
  <1>3. OrdinaryGetOwnProperty(O(s, a), k) = Absent /\ OrdinaryGetOwnProperty(q, LengthKey) = LengthDesc(n + 1) /\ PutProp(q, LengthKey, LengthDesc(n + 1)) = q /\ q.class = "array" BY <1>1, <1>2, LongerIs DEF HasRoom
  <1>4. Lacks(s, a, k) /\ Misses(s, a, k) BY <1>1, <1>3 DEF Lacks, IsPlainObject, Stores, Own, IsItems, HasRoom
  <1>5. Finishes_Set(s, a, k, v, TRUE) /\ Set(s, a, k, v, TRUE) = Ok(t, Undefined)
    <2>1. Sets(s, a, k, v, a, t) BY <1>4, ElementMakes, MissesSet
    <2>2. True # False BY DEF True, False
    <2> QED BY <2>1, <2>2, OkIs, Set_Finishes, Set_Is DEF Sets, Inner_SetV, Inner_Finishes_SetV
  <1>6. Index(Whole(n)) = k /\ Len(<<v>>) = 1 /\ <<v>>[1] = v /\ ~(1 > 1) /\ 1 + 1 > 1 BY DEF KeyOf
  <1>7. IsState(t) /\ IsIn(t, a) /\ O(t, a) = q /\ SetO(t, a, q) = t BY <1>1, SetTwice DEF Pushed
  <1> HIDE DEF t, q, k
  <1>8. Finishes_SetElements(s, a, <<v>>, Whole(n)) /\ SetElements(s, a, <<v>>, Whole(n)) = Ok(t, a)
    <2>1. \A w, i : Finishes_SetValuesFrom(w, a, <<v>>, 2, i) /\ SetValuesFrom(w, a, <<v>>, 2, i) = Ok(w, a) BY <1>6, SetValuesFrom_Finishes, SetValuesFrom_Is
    <2>2. Finishes_SetValuesFrom(s, a, <<v>>, 1, Whole(n)) BY <1>5, <1>6, <2>1, OkIs, SetValuesFrom_Finishes DEF Inner_Finishes_Set, Inner_Finishes_SetValuesFrom
    <2>3. SetValuesFrom(s, a, <<v>>, 1, Whole(n)) = Ok(t, a) BY <1>5, <1>6, <2>1, <2>2, OkIs, SetValuesFrom_Is DEF Inner_Set, Inner_SetValuesFrom
    <2> QED BY <2>2, <2>3, SetElements_Finishes, SetElements_Is DEF Inner_SetValuesFrom, Inner_Finishes_SetValuesFrom
  <1>9. Finishes_SetLength(t, a, Whole(n + 1), x) /\ SetLength(t, a, Whole(n + 1), x) = Ok(t, x)
    <2>1. CanBeLength(t, a, q, n + 1, n + 1) BY <1>2, <1>3, <1>7 DEF CanBeLength
    <2> QED BY <1>3, <1>7, <2>1, LengthSet
  <1>10. NumAdd(Whole(n), NumFromInt(Len(<<v>>))) = Whole(n + 1) BY <1>2, <1>6, WholeIs DEF NumAdd, Whole
  <1>11. NumLess(MaxSafeInteger, Whole(n + 1)) = FALSE
    <2>1. n + 1 \in 1..134217728 BY <1>2
    <2> QED BY <2>1, MostIsMore
  <1> HIDE DEF x
  <1>12. Finishes_ArrayMethod(s, a, Whole(n), "push", <<v>>) BY <1>8, <1>9, <1>10, <1>11, OkIs, ArrayMethod_Finishes DEF x, Inner_SetElements, Inner_Finishes_SetElements, Inner_Finishes_SetLength
  <1>13. ArrayMethod(s, a, Whole(n), "push", <<v>>) = Ok(t, x) BY <1>8, <1>9, <1>10, <1>11, <1>12, OkIs, ArrayMethod_Is DEF x, Inner_SetElements, Inner_SetLength
  <1> QED BY <1>12, <1>13 DEF t, x
\* a.push(v) puts v at the end, and gives the new length.
THEOREM PushCalls == ASSUME NEW s, NEW push, NEW a, NEW l, NEW n, NEW v, IsState(s), IsBuiltin(s, push, <<"Array", "push">>), IsList(s, a, l), n = Len(l), HasRoom(s, a, l), IsValue(v)
                     PROVE  Calls(s, push, a, <<v>>, Ok(Pushed(s, a, n, v), Num(Whole(n + 1))))
  <1> DEFINE q == PushCaller(s, push, <<v>>)
             c == [f |-> push, args |-> <<v>>, next |-> s.callers]
             id == <<"Array", "push">>
             x == Num(Whole(n + 1))
             u == Pushed(q, a, n, v)
             o == Longer(O(s, a), n, v)
  <1>1. q = WithCallers(s, c) BY DEF PushCaller, WithCallers
  <1>2. IsState(q) /\ q.objs = s.objs /\ q.realmId = s.realmId /\ WithCallers(q, s.callers) = s BY <1>1, CallersSame
  <1> HIDE DEF q
  <1>3. IsList(q, a, l) /\ O(q, a) = O(s, a) /\ IsIn(s, a) /\ IsIn(q, a) BY <1>2 DEF IsList, IsIn, O
  <1>4. HasRoom(q, a, l)
    <2>1. \A w : O(q, w) = O(s, w) BY <1>2 DEF O
    <2>2. \A w, k : Lacks(s, w, k) => Lacks(q, w, k) BY <1>2, <2>1 DEF Lacks, IsPlainObject, IsIn, Own
    <2>3. Misses(q, a, KeyOf(Len(l))) BY <2>1, <2>2 DEF HasRoom, Misses
    <2> QED BY <2>1, <2>3 DEF HasRoom
  <1>5. Finishes_ArrayMethod(q, a, Whole(n), "push", <<v>>) /\ ArrayMethod(q, a, Whole(n), "push", <<v>>) = Ok(u, x) BY <1>2, <1>3, <1>4, PushRuns
  <1>6. Finishes_LengthOfArrayLike(q, a) /\ LengthOfArrayLike(q, a) = Ok(q, Num(Whole(n))) BY <1>2, <1>3, LengthRead
  <1>7. ToObject(q, a) = Ok(q, a) /\ Num(Whole(n)).value = Whole(n) BY <1>3 DEF IsIn, ToObject, Num
  <1>8. IsState(u) /\ u.realmId = s.realmId /\ WithCallers(u, s.callers) = Pushed(s, a, n, v)
    <2>1. u = SetO(q, a, o) /\ Pushed(s, a, n, v) = SetO(s, a, o) BY <1>3 DEF Pushed
    <2> HIDE DEF o
    <2>2. IsState(u) /\ u = [q EXCEPT !.objs = u.objs] BY <1>2, <1>3, <2>1, SetsObject
    <2>3. u.objs = SetO(s, a, o).objs /\ SetO(s, a, o) = [s EXCEPT !.objs = SetO(s, a, o).objs]
      <3>1. SetO(q, a, o) = [q EXCEPT !.objs = HeapSet(s.objs, a.id, o)] /\ SetO(s, a, o) = [s EXCEPT !.objs = HeapSet(s.objs, a.id, o)] BY <1>2 DEF SetO
      <3> QED BY <1>2, <2>1, <3>1 DEF IsState
    <2>4. u.realmId = q.realmId BY <1>2, <2>2 DEF IsState
    <2>5. WithCallers(u, s.callers) = [s EXCEPT !.objs = u.objs] BY <1>1, <2>2 DEF WithCallers, IsState
    <2> QED BY <1>2, <2>1, <2>2, <2>3, <2>4, <2>5
  <1> HIDE DEF u, x
  <1>9. Finishes_ArrayBuiltin(q, push, "push", a, <<v>>, Undefined) BY <1>5, <1>6, <1>7, OkIs, ArrayBuiltin_Finishes DEF Inner_LengthOfArrayLike, Inner_Finishes_LengthOfArrayLike, Inner_Finishes_ArrayMethod
  <1>10. ArrayBuiltin(q, push, "push", a, <<v>>, Undefined) = Ok(u, x) BY <1>5, <1>6, <1>7, <1>9, OkIs, ArrayBuiltin_Is DEF Inner_LengthOfArrayLike, Inner_ArrayMethod
  <1>11. id[1] = "Array" /\ id[2] = "push" OBVIOUS
  <1>12. Finishes_CallBuiltin(q, push, id, a, <<v>>, Undefined) BY <1>9, <1>11, CallBuiltin_Finishes DEF Inner_Finishes_ArrayBuiltin
  <1>13. CallBuiltin(q, push, id, a, <<v>>, Undefined) = Ok(u, x) BY <1>10, <1>11, <1>12, CallBuiltin_Is DEF Inner_ArrayBuiltin
  <1> QED BY <1>8, <1>12, <1>13, BuiltinCalls DEF q, x
\* That changes this array and nothing else.
THEOREM PushedLater == ASSUME NEW s, NEW a, NEW l, NEW n, NEW v, IsState(s), IsList(s, a, l), n = Len(l), HasRoom(s, a, l), IsValue(v)
                       PROVE  LET t == Pushed(s, a, n, v) IN
                              /\ IsState(t) /\ Later({}, s, t) /\ t.envsHeld = s.envsHeld /\ (\A w : IsIn(s, w) /\ w.id # a.id => O(t, w) = O(s, w)) /\ t.objs.size = s.objs.size
                              /\ IsList(t, a, Append(l, v)) /\ \A k : k # KeyOf(n) /\ k # LengthKey => SameFor(s, t, k)
  <1> DEFINE o == O(s, a)
             q == Longer(o, n, v)
             k == KeyOf(n)
  <1>1. PICK t : t = Pushed(s, a, n, v) /\ t = SetO(s, a, q) BY DEF Pushed
  <1>2. n + 1 < IntLimit BY Lengths DEF HasRoom, IsList, IsItems, IntLimit
  <1>3. /\ IsItems(q, Append(l, v)) /\ q.proto = o.proto /\ q.class = "array" /\ OrdinaryGetOwnProperty(o, k) = Absent
        /\ \A x : x # k /\ x # LengthKey => OrdinaryGetOwnProperty(q, x) = OrdinaryGetOwnProperty(o, x) BY <1>2, LongerIs DEF IsList, HasRoom
  <1>4. IsIn(s, a) /\ o.class = "array" /\ OrdinaryGetOwnProperty(o, LengthKey) = LengthDesc(n) BY LengthName DEF IsList, IsItems, OrdinaryGetOwnProperty, HasProp
  <1> HIDE DEF q, k
  <1>5. IsState(t) /\ t.objs.size = s.objs.size /\ t = [s EXCEPT !.objs = t.objs] /\ \A w : IsIn(s, w) => O(t, w) = IF w.id = a.id THEN q ELSE O(s, w) BY <1>1, <1>4, SetsObject
  <1>6. s.objs.size \in Nat /\ \A w : IsIn(s, w) <=> IsIn(t, w) BY <1>5, Sizes DEF IsIn
  <1>7. ASSUME NEW x, x # k, x # LengthKey PROVE SameFor(s, t, x)
    <2>1. ASSUME NEW w, IsIn(s, w) PROVE O(t, w).class = O(s, w).class /\ O(t, w).proto = O(s, w).proto /\ Own(t, w, x) = Own(s, w, x)
      <3>1. CASE w.id = a.id
        <4>1. O(s, w) = o /\ O(t, w) = q BY <1>5, <2>1, <3>1 DEF O
        <4> QED BY <1>3, <1>4, <1>7, <4>1 DEF Own
      <3>2. CASE w.id # a.id BY <1>5, <2>1, <3>2 DEF Own
      <3> QED BY <3>1, <3>2
    <2> QED BY <1>5, <1>6, <2>1 DEF SameFor
  <1>8. ASSUME NEW g, NEW x, NEW y, IsFixed(s, g, x, y) PROVE IsFixed(t, g, x, y)
    <2>1. IsIn(s, g) /\ Own(s, g, x).writable = False /\ Own(s, g, x) # Absent BY <1>8 DEF IsFixed, HasOwn, IsPlainObject
    <2>2. CASE g.id # a.id
      <3>1. O(t, g) = O(s, g) BY <1>5, <2>1, <2>2
      <3> QED BY <1>6, <1>8, <3>1 DEF IsFixed, HasOwn, IsPlainObject, Own
    <2>3. CASE g.id = a.id
      <3>1. O(s, g) = o BY <2>1, <2>3 DEF O
      <3>2. LengthDesc(n).writable = True /\ True # False BY DEF LengthDesc, True, False
      <3>3. x # k /\ x # LengthKey BY <1>3, <1>4, <2>1, <3>1, <3>2 DEF Own
      <3> QED BY <1>6, <1>7, <1>8, <2>1, <3>3 DEF SameFor, IsFixed, HasOwn, IsPlainObject, Stores
    <2> QED BY <2>2, <2>3
  <1>9. \A w : IsIn(s, w) /\ O(s, w).class \in {"function", "builtin"} => O(t, w) = O(s, w)
    <2>1. \A w : IsIn(s, w) /\ w.id = a.id => O(s, w) = o BY DEF O
    <2> QED BY <1>4, <1>5, <2>1
  <1>10. Later({}, s, t) BY <1>5, <1>6, <1>8, <1>9, ObjectsLater
  <1>11. t.envsHeld = s.envsHeld BY <1>5 DEF IsState
  <1>12. IsList(t, a, Append(l, v)) BY <1>3, <1>4, <1>5, <1>6 DEF IsList
  <1> QED BY <1>1, <1>5, <1>7, <1>10, <1>11, <1>12 DEF k
LEMMA PushedSame == \A s, t, a, n, v : IsState(s) /\ IsState(t) /\ t.objs = s.objs => Pushed(t, a, n, v).objs = Pushed(s, a, n, v).objs
  <1> SUFFICES ASSUME NEW s, NEW t, NEW a, NEW n, NEW v, IsState(s), IsState(t), t.objs = s.objs PROVE Pushed(t, a, n, v).objs = Pushed(s, a, n, v).objs OBVIOUS
  <1>1. PICK o : o = Longer(O(s, a), n, v) OBVIOUS
  <1>2. O(t, a) = O(s, a) BY DEF O
  <1>3. SetO(s, a, o).objs = HeapSet(s.objs, a.id, o) /\ SetO(t, a, o).objs = HeapSet(s.objs, a.id, o) BY DEF SetO, IsState
  <1> QED BY <1>1, <1>2, <1>3 DEF Pushed
THEOREM PushedReads == ASSUME NEW s, NEW a, NEW l, NEW n, NEW x, NEW v, NEW k, NEW y, IsState(s), IsList(s, a, l), n = Len(l), HasRoom(s, a, l), IsValue(x), IsNamed(k), Reads(s, v, k, y) PROVE Reads(Pushed(s, a, n, x), v, k, y)
  <1>1. n \in Nat BY Lengths DEF IsList, IsItems
  <1> QED BY <1>1, PushedLater, ReadsSame DEF IsNamed
\* The same for code that calls push while it runs.
THEOREM PushActs == ASSUME NEW M, NEW s, NEW w, NEW push, NEW a, NEW l, NEW n, NEW v, IsState(s), IsState(w), w.realmId = s.realmId, IsBuiltin(w, push, <<"Array", "push">>), IsList(w, a, l), n = Len(l), HasRoom(w, a, l), IsValue(v)
                    PROVE  Acts(M, s, w.objs, push, a, <<v>>, Pushed(w, a, n, v).objs, Num(Whole(n + 1)))
  <1>1. ASSUME NEW t, At(M, s, w.objs, t) PROVE \E u : Calls(t, push, a, <<v>>, Ok(u, Num(Whole(n + 1)))) /\ Later(M, t, u) /\ u.objs = Pushed(w, a, n, v).objs
    <2>1. IsState(t) /\ t.objs = w.objs /\ t.realmId = w.realmId BY <1>1, AtRealm DEF At
    <2>2. IsList(t, a, l) /\ IsBuiltin(t, push, <<"Array", "push">>) BY <2>1, SameObjects DEF IsList, IsBuiltin
    <2>3. HasRoom(t, a, l)
      <3>1. \A y : O(t, y) = O(w, y) BY <2>1 DEF O
      <3>2. \A y, k : Lacks(w, y, k) => Lacks(t, y, k) BY <2>1, <3>1 DEF Lacks, IsPlainObject, IsIn, Own
      <3>3. Misses(t, a, KeyOf(Len(l))) BY <3>1, <3>2 DEF HasRoom, Misses
      <3> QED BY <3>1, <3>3 DEF HasRoom
    <2>4. Calls(t, push, a, <<v>>, Ok(Pushed(t, a, n, v), Num(Whole(n + 1)))) BY <2>1, <2>2, <2>3, PushCalls
    <2>5. Later(M, t, Pushed(t, a, n, v)) BY <2>1, <2>2, <2>3, PushedLater, LaterMore
    <2>6. Pushed(t, a, n, v).objs = Pushed(w, a, n, v).objs BY <2>1, PushedSame
    <2> QED BY <2>4, <2>5, <2>6
  <1>2. IsValue(Num(Whole(n + 1))) BY DEF IsValue, Num
  <1> QED BY <1>1, <1>2 DEF Acts
====
